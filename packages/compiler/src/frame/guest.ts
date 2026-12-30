/** Scripts that run inside an isolated frame. */

import { inlineJson } from "../mount/bridge.js";
import { generateIframeMountHelpers } from "../mount/mount-default-export.js";
import { DEFAULT_LIMITS, MAX_ERROR } from "./shared.js";

/**
 * Runs first. Closes channels the policy leaves open in some browsers, which
 * is a second layer since the content shares the realm, and sets up calls.
 */
export const setupScript = (services: string[], links = false): string => `(() => {
const host = window.parent;
const send = (m) => host.postMessage(m, '*');
const text = (e) => String((e && e.message) || e).slice(0, ${MAX_ERROR});
const lock = (o, k, v) => { try { Object.defineProperty(o, k, { value: v, writable: false, configurable: false }); } catch (e) {} };
for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'WebTransport', 'Worker', 'SharedWorker']) lock(window, k, undefined);
const bad = 'iframe,frame,frameset,object,embed,portal,fencedframe,link,meta,base';
new MutationObserver((list) => {
  for (const m of list) for (const n of m.addedNodes) {
    if (n.nodeType !== 1) continue;
    if (n.matches(bad)) n.remove(); else for (const c of n.querySelectorAll(bad)) c.remove();
  }
}).observe(document.documentElement, { childList: true, subtree: true });
const link = (e) => e.composedPath().find((n) => n && n.matches && n.matches('a[href],area[href]'));
${links ? "" : `const stop = (e) => {
  const a = link(e);
  if (a && !(a.getAttribute('href') || '').trim().startsWith('#')) e.preventDefault();
};
window.addEventListener('click', stop, true);
window.addEventListener('auxclick', stop, true);`}
// Following a fragment can load the document again in some browsers.
window.addEventListener('click', (e) => {
  const a = link(e);
  const href = a ? (a.getAttribute('href') || '').trim() : '';
  if (!href.startsWith('#') || e.defaultPrevented) return;
  e.preventDefault();
  let id = href.slice(1);
  try { id = decodeURIComponent(id); } catch (err) {}
  const to = id && (document.getElementById(id) || document.getElementsByName(id)[0]);
  if (to && to.scrollIntoView) to.scrollIntoView();
  else if (!id || id === 'top') window.scrollTo(0, 0);
});
// The sandbox blocks form submission, so deliver the event without it.
const fire = (f, s) => { if (f.noValidate || f.reportValidity()) f.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: s || null })); };
window.addEventListener('click', (e) => {
  const b = e.target && e.target.closest && e.target.closest('button,input');
  if (!b || !b.form || (b.type !== 'submit' && b.type !== 'image') || e.defaultPrevented) return;
  e.preventDefault();
  fire(b.form, b);
});
lock(HTMLFormElement.prototype, 'requestSubmit', function (s) { fire(this, s); });

const report = (e) => send({ type: 'widget-log', uncaught: true, message: text(e) });
window.addEventListener('error', (e) => report(e.error || e.message || 'Uncaught error'));
window.addEventListener('unhandledrejection', (e) => report('Unhandled rejection: ' + text(e.reason)));

const waiting = new Map();
let seq = 0;
let wait = ${DEFAULT_LIMITS.callMs};
window.addEventListener('message', (e) => {
  const m = e.data;
  if (e.source !== host || !m || typeof m !== 'object') return;
  if (m.type === 'widget-start' && typeof m.callMs === 'number') wait = m.callMs;
  if (m.type !== 'service-result') return;
  const w = waiting.get(m.id);
  if (!w) return;
  waiting.delete(m.id);
  clearTimeout(w.timer);
  const p = m.payload || {};
  if (p.error) w.no(new Error(p.error)); else w.ok(p.result);
});
const call = (namespace, procedure, args, ms) => new Promise((ok, no) => {
  const id = String(++seq);
  const limit = typeof ms === 'number' ? ms : wait;
  const w = { ok, no, timer: 0 };
  waiting.set(id, w);
  try {
    send({ type: 'service-call', id, payload: { namespace, procedure, args } });
  } catch (e) { waiting.delete(id); throw e; }
  if (limit > 0 && limit < 2147483647) w.timer = setTimeout(() => {
    if (waiting.delete(id)) no(new Error('Service call timeout: ' + namespace + '.' + procedure));
  }, limit);
});
const node = (namespace, path) => new Proxy(function () {}, {
  get: (_, k) => typeof k === 'symbol' || k === 'then' ? undefined : node(namespace, path ? path + '.' + k : k),
  apply: (_, __, args) => path ? call(namespace, path, args) : Promise.reject(new Error('Call ' + namespace + '.<operation>()')),
});
const granted = ${inlineJson(services)};
const tools = {};
for (const ns of granted) tools[ns] = node(ns, '');
window.tools = tools;
const direct = (namespace, operation, args, o) => granted.includes(namespace)
  ? call(namespace, operation, [args === undefined ? {} : args], o && o.callMs)
  : Promise.reject(new Error('Service "' + namespace + '" is not declared in this widget\\'s manifest'));
window.__patchwork = { modules: Object.create(null), call: direct };
window.__patchworkDefine = { call: direct, factory: null, define(f) { this.factory = f; } };
})();`;

/** Holds the content until the host starts the frame. */
export const codeScript = (code: string): string =>
  `__patchworkDefine.define(function(require,module,exports,React){\n${code}\n});`;

export const bootScript = (o: { imports?: readonly string[]; inputs?: unknown }): string => `(() => {
${generateIframeMountHelpers()}
const host = window.parent;
const send = (m) => host.postMessage(m, '*');
const fail = (e) => send({ type: 'widget-error', error: String(errorText(e)).slice(0, ${MAX_ERROR}) });
const held = window.__patchworkDefine;
delete window.__patchworkDefine;
const rt = window.__patchwork;
if (rt && !rt.call) rt.call = held.call;
const allowed = ${inlineJson(o.imports ?? null)};
const fixed = ${o.inputs === undefined ? "null" : `{ inputs: ${inlineJson(o.inputs)} }`};
let started = false, push = null, current = {};
const set = (next) => { current = next || {}; if (push) push(current); };
window.addEventListener('message', async (e) => {
  const m = e.data;
  if (e.source !== host || !m || typeof m !== 'object') return;
  if (m.type === 'widget-inputs' && started) return set(m.inputs);
  if (m.type === 'widget-reveal' && started && rt && rt.onReveal) return rt.onReveal(String(m.id || ''));
  if (m.type !== 'widget-start' || started) return;
  started = true;
  current = (fixed ? fixed.inputs : m.inputs) || {};
  try {
    if (!held.factory) throw new Error('The widget did not load');
    const mod = { exports: {} };
    const require = (name) => {
      if (Object.prototype.hasOwnProperty.call(rt.modules, name) && (!allowed || allowed.includes(name))) return rt.modules[name];
      throw new Error('Cannot import ' + name);
    };
    const R = rt.modules.react;
    held.factory(require, mod, mod.exports, R);
    const exports = mod.exports && mod.exports.__esModule ? mod.exports : { default: mod.exports };
    const root = document.getElementById('root');
    const C = exports.default;
    if ((typeof C === 'function' && !isAsyncFunction(C)) || isExoticComponent(C)) {
      const r = rt.createRoot(root, { onCaughtError: () => {} });
      const Live = () => {
        const [props, to] = R.useState(current);
        R.useLayoutEffect(() => { push = to; to(current); }, []);
        return R.createElement(C, props);
      };
      await renderFirst(r, R.createElement, R.Component, R.createElement(Live), fail);
    } else {
      await mountDefaultExport(exports, root, current, [R, { createRoot: rt.createRoot }]);
    }
    let last = -1, sent = 0, timer = 0;
    const size = () => {
      timer = 0;
      const height = Math.ceil(document.body.getBoundingClientRect().height);
      if (height !== last) { last = height; sent = Date.now(); send({ type: 'widget-resize', height }); }
    };
    // At most ten a second, the first at once.
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => {
      if (timer) return;
      const wait = sent + 100 - Date.now();
      if (wait > 0) timer = setTimeout(size, Math.min(wait, 100)); else size();
    }).observe(document.body);
    size();
    send({ type: 'widget-mounted' });
  } catch (err) { fail(err); }
});
send({ type: 'widget-ready' });
})();`;
