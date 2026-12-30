/** Host side of the offline frame cache. */

import { cachePath, DEFAULT_LIMITS, frameUrl } from "./shared.js";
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
}

export interface FrameCache {
  readonly origin: string;
  readonly path: string;
  /** Stores a public, immutable frame. Resolves at once when already stored. */
  save(src: string): Promise<StoredFrame>;
  list(): Promise<StoredFrame[]>;
  remove(src: string): Promise<void>;
  clear(): Promise<void>;
}

/** The cache page runs unsandboxed, so it never shares the host's origin. */
export function separate(origin: string): void {
  if (origin === location.origin) throw new Error("A frame cache needs a separate origin");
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
  ask(op: string, src?: string): Promise<unknown>;
  close(): void;
}

function connect(origin: string, path: string, lost: () => void): Link {
  const iframe = cacheFrame(origin + path);
  iframe.hidden = true;
  iframe.setAttribute("aria-hidden", "true");
  const waiting = new Map<number, { ok: (v: unknown) => void; no: (e: Error) => void }>();
  let seq = 0;
  let up!: () => void;
  let down!: (e: Error) => void;
  const ready = new Promise<void>((a, b) => {
    up = a;
    down = b;
  });
  ready.catch(() => undefined);
  const post = (m: unknown) => iframe.contentWindow?.postMessage(m, origin);
  const close = (why = "The frame cache was closed") => {
    clearTimeout(timer);
    window.removeEventListener("message", receive);
    iframe.remove();
    const e = new Error(why);
    down(e);
    for (const w of waiting.values()) w.no(e);
    waiting.clear();
    lost();
  };
  const timer = setTimeout(() => close("The frame cache did not answer"), DEFAULT_LIMITS.readyMs);
  function receive(e: MessageEvent) {
    if (!iframe.contentWindow || e.source !== iframe.contentWindow || e.origin !== origin || !e.data) return;
    const m = e.data;
    if (m.type === "cache-hello") post({ type: "cache-hello" });
    else if (m.type === "cache-ready") {
      clearTimeout(timer);
      up();
    } else if (m.type === "cache-answer") {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) w?.no(new Error(String(m.error)));
      else w?.ok(m.result);
    }
  }
  window.addEventListener("message", receive);
  document.body.append(iframe);
  return {
    async ask(op, src) {
      await ready;
      return new Promise((ok, no) => {
        if (!iframe.isConnected) return no(new Error("The frame cache was closed"));
        waiting.set(++seq, { ok, no });
        post({ type: "cache-ask", id: seq, op, src });
      });
    },
    close: () => close(),
  };
}

export function openFrameCache(o: FrameCacheOptions): FrameCache {
  const path = cachePath(o.path);
  if (!o.origin) throw new Error("A frame cache needs a separate origin");
  const { origin } = frameUrl(o.origin, o.origin);
  separate(origin);
  let link: Link | undefined;
  let busy = 0;
  let idle: ReturnType<typeof setTimeout> | undefined;
  // The hidden page stays only while it is in use.
  const ask = async <T>(op: string, src?: string): Promise<T> => {
    const at = src === undefined ? undefined : frameUrl(src, origin).href;
    clearTimeout(idle);
    const mine: Link = (link ??= connect(origin, path, () => {
      if (link === mine) link = undefined;
    }));
    busy++;
    try {
      return (await mine.ask(op, at)) as T;
    } finally {
      if (--busy === 0) idle = setTimeout(() => link?.close(), 1000);
    }
  };
  return {
    origin,
    path,
    save: (src) => ask("save", src),
    list: () => ask("list"),
    remove: (src) => ask("remove", src),
    clear: () => ask("clear"),
  };
}
