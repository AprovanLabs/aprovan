// The `docs` module inside an extension's frame.
import type { Props } from '../types.js';

/** What an extension imports from `docs`. */
export interface DocsClient {
  /** Text of granted files by reference. */
  read(refs: string[]): Promise<Record<string, string>>;
  /** An image as a data URL. */
  image(ref: string): Promise<string>;
  /** The bytes of an image. */
  media(ref: string): Promise<{ type: string; bytes: Uint8Array }>;
  open(ref: string, o?: { edit?: boolean }): Promise<void>;
  /** Changes declared frontmatter keys. `null` removes one. */
  write(meta: Props): Promise<void>;
  create(ref: string, text: string): Promise<void>;
  /** Builds a declared export and hands it to the host. Call from a click. */
  export(
    id: string,
    name: string,
    build: () => Promise<Uint8Array | string> | Uint8Array | string,
  ): Promise<void>;
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<void>;
  scroll(top: number): void;
}

/** A classic script that provides `docs` in a Patchwork frame. */
export const EXTENSION_RUNTIME = `(() => {
const rt = window.__patchwork;
let flying = 0; const line = [];
const pump = () => { while (flying < 4 && line.length) { const j = line.shift(); flying++;
  rt.call('docs', j.op, j.args).then(j.ok, j.no).finally(() => { flying--; pump(); }); } };
const call = (op, args) => new Promise((ok, no) => { line.push({ op, args: args || {}, ok, no }); pump(); });
const enc = (b) => { let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode.apply(null, b.subarray(i, i + 32768)); return btoa(s); };
const dec = (s) => { const t = atob(s); const b = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) b[i] = t.charCodeAt(i); return b; };
const done = () => undefined;
const STEP = 384 * 1024;
rt.modules.docs = {
  __esModule: true,
  read: async (refs) => { const out = {}; for (let i = 0; i < refs.length; i += 100) Object.assign(out, await call('read', { refs: refs.slice(i, i + 100) })); return out; },
  image: async (ref) => { const m = await call('media', { ref }); return 'data:' + m.type + ';base64,' + m.base64; },
  media: async (ref) => { const m = await call('media', { ref }); return { type: m.type, bytes: dec(m.base64) }; },
  open: (ref, o) => call('open', { ref, edit: Boolean(o && o.edit) }).then(done),
  write: (meta) => call('write', { meta }).then(done),
  create: (ref, text) => call('create', { ref, text: text || '' }).then(done),
  export: async (id, name, build) => {
    await call('export', { id, name, begin: true });
    let b = await build();
    if (typeof b === 'string') b = new TextEncoder().encode(b);
    let i = 0;
    do { const end = Math.min(b.length, i + STEP);
      await call('export', { id, data: enc(b.subarray(i, end)), last: end === b.length }); i = end; } while (i < b.length);
  },
  get: async (key) => (await call('get', { key })).value,
  set: (key, value) => call('set', { key, value: value === undefined ? null : value }).then(done),
  scroll: (top) => { call('scroll', { top }).catch(done); },
};
})();`;
