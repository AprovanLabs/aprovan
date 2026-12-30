/**
 * Runs in a trusted page on the frame origin. Browsers skip service workers
 * for sandboxed iframes, so this page keeps frames and shows a stored one in
 * a sandboxed iframe of its own, relaying messages both ways.
 */

import { SANDBOX } from "./shared.js";
import { frameStore } from "./stored.js";

declare const SHELL: { ancestors: string[]; worker: string; maxBytes: number };

/** The only messages a stored frame may pass on to its host. */
const FROM_FRAME = new Set(["widget-ready", "widget-mounted", "widget-error", "widget-log", "widget-resize", "service-call"]);
const TO_FRAME = new Set(["widget-start", "widget-inputs", "widget-reveal", "service-result"]);
const typeOf = (m: unknown): string =>
  m && typeof m === "object" && typeof (m as { type?: unknown }).type === "string" ? (m as { type: string }).type : "";

const host = window.parent;
const show = new URLSearchParams(location.search).get("show");
let peer = "";

const send = (m: unknown) => host.postMessage(m, peer);
const storeName = () => `patchwork-frames ${peer}`;
const open = async () =>
  frameStore(await caches.open(storeName()), (u, i) => fetch(u, i), location.href, SHELL.maxBytes);
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function install(): Promise<void> {
  const reg = await navigator.serviceWorker.register(SHELL.worker, { scope: location.pathname });
  const next = reg.installing ?? reg.waiting;
  if (next && !reg.active) {
    await new Promise<void>((ok, no) => {
      const check = () => {
        if (next.state === "activated") ok();
        if (next.state === "redundant") no(new Error("The offline cache could not be installed"));
      };
      next.addEventListener("statechange", check);
      check();
    });
  }
}

async function answer(op: string, src: unknown): Promise<unknown> {
  if (op === "clear") return void (await caches.delete(storeName()));
  const store = await open();
  if (op === "save") {
    await install();
    return store.save(src);
  }
  if (op === "list") return store.list();
  if (op === "remove") return store.remove(src);
  throw new Error(`Unknown operation ${op}`);
}

async function display(src: string): Promise<void> {
  try {
    const html = await (await open()).read(src);
    const inner = document.createElement("iframe");
    inner.setAttribute("sandbox", SANDBOX);
    inner.setAttribute("referrerpolicy", "no-referrer");
    inner.setAttribute("allow", "");
    inner.title = document.title;
    let loads = 0;
    inner.addEventListener("load", () => {
      // A second handshake tells the host the frame left.
      if (++loads > 1) {
        inner.remove();
        send({ type: "widget-ready" });
      }
    });
    window.addEventListener("message", (e) => {
      if (e.source === host && e.origin === peer) {
        const type = typeOf(e.data);
        if (TO_FRAME.has(type)) inner.contentWindow?.postMessage(e.data, "*");
        else if (type === "cache-focus") {
          // Focusing an element that is already active does nothing.
          inner.blur();
          inner.focus({ preventScroll: true });
        }
      } else if (inner.contentWindow && e.source === inner.contentWindow && e.origin === "null") {
        if (FROM_FRAME.has(typeOf(e.data))) send(e.data);
      }
    });
    inner.srcdoc = html;
    document.body.append(inner);
  } catch (e) {
    send({ type: "widget-error", error: reason(e) });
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
        void display(show);
      }
    } else if (m.type === "cache-ask" && show === null && peer && e.origin === peer) {
      answer(String(m.op), m.src).then(
        (result) => send({ type: "cache-answer", id: m.id, result }),
        (err) => send({ type: "cache-answer", id: m.id, error: reason(err) }),
      );
    }
  });
  // The host names itself in reply.
  host.postMessage({ type: "cache-hello" }, "*");
}
