/** Host side of the offline frame cache. */

import { cacheError, cachePath, DEFAULT_LIMITS, FrameCacheError, type FrameCacheErrorCode, frameUrl } from "./shared.js";
import type { StoredFrame } from "./stored.js";

export type { StoredFrame };

export interface FrameCacheOptions {
  /**
   * The origin that serves frames and the files from `frameCacheFiles`. It
   * must differ from this page's origin.
   */
  origin: string;
  /** Must match the path given to `frameCacheFiles`. */
  path?: string;
  /** How long one operation may take. Default 10 seconds. */
  timeoutMs?: number;
}

/** Every operation rejects with a `FrameCacheError`. */
export interface FrameCache {
  readonly origin: string;
  readonly path: string;
  /** Stores a public, immutable frame. Resolves at once when already stored. */
  save(src: string): Promise<StoredFrame>;
  list(): Promise<StoredFrame[]>;
  remove(src: string): Promise<void>;
  /** Removes every frame not listed and returns those left. `[]` clears. */
  prune(keep: readonly string[]): Promise<StoredFrame[]>;
}

/** The cache page runs unsandboxed, so it never shares the host's origin. */
export function separate(origin: string): void {
  if (origin === location.origin) throw new Error("A frame cache needs a separate origin");
}

export const fromShell = (m: { code?: unknown; error?: unknown }): FrameCacheError =>
  new FrameCacheError((typeof m.code === "string" ? m.code : "unreachable") as FrameCacheErrorCode, String(m.error));

const unreachable = (message = "The frame cache is out of reach") => new FrameCacheError("unreachable", message);

/**
 * A cache page greets its host while loading. If it has loaded and said
 * nothing, the browser showed an error page.
 */
export function watchLoad(iframe: HTMLIFrameElement, greeted: () => boolean, failed: () => void): void {
  iframe.addEventListener(
    "load",
    () => {
      setTimeout(() => {
        if (!greeted()) failed();
      }, 250);
    },
    { once: true },
  );
}

export function cacheFrame(src: string): HTMLIFrameElement {
  const iframe = document.createElement("iframe");
  // This page is trusted. The frame it shows is sandboxed inside it.
  iframe.setAttribute("sandbox", "allow-scripts allow-same-origin");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.setAttribute("allow", "");
  iframe.src = src;
  return iframe;
}

interface Link {
  ask(op: string, arg: unknown): Promise<unknown>;
  close(): void;
}

function connect(origin: string, path: string, ms: number, lost: () => void): Link {
  const iframe = cacheFrame(origin + path);
  iframe.hidden = true;
  iframe.setAttribute("aria-hidden", "true");
  const waiting = new Map<number, { ok: (v: unknown) => void; no: (e: Error) => void }>();
  let seq = 0;
  let greeted = false;
  let closed = false;
  let up!: () => void;
  let down!: (e: Error) => void;
  const ready = new Promise<void>((a, b) => {
    up = a;
    down = b;
  });
  ready.catch(() => undefined);
  const post = (m: unknown) => iframe.contentWindow?.postMessage(m, origin);
  const close = (e: Error = unreachable("The frame cache was closed")) => {
    if (closed) return;
    closed = true;
    window.removeEventListener("message", receive);
    iframe.remove();
    down(e);
    for (const w of waiting.values()) w.no(e);
    waiting.clear();
    lost();
  };
  function receive(e: MessageEvent) {
    if (!iframe.contentWindow || e.source !== iframe.contentWindow || e.origin !== origin || !e.data) return;
    const m = e.data;
    if (m.type === "cache-error") close(fromShell(m));
    else if (m.type === "cache-hello") {
      greeted = true;
      post({ type: "cache-hello" });
    } else if (m.type === "cache-ready") up();
    else if (m.type === "cache-answer") {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) w?.no(fromShell(m));
      else w?.ok(m.result);
    }
  }
  watchLoad(iframe, () => greeted, () => close(unreachable()));
  window.addEventListener("message", receive);
  document.body.append(iframe);
  return {
    async ask(op, arg) {
      await ready;
      if (closed) throw unreachable();
      return new Promise((ok, no) => {
        waiting.set(++seq, { ok, no });
        // The page gives up a little sooner, so it reports why.
        post({ type: "cache-ask", id: seq, op, arg, ms: Math.max(1, ms - 500) });
      });
    },
    close: () => close(),
  };
}

export function openFrameCache(o: FrameCacheOptions): FrameCache {
  const path = cachePath(o?.path);
  if (!o?.origin) throw new Error("A frame cache needs a separate origin");
  const { origin } = frameUrl(o.origin, o.origin);
  separate(origin);
  const ms = o.timeoutMs ?? DEFAULT_LIMITS.readyMs;
  if (!(Number.isFinite(ms) && ms > 0)) throw new Error("timeoutMs must be a positive number");
  const at = (src: string) => frameUrl(src, origin).href;

  let link: Link | undefined;
  let busy = 0;
  // Operations started together share one hidden page, which then goes.
  const ask = async <T>(op: string, arg: () => unknown = () => undefined): Promise<T> => {
    let value: unknown;
    try {
      value = arg();
    } catch (e) {
      throw cacheError(e);
    }
    const mine: Link = (link ??= connect(origin, path, ms, () => {
      if (link === mine) link = undefined;
    }));
    busy++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return (await Promise.race([
        mine.ask(op, value),
        new Promise<never>((_, no) => {
          timer = setTimeout(() => no(unreachable("The frame cache took too long")), ms);
        }),
      ])) as T;
    } finally {
      clearTimeout(timer);
      if (--busy === 0) {
        setTimeout(() => {
          if (busy === 0) link?.close();
        }, 0);
      }
    }
  };
  return {
    origin,
    path,
    save: (src) => ask("save", () => at(src)),
    list: () => ask("list"),
    remove: (src) => ask("remove", () => at(src)),
    prune: (keep) => ask("prune", () => keep.map(at)),
  };
}
