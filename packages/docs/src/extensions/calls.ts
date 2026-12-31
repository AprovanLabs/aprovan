// The calls an extension's frame makes, under the service name `docs`.
// Everything in `args` is untrusted.
import { DocError, isProps, own, type Props } from '../json.js';
import { EXPORT_TYPES, type ExtensionManifest } from './manifest.js';

export const EXTENSION_SERVICE = 'docs';
/** Modules an extension may import. */
export const EXTENSION_IMPORTS = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'docs',
];
export const MAX_EXPORT = 64 * 1024 * 1024;
const CHUNK = 512 * 1024;
/** Frame limits that fit these calls. */
export const EXTENSION_LIMITS = {
  messageChars: CHUNK + 4096,
  perSecond: 200,
  pending: 8,
};

export interface Media {
  type: string;
  base64: string;
}

export interface Exported {
  id: string;
  label: string;
  name: string;
  type: string;
  bytes: Uint8Array;
}

/** What a host does for one open view. Missing members are unavailable. */
export interface ViewHost {
  manifest: ExtensionManifest;
  /** Whether the person just used the frame. */
  active(): boolean;
  /** Text of granted files by reference. */
  read(refs: string[]): Promise<Record<string, string>>;
  media(ref: string): Promise<Media>;
  open(ref: string, edit: boolean): Promise<void> | void;
  write?(meta: Props): Promise<void>;
  create?(ref: string, text: string): Promise<void>;
  save?(file: Exported): Promise<void> | void;
  get?(key: string): Promise<unknown>;
  set?(key: string, value: unknown): Promise<void>;
  scroll?(top: number): void;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const INDEX = new Map([...B64].map((c, i) => [c, i]));

export function fromBase64(s: string): Uint8Array {
  const body = s.replace(/=+$/u, '');
  const out = new Uint8Array(Math.floor((body.length * 3) / 4));
  let bits = 0;
  let acc = 0;
  let at = 0;
  for (let i = 0; i < body.length; i++) {
    const v = INDEX.get(body[i]!);
    if (v === undefined) throw new DocError('invalid', 'Bad base64');
    acc = ((acc << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (acc >> bits) & 255;
    }
  }
  return out;
}

export function toBase64(b: Uint8Array): string {
  const parts: string[] = [];
  let s = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i]! << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    s +=
      B64[n >> 18]! +
      B64[(n >> 12) & 63]! +
      (i + 1 < b.length ? B64[(n >> 6) & 63]! : '=') +
      (i + 2 < b.length ? B64[n & 63]! : '=');
    if (s.length > 8192) {
      parts.push(s);
      s = '';
    }
  }
  return parts.join('') + s;
}

/** A safe download name with the extension its type calls for. */
export function exportName(name: unknown, type: string): string {
  const ext = own(EXPORT_TYPES, type) ?? '';
  let base = String(name ?? '').normalize('NFC');
  if (base.toLowerCase().endsWith(ext)) base = base.slice(0, -ext.length);
  base = base
    .replace(/[^\p{L}\p{N} _'’-]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 80);
  return `${base || 'export'}${ext}`;
}

const no = (why: string): never => {
  throw new DocError('invalid', why);
};
const str = (a: Props, k: string, max = 1000): string => {
  const v = own(a, k);
  return typeof v === 'string' && v.length <= max ? v : no(`${k} must be text`);
};
function need<T>(f: T | undefined, what: string): T {
  if (f === undefined)
    throw new DocError('unavailable', `${what} is unavailable here`);
  return f;
}

/** Answers the calls of one frame. */
export function viewCalls(
  host: ViewHost,
): (operation: string, args: Record<string, unknown>) => Promise<unknown> {
  let sending:
    | { id: string; name: string; parts: Uint8Array[]; size: number }
    | undefined;
  const used = (what: string): void => {
    if (!host.active()) no(`${what} needs a click`);
  };
  return async (op, raw) => {
    const a = (isProps(raw) ? raw : {}) as Props;
    switch (op) {
      case 'read': {
        const refs = own(a, 'refs');
        if (
          !Array.isArray(refs) ||
          refs.length > 200 ||
          !refs.every((r) => typeof r === 'string')
        )
          return no('read takes up to 200 refs');
        return host.read(refs as string[]);
      }
      case 'media':
        return host.media(str(a, 'ref'));
      case 'open':
        used('Opening a file');
        await host.open(str(a, 'ref'), own(a, 'edit') === true);
        return {};
      case 'write': {
        used('Saving');
        const meta = own(a, 'meta');
        if (!isProps(meta)) return no('write takes { meta }');
        await need(host.write, 'Saving').call(host, meta);
        return {};
      }
      case 'create':
        used('Adding a file');
        await need(host.create, 'Adding files').call(
          host,
          str(a, 'ref'),
          str(a, 'text', 20_000),
        );
        return {};
      case 'get':
        return { value: (await host.get?.(str(a, 'key', 100))) ?? null };
      case 'set':
        await host.set?.(str(a, 'key', 100), own(a, 'value') ?? null);
        return {};
      case 'scroll': {
        const top = Number(own(a, 'top'));
        if (Number.isFinite(top) && host.active()) host.scroll?.(top);
        return {};
      }
      case 'export': {
        const save = need(host.save, 'Exporting');
        const id = str(a, 'id', 40);
        const def =
          host.manifest.exports.find((e) => e.id === id) ??
          no(`There is no export ${id}`);
        if (own(a, 'begin') === true) {
          used('Exporting');
          sending = {
            id,
            name: exportName(own(a, 'name'), def.type),
            parts: [],
            size: 0,
          };
          return {};
        }
        const s = sending;
        if (!s || s.id !== id) return no('No export is under way');
        const part = fromBase64(str(a, 'data', CHUNK));
        s.size += part.length;
        if (s.size > MAX_EXPORT) {
          sending = undefined;
          return no('That export is too large');
        }
        s.parts.push(part);
        if (own(a, 'last') === true) {
          sending = undefined;
          const bytes = new Uint8Array(s.size);
          let at = 0;
          for (const p of s.parts) {
            bytes.set(p, at);
            at += p.length;
          }
          await save.call(host, {
            id,
            label: def.label,
            name: s.name,
            type: def.type,
            bytes,
          });
        }
        return {};
      }
      default:
        return no(`Extensions can't call ${EXTENSION_SERVICE}.${op}`);
    }
  };
}
