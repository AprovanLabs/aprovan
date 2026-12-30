/**
 * Runs in a trusted page on the frame origin. Browsers skip service workers
 * for sandboxed iframes, so this page keeps frames and shows a stored one in
 * a sandboxed iframe of its own, relaying messages both ways.
 */

import { cacheError, DEFAULT_LIMITS, FrameCacheError, FROM_FRAME, SANDBOX, TO_FRAME } from "./shared.js";
import { frameStore } from "./stored.js";

declare const SHELL: {
  ancestors: string[];
  worker: string;
  maxBytes: number;
  totalBytes: number;
  persist: boolean;
};

const typeOf = (m: unknown): string =>
  m && typeof m === "object" && typeof (m as { type?: unknown }).type === "string" ? (m as { type: string }).type : "";

const host = window.parent;
const show = new URLSearchParams(location.search).get("show");
let peer = "";

const send = (m: unknown) => host.postMessage(m, peer);
let store: Promise<ReturnType<typeof frameStore>> | undefined;
const open = () =>
  (store ??= (async () => {
    if (!window.caches) throw new FrameCacheError("unreachable", "This browser offers no storage here");
    return frameStore(
      await caches.open(`patchwork-frames ${peer}`),
      (u, i) => fetch(u, i),
      location.href,
      SHELL.maxBytes,
      SHELL.totalBytes,
    );
  })());

const unreachable = (message: string) => new FrameCacheError("unreachable", message);

/** Makes sure this page itself will load offline, restoring it if evicted. */
async function install(): Promise<void> {
  if (!navigator.serviceWorker) throw unreachable("This browser offers no service worker here");
  let reg: ServiceWorkerRegistration;
  try {
    reg = await navigator.serviceWorker.register(SHELL.worker, { scope: location.pathname });
  } catch (e) {
    throw cacheError(e, "unreachable");
  }
  const next = reg.installing ?? reg.waiting;
  if (next) {
    await new Promise<void>((ok, no) => {
      const check = () => {
        if (next.state === "activated") ok();
        if (next.state === "redundant") {
          if (reg.active) ok();
          else no(unreachable("The offline cache could not be installed"));
        }
      };
      next.addEventListener("statechange", check);
      check();
    });
  }
  const worker = reg.active;
  if (!worker) throw unreachable("The offline cache could not be installed");
  const kept = await new Promise<{ error?: string; name?: string }>((ok) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (e) => ok(e.data);
    worker.postMessage("keep", [port2]);
  });
  if (kept.error) throw cacheError({ name: kept.name, message: kept.error }, "unreachable");
}

async function answer(op: string, arg: unknown, ms: number): Promise<unknown> {
  const s = await open();
  if (op === "save") {
    await install();
    if (SHELL.persist) void navigator.storage?.persist?.().catch(() => false);
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), ms);
    try {
      return await s.save(arg, stop.signal);
    } finally {
      clearTimeout(timer);
    }
  }
  if (op === "list") return s.list();
  if (op === "remove") return s.remove(arg);
  if (op === "prune") return s.prune(arg);
  throw new FrameCacheError("refused", `Unknown operation ${op}`);
}

async function display(src: string, perSecond: number): Promise<void> {
  try {
    const html = await (await open()).read(src);
    const inner = document.createElement("iframe");
    inner.setAttribute("sandbox", SANDBOX);
    inner.setAttribute("referrerpolicy", "no-referrer");
    inner.setAttribute("allow", "");
    inner.title = document.title;
    let loads = 0;
    let wanted = false;
    let since = 0;
    let seen = 0;
    let dropped = 0;
    const end = (m: unknown) => {
      inner.remove();
      send(m);
    };
    const focus = () => {
      // Wait for the inner frame to load. Focusing an element that is
      // already active does nothing.
      if (!loads) return void (wanted = true);
      wanted = false;
      inner.blur();
      inner.focus({ preventScroll: true });
    };
    inner.addEventListener("load", () => {
      if (++loads > 1) end({ type: "cache-stop", error: "The widget tried to leave its frame" });
      else if (wanted) focus();
    });
    window.addEventListener("message", (e) => {
      const type = typeOf(e.data);
      if (e.source === host && e.origin === peer) {
        if (TO_FRAME.includes(type)) inner.contentWindow?.postMessage(e.data, "*");
        else if (type === "cache-focus") focus();
      } else if (inner.contentWindow && e.source === inner.contentWindow && e.origin === "null") {
        // Counted here, because messages this page drops never reach the host.
        const now = Date.now();
        if (now - since > 1000) {
          since = now;
          seen = 0;
        }
        if (++seen > perSecond) {
          if (++dropped > perSecond * 50) end({ type: "cache-stop", error: "The widget sent too many messages" });
          return;
        }
        if (FROM_FRAME.includes(type)) send(e.data);
      }
    });
    inner.srcdoc = html;
    document.body.append(inner);
  } catch (e) {
    const { code, message } = cacheError(e, "unreachable");
    send({ type: "cache-error", code, error: message });
  }
}

if (host !== window) {
  window.addEventListener("message", (e) => {
    const m = e.data;
    if (e.source !== host || e.origin === location.origin || !SHELL.ancestors.includes(e.origin) || !m || typeof m !== "object") return;
    if (m.type === "cache-hello" && !peer) {
      peer = e.origin;
      if (show === null) send({ type: "cache-ready" });
      else {
        document.title = String(m.title ?? "");
        void display(show, Number(m.perSecond) > 0 ? Number(m.perSecond) : DEFAULT_LIMITS.perSecond);
      }
    } else if (m.type === "cache-ask" && show === null && peer && e.origin === peer) {
      answer(String(m.op), m.arg, Number(m.ms) || DEFAULT_LIMITS.readyMs).then(
        (result) => send({ type: "cache-answer", id: m.id, result }),
        (err) => {
          const { code, message } = cacheError(err, "unreachable");
          send({ type: "cache-answer", id: m.id, code, error: message });
        },
      );
    }
  });
  // The host names itself in reply.
  host.postMessage({ type: "cache-hello" }, "*");
}
