// Runs the engine in a worker, with a time limit.
import { DocError, readProps, type Props } from '../json.js';
import { readSheet, type Sheet } from '../sheet/model.js';
import type { Reshape } from '../sheet/refs.js';
import { direct, evaluationOf, type Computed } from '../sheet/values.js';
import { fastYaml } from '../sheet/write.js';
import { quickYaml, readRoot } from '../typed/model.js';
import type { Evaluator } from '../typed/types.js';
import { calculate, reshapeSheet, Session } from './engine.js';
import { CalcCrash, initCalc, isBroken, type WasmSource } from './wasm.js';
import { readXlsx, writeXlsx, type XlsxExport, type XlsxImport } from './xlsx.js';

quickYaml((t) => fastYaml(t, readProps));

export const CALC_TIMEOUT = 5000;

interface Calls {
  calc: [{ sheet: Sheet; inputs: Props; live?: boolean }, Computed];
  source: [{ source: string; json: boolean; inputs: Props }, Computed];
  reshape: [{ sheet: Sheet; id: string; how: Reshape }, Sheet];
  readXlsx: [{ bytes: Uint8Array; taken: string[] }, XlsxImport];
  writeXlsx: [{ sheet: Sheet; inputs: Props }, XlsxExport];
}
type Op = keyof Calls;
export type Ask = { op: 'init'; wasm: WasmSource; memory?: number } | { [K in Op]: { op: K; id: number; args: Calls[K][0] } }[Op];
export type Answer = { id: number; value?: unknown; error?: string; fatal?: boolean };

/** The worker's side. Feed it each message. */
export function serveCalc(post: (a: Answer) => void): (a: Ask) => void {
  let started: Promise<void> = Promise.resolve();
  const session = new Session();
  const run = (a: Exclude<Ask, { op: 'init' }>): unknown => {
    switch (a.op) {
      case 'calc':
        return a.args.live ? session.run(a.args.sheet, a.args.inputs) : calculate(a.args.sheet, a.args.inputs);
      case 'source': {
        const { sheet: content, ...meta } = readRoot(a.args.source, a.args.json ? 'json' : 'yaml');
        return calculate(readSheet((content ?? {}) as Props, meta).sheet, a.args.inputs);
      }
      case 'reshape':
        return reshapeSheet(a.args.sheet, a.args.id, a.args.how);
      case 'readXlsx':
        return readXlsx(a.args.bytes, a.args.taken);
      case 'writeXlsx':
        return writeXlsx(a.args.sheet, a.args.inputs);
    }
  };
  return (a) => {
    if (a.op === 'init') {
      started = initCalc(a.wasm, a.memory === undefined ? {} : { memory: a.memory });
      started.then(
        () => post({ id: 0 }),
        (e) => post({ id: 0, error: `The formula engine couldn't start: ${String(e)}`, fatal: true }),
      );
      return;
    }
    void started.then(() => {
      try {
        post({ id: a.id, value: run(a) });
      } catch (e) {
        post({ id: a.id, error: e instanceof Error ? e.message : String(e), fatal: e instanceof CalcCrash || isBroken() });
      }
    }, () => undefined);
  };
}

/** A worker as the client sees it. */
export interface Port {
  post(m: unknown): void;
  listen(message: (m: unknown) => void, failed: (why: string) => void): void;
  stop(): void;
}

export interface CalcClientOptions {
  /** Starts a worker running `serveCalc`. */
  spawn(): Port;
  /** The engine's bytes, or a capped module from `compileCalc`. */
  wasm(): Promise<WasmSource>;
  memory?: number;
  /** Milliseconds one call may take. */
  timeout?: number;
  /** Milliseconds an unused worker stays alive. */
  idle?: number;
  /** Calls that may wait. */
  queue?: number;
}

export interface CalcClient {
  calc(sheet: Sheet, inputs?: Props, live?: boolean): Promise<Computed>;
  source(path: string, source: string, inputs?: Props): Promise<Computed>;
  reshape(sheet: Sheet, id: string, how: Reshape): Promise<Sheet>;
  readXlsx(bytes: Uint8Array, taken?: string[]): Promise<XlsxImport>;
  writeXlsx(sheet: Sheet, inputs?: Props): Promise<XlsxExport>;
  close(): void;
}

type Timer = unknown;
const clock = globalThis as unknown as { setTimeout(f: () => void, ms: number): Timer; clearTimeout(t: Timer): void };

interface Waiting {
  op: Op;
  args: unknown;
  ok(v: unknown): void;
  no(e: Error): void;
}

/** Sends calculations to a worker one at a time, replacing it when it fails. */
export function calcClient(o: CalcClientOptions): CalcClient {
  const limit = o.timeout ?? CALC_TIMEOUT;
  const waiting: Waiting[] = [];
  let port: Port | undefined;
  let up = false;
  let busy: Waiting | undefined;
  let timer: Timer;
  let n = 0;
  let wasm: Promise<WasmSource> | undefined;

  const stop = (): void => {
    clock.clearTimeout(timer);
    port?.stop();
    port = undefined;
    up = false;
  };
  const finish = (e: Error | undefined, v?: unknown): void => {
    clock.clearTimeout(timer);
    const w = busy;
    busy = undefined;
    if (w) e ? w.no(e) : w.ok(v);
    next();
  };
  const die = (why: string): void => {
    stop();
    finish(new DocError('unavailable', why));
  };
  const send = (): void => {
    // Converting a whole file does more work than calculating it.
    const ms = busy!.op === 'readXlsx' || busy!.op === 'writeXlsx' ? limit * 4 : limit;
    timer = clock.setTimeout(() => die(`Calculating took longer than ${ms / 1000} seconds`), ms);
    port!.post({ op: busy!.op, id: ++n, args: busy!.args });
  };
  const start = (): void => {
    let p: Port;
    try {
      p = port = o.spawn();
    } catch (e) {
      return die(e instanceof Error ? e.message : String(e));
    }
    timer = clock.setTimeout(() => die("The formula engine didn't start"), Math.max(limit, 20_000));
    p.listen(
      (raw) => {
        if (port !== p) return;
        const a = raw as Answer;
        if (a.id === 0) {
          if (a.error) return die(a.error);
          clock.clearTimeout(timer);
          up = true;
          return send();
        }
        if (a.id !== n) return;
        if (a.fatal) return die(a.error ?? 'The formula engine stopped');
        finish(a.error === undefined ? undefined : new DocError('invalid', a.error), a.value);
      },
      (why) => port === p && die(why || 'The formula engine stopped'),
    );
    wasm ??= o.wasm();
    wasm.then(
      (w) => port === p && p.post({ op: 'init', wasm: w, ...(o.memory ? { memory: o.memory } : {}) }),
      (e) => {
        wasm = undefined;
        if (port === p) die(`The formula engine couldn't load: ${e instanceof Error ? e.message : String(e)}`);
      },
    );
  };
  function next(): void {
    if (busy) return;
    busy = waiting.shift();
    if (!busy) {
      if (port && o.idle) {
        timer = clock.setTimeout(stop, o.idle);
        (timer as { unref?: () => void }).unref?.();
      }
      return;
    }
    clock.clearTimeout(timer);
    if (up) send();
    else start();
  }
  const call = <K extends Op>(op: K, args: Calls[K][0]): Promise<Calls[K][1]> =>
    new Promise((ok, no) => {
      if (waiting.length >= (o.queue ?? 50)) return no(new DocError('unavailable', 'Too many calculations are waiting'));
      waiting.push({ op, args, ok: ok as (v: unknown) => void, no });
      next();
    });
  return {
    calc: (sheet, inputs = {}, live = false) => call('calc', { sheet, inputs, live }),
    source: (path, source, inputs = {}) => call('source', { source, json: /\.json$/iu.test(path), inputs }),
    reshape: (sheet, id, how) => call('reshape', { sheet, id, how }),
    readXlsx: (bytes, taken = []) => call('readXlsx', { bytes, taken }),
    writeXlsx: (sheet, inputs = {}) => call('writeXlsx', { sheet, inputs }),
    close() {
      stop();
      const all = [...(busy ? [busy] : []), ...waiting.splice(0)];
      busy = undefined;
      for (const w of all) w.no(new DocError('unavailable', 'Calculation stopped'));
    },
  };
}

/** An evaluator for `loadAsync`. A failure leaves formula cells empty. */
export const evaluatorFor =
  (client: CalcClient): Evaluator =>
  async (job) => {
    try {
      return evaluationOf(await client.source(job.path, job.source, job.inputs));
    } catch (e) {
      const { sheet: content, ...meta } = readRoot(job.source, /\.json$/iu.test(job.path) ? 'json' : 'yaml');
      const c = direct(readSheet((content ?? {}) as Props, meta).sheet, job.inputs);
      return evaluationOf({ ...c, problems: [`${job.path} couldn't be calculated: ${e instanceof Error ? e.message : String(e)}`] });
    }
  };
