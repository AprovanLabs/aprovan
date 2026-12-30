/** Host side of an isolated frame. Everything the frame sends is untrusted. */

import { cacheFrame, type FrameCache, fromShell, separate, watchLoad } from "./cache.js";
import { callAsProxy, limitToServices } from "../mount/service-call.js";
import type { Manifest, ServiceCall } from "../types.js";
import { DEFAULT_LIMITS, FrameCacheError, type FrameLimits, frameUrl, limitsOf, MAX_ERROR, NAME, namespacesOf, SANDBOX } from "./shared.js";

export { type FrameCache, type FrameCacheOptions, openFrameCache, type StoredFrame } from "./cache.js";
export { DEFAULT_LIMITS, FrameCacheError, type FrameCacheErrorCode, type FrameLimits, manifestFor } from "./shared.js";
export type { Manifest, ServiceCall };

type Inputs = Record<string, unknown>;

export interface FrameOptions {
  target: HTMLElement;
  /** URL of a document made by `frameDocument`. */
  src: string;
  /** The origin frames are served from. Defaults to this page's origin. */
  origin?: string;
  /** Shows the copy stored in this cache, which also works offline. */
  cache?: FrameCache;
  manifest: Manifest;
  title?: string;
  inputs?: Inputs;
  call?: ServiceCall;
  limits?: Partial<FrameLimits>;
  onResize?: (height: number) => void;
  /** A failure after the first render. */
  onError?: (message: string) => void;
  /** The frame left its document or flooded the host, and was removed. */
  onStop?: (reason: string) => void;
}

export interface Frame {
  iframe: HTMLIFrameElement;
  /** Resolves after the first render. With `cache`, a missing or unreachable copy rejects with a `FrameCacheError`. */
  ready: Promise<void>;
  /** Renders again with new inputs and keeps component state. */
  update: (inputs: Inputs) => void;
  /** Passes an element id to the runtime's `onReveal`. */
  reveal: (id: string) => void;
  unmount: () => void;
}

export type FrameMessage =
  | { type: "ready" }
  | { type: "mounted" }
  | { type: "error"; error: string }
  | { type: "resize"; height: number }
  | { type: "call"; id: string; namespace: string; operation: string; args: Inputs };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isName = (v: unknown): v is string => typeof v === "string" && NAME.test(v);
const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 64;
const text = (v: unknown): string => (typeof v === "string" && v ? v.slice(0, MAX_ERROR) : "The widget failed");

/** Accepts only well-formed, bounded messages. */
export function parseMessage(data: unknown, given?: Partial<FrameLimits>): FrameMessage | null {
  const limits = given ? { ...DEFAULT_LIMITS, ...given } : DEFAULT_LIMITS;
  if (!isRecord(data)) return null;
  switch (data.type) {
    case "widget-ready":
      return { type: "ready" };
    case "widget-mounted":
      return { type: "mounted" };
    case "widget-error":
      return { type: "error", error: text(data.error) };
    case "widget-log":
      return data.uncaught === true ? { type: "error", error: text(data.message) } : null;
    case "widget-resize": {
      const h = data.height;
      if (typeof h !== "number" || !Number.isFinite(h) || h < 0) return null;
      return { type: "resize", height: Math.min(limits.maxHeight, Math.ceil(h)) };
    }
    case "service-call": {
      const { id, payload: p } = data;
      if (!isId(id) || !isRecord(p) || !isName(p.namespace) || !isName(p.procedure)) return null;
      if (!Array.isArray(p.args) || p.args.length > 1) return null;
      const arg: unknown = p.args[0] ?? {};
      if (!isRecord(arg)) return null;
      try {
        // A JSON copy drops anything that is not plain data.
        const json = JSON.stringify(arg);
        if (json.length > limits.messageChars) return null;
        return { type: "call", id, namespace: p.namespace, operation: p.procedure, args: JSON.parse(json) as Inputs };
      } catch {
        return null;
      }
    }
    default:
      return null;
  }
}

export function mountFrame(o: FrameOptions): Frame {
  const url = frameUrl(o.src, o.origin ?? o.cache?.origin);
  if (o.cache) {
    if (o.cache.origin !== url.origin) throw new Error("This cache holds frames of another origin");
    separate(url.origin);
  }
  // Only an opaque origin is the sandboxed document. A cache page relays for it.
  const sender = o.cache ? o.cache.origin : "null";
  const limits = limitsOf(o.limits);
  const proxy = limitToServices(
    callAsProxy(
      o.call ??
        (() => {
          throw new Error("This widget has no services");
        }),
    ),
    namespacesOf(o.manifest),
  );

  const iframe = o.cache
    ? cacheFrame(`${o.cache.origin}${o.cache.path}?show=${encodeURIComponent(url.pathname + url.search)}`)
    : document.createElement("iframe");
  if (!o.cache) {
    iframe.setAttribute("sandbox", SANDBOX);
    iframe.setAttribute("referrerpolicy", "no-referrer");
    iframe.setAttribute("allow", "");
    iframe.src = url.href;
  } else {
    const focus = iframe.focus.bind(iframe);
    iframe.focus = (options) => {
      focus(options);
      post({ type: "cache-focus" });
    };
  }
  iframe.title = o.title ?? o.manifest.name;
  iframe.className = "patchwork-frame";

  let state: "loading" | "starting" | "running" | "gone" = "loading";
  let inputs = o.inputs ?? {};
  let loads = 0;
  let since = 0;
  let seen = 0;
  let dropped = 0;
  let pending = 0;
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const ready = new Promise<void>((a, b) => {
    resolve = a;
    reject = b;
  });
  ready.catch(() => undefined);

  const post = (m: unknown): void => {
    if (state !== "gone") iframe.contentWindow?.postMessage(m, o.cache ? sender : "*");
  };
  const unmount = (): void => {
    if (state === "gone") return;
    state = "gone";
    clearTimeout(timer);
    window.removeEventListener("message", receive);
    iframe.remove();
    reject(new Error("The widget was closed"));
  };
  let greeted = false;
  const stop = (reason: string, error: Error = new Error(reason)): void => {
    if (state === "gone") return;
    const running = state === "running";
    reject(error);
    unmount();
    if (running) o.onStop?.(reason);
  };
  const lost = (reason: string) => stop(reason, new FrameCacheError("unreachable", reason));
  const timer = setTimeout(() => {
    if (o.cache && !greeted) lost("The frame cache is out of reach");
    else stop("The widget took too long to start");
  }, limits.readyMs);
  if (o.cache) watchLoad(iframe, () => greeted, () => lost("The frame cache is out of reach"));

  const reply = (id: string, payload: unknown): void => post({ type: "service-result", id, payload });

  async function answer(m: Extract<FrameMessage, { type: "call" }>): Promise<void> {
    if (pending >= limits.pending) return reply(m.id, { error: "Too many calls at once" });
    pending++;
    try {
      reply(m.id, { result: await proxy.call(m.namespace, m.operation, [m.args]) });
    } catch (e) {
      reply(m.id, { error: text(e instanceof Error ? e.message : String(e)) });
    } finally {
      pending--;
    }
  }

  function receive(e: MessageEvent): void {
    if (state === "gone" || !iframe.contentWindow || e.source !== iframe.contentWindow) return;
    if (e.origin !== sender) return;
    // The cache page relays only frame messages, so these come from the page.
    if (o.cache && isRecord(e.data)) {
      if (e.data.type === "cache-hello" && state === "loading") {
        greeted = true;
        return post({ type: "cache-hello", title: iframe.title, perSecond: limits.perSecond });
      }
      if (e.data.type === "cache-error" || e.data.type === "cache-stop") {
        const error = fromShell(e.data);
        return stop(text(error.message), error);
      }
    }
    const now = Date.now();
    if (now - since > 1000) {
      since = now;
      seen = 0;
    }
    if (++seen > limits.perSecond) {
      if (++dropped > limits.perSecond * 50) stop("The widget sent too many messages");
      return;
    }
    const m = parseMessage(e.data, limits);
    if (!m) {
      // Tell the caller at once instead of leaving it to time out.
      const d: unknown = e.data;
      if (state !== "loading" && isRecord(d) && d.type === "service-call" && isId(d.id)) {
        reply(d.id, { error: `Calls take one object of at most ${limits.messageChars} characters` });
      }
      return;
    }
    switch (m.type) {
      case "ready":
        if (state !== "loading") return stop("The widget tried to leave its frame");
        state = "starting";
        return post({ type: "widget-start", inputs, callMs: limits.callMs });
      case "mounted":
        if (state !== "starting") return;
        state = "running";
        clearTimeout(timer);
        return resolve();
      case "error":
        return state === "running" ? o.onError?.(m.error) : stop(m.error);
      case "resize":
        if (state !== "loading") o.onResize?.(m.height);
        return;
      case "call":
        if (state !== "loading") void answer(m);
    }
  }

  iframe.addEventListener("load", () => {
    if (++loads > 1) stop("The widget tried to leave its frame");
  });
  window.addEventListener("message", receive);
  o.target.appendChild(iframe);

  return {
    iframe,
    ready,
    update(next) {
      inputs = next;
      if (state === "starting" || state === "running") post({ type: "widget-inputs", inputs });
    },
    reveal(id) {
      if (state === "running") post({ type: "widget-reveal", id });
    },
    unmount,
  };
}
