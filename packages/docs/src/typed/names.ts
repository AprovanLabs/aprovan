// What a path alone says about a typed file. Imports only path helpers.
import { extensionOf, nameOf } from '../files.js';

export type Encoding = 'md' | 'yaml' | 'json';

/** Keys every typed file shares, in the order writers emit them. */
export const SHARED_KEYS = [
  'doc',
  'id',
  'title',
  'summary',
  'tags',
  'links',
  'state',
  'data',
  'import',
];

export const TYPE_NAME = /^[a-z][a-z0-9-]{0,31}$/u;

/** Names no extension may claim. */
export const RESERVED_TYPES = new Set([
  ...SHARED_KEYS,
  'document',
  'deck',
  'slides',
  'sheet',
  'whiteboard',
  'board',
  'widget',
  'html',
  'image',
  'video',
  'extension',
  'package',
  'schema',
  'config',
  'lock',
  'agent',
  'collection',
  'book',
  'longform',
  'shelf',
]);

/** Built-in types known by their suffix alone. */
const BY_SUFFIX = new Set(['sheet']);

export function encodingOf(path: string): Encoding | undefined {
  const ext = extensionOf(path);
  if (ext.endsWith('.md')) return 'md';
  if (ext === '.json') return 'json';
  return ext === '.yaml' || ext === '.yml' ? 'yaml' : undefined;
}

/** The type a compound suffix such as `.kanban.yaml` suggests. */
export function suffixType(path: string): string | undefined {
  const ext = extensionOf(path);
  if (!ext || ext === '.slides.md' || !encodingOf(path)) return undefined;
  const stem = nameOf(path).slice(0, -ext.length);
  const at = stem.lastIndexOf('.');
  if (at <= 0) return undefined;
  const t = stem.slice(at + 1).toLowerCase();
  if (!TYPE_NAME.test(t)) return undefined;
  if (BY_SUFFIX.has(t)) return ext === '.md' ? undefined : t;
  return RESERVED_TYPES.has(t) ? undefined : t;
}

/** The built-in data type a path names. */
export function builtinData(path: string): string | undefined {
  const t = suffixType(path);
  return t && BY_SUFFIX.has(t) ? t : undefined;
}

/** The path without its whole compound suffix. */
export function typedStem(path: string): string {
  const t = suffixType(path);
  return path.slice(
    0,
    path.length - extensionOf(path).length - (t ? t.length + 1 : 0),
  );
}
