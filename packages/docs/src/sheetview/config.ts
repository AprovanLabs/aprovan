// Where the host keeps the formula engine.
import type { CalcClient, Port } from '../sheetcalc/worker.js';

export interface SheetEngine {
  /** The address of `ironcalc.wasm`. */
  wasm: string;
  /** Starts a worker that runs `serveCalc`. */
  worker: () => Worker;
  /** Most memory the engine may use, in megabytes. */
  memory?: number;
}

let engine: SheetEngine | undefined;
let shared: Promise<CalcClient> | undefined;

/** Tells sheet views where the engine is. Call before one opens. */
export function setSheetEngine(e: SheetEngine | undefined): void {
  engine = e;
  void shared?.then((c) => c.close());
  shared = undefined;
}

export const hasEngine = (): boolean => Boolean(engine);

export function portOf(w: Worker): Port {
  return {
    post: (m) => w.postMessage(m),
    listen(message, failed) {
      w.onmessage = (e) => message(e.data);
      w.onerror = (e) => {
        e.preventDefault();
        failed(e.message);
      };
    },
    stop: () => w.terminate(),
  };
}

/** A client of its own, or undefined when the host gave no engine. */
export async function openCalc(): Promise<CalcClient | undefined> {
  const e = engine;
  if (!e) return undefined;
  const { calcClient, compileCalc } = await import('../sheetcalc/index.js');
  return calcClient({
    spawn: () => portOf(e.worker()),
    wasm: async () => {
      const r = await fetch(e.wasm);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return compileCalc(await r.arrayBuffer(), e.memory);
    },
    idle: 60_000,
  });
}

/** The client embeds share. */
export function sharedCalc(): Promise<CalcClient | undefined> {
  if (!engine) return Promise.resolve(undefined);
  return (shared ??= openCalc() as Promise<CalcClient>);
}
