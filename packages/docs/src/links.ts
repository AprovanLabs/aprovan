// The references a document holds, and rewriting them in place.
import { defOf, formatOf, type BlockDefs } from './blocks.js';
import {
  applyEdits,
  asDoc,
  editable,
  headOf,
  setMeta,
  updateBlock,
  type Edit,
} from './edit.js';
import { relativePath } from './files.js';
import { own, readProps, type Json } from './json.js';
import { openerAt, quoteValue, type Span } from './markdown.js';
import { strings } from './outline.js';
import {
  addresses,
  blocksOf,
  isBlock,
  layouts,
  parse,
  walk,
  type BlockNode,
  type Doc,
} from './parse.js';
import { encodePath, resolveRef, splitRef } from './refs.js';
import { fileTree, type Tree } from './tree.js';

export interface Ref extends Span {
  /** The reference as written. */
  ref: string;
  kind: 'link' | 'image' | 'embed' | 'prop' | 'meta' | 'import';
  /** The block that holds it. */
  block?: string;
  /** The prop, or the `import` name. */
  key?: string;
}

export interface RefOptions {
  /** Blocks the host adds, whose `ref` props are followed too. */
  blocks?: BlockDefs;
}

interface Held extends Ref {
  /** Where the text of the reference sits, when it can be replaced alone. */
  at?: Span;
  quote?: string;
  node?: BlockNode;
}

const isFileImport = (v: string): boolean => /^(?:\.{1,2})?\//u.test(v);

function held(doc: Doc, { blocks }: RefOptions): Held[] {
  const out: Held[] = [];
  const src = doc.source;
  if (doc.head) {
    const head = headOf(doc)!;
    const base = head.open.length;
    const find = (ref: string, after: number): Span | undefined => {
      const i = head.inner.indexOf(ref, after);
      return i < 0
        ? undefined
        : { start: base + i, end: base + i + ref.length };
    };
    const keyAt = (k: string): number =>
      Math.max(
        0,
        head.inner.search(
          new RegExp(`(?:^|[\\n{,])\\s*["']?${k}["']?\\s*:`, 'u'),
        ),
      );
    let from = keyAt('links');
    for (const ref of strings(own(doc.meta, 'links'))) {
      const at = find(ref, from);
      if (at) from = at.end - base;
      out.push({ ref, kind: 'meta', ...(at ?? doc.head), at });
    }
    const imports = own(doc.meta, 'import');
    if (imports && typeof imports === 'object' && !Array.isArray(imports))
      for (const [key, ref] of Object.entries(imports))
        if (typeof ref === 'string' && isFileImport(ref)) {
          const at = find(ref, keyAt('import'));
          out.push({ ref, kind: 'import', key, ...(at ?? doc.head), at });
        }
  }
  walk(doc.children, (n) => {
    if (isBlock(n)) {
      const def = defOf(n.name, blocks);
      const layout = layouts.get(n);
      if (!def || !layout) return;
      for (const [key, v] of Object.entries(n.props)) {
        if (formatOf(def, key) !== 'ref' || typeof v !== 'string' || !v.trim())
          continue;
        const r: Held = {
          ref: v,
          kind: n.name === 'Embed' ? 'embed' : 'prop',
          block: n.name,
          key,
          start: n.start,
          end: layout.open,
          node: n,
        };
        const fenced =
          layout.fence &&
          Object.hasOwn(safeProps(layout.fence.text, layout.fence.lang), key);
        if (fenced) {
          const f = layout.fence!;
          const text = src.slice(f.start, f.end);
          const i = text.indexOf(v);
          r.start = f.start;
          r.end = f.end;
          if (i >= 0 && text.indexOf(v, i + 1) < 0) {
            r.at = { start: f.start + i, end: f.start + i + v.length };
            r.start = r.at.start;
            r.end = r.at.end;
          }
        } else {
          const a = openerAt(src, layout.at, layout.open)
            .attributes.filter((x) => x.key === key)
            .at(-1);
          if (a) {
            r.at = { start: a.from, end: a.to };
            r.quote = a.quote;
            r.start = a.from;
            r.end = a.to;
          }
        }
        out.push(r);
      }
      return;
    }
    if (
      (n.type === 'link' || n.type === 'image' || n.type === 'definition') &&
      n.url
    ) {
      const at = addresses.get(n);
      out.push({
        ref: n.url,
        kind: n.type === 'image' ? 'image' : 'link',
        ...(at ?? { start: n.start, end: n.end }),
        at,
      });
    }
  });
  return out;
}

function safeProps(text: string, lang: 'yaml' | 'json'): Record<string, Json> {
  try {
    return readProps(text, lang);
  } catch {
    return {};
  }
}

const bare = ({ ref, kind, block, key, start, end }: Held): Ref => ({
  ref,
  kind,
  ...(block !== undefined ? { block } : {}),
  ...(key !== undefined ? { key } : {}),
  start,
  end,
});

/** Every reference in a document, in reading order. */
export const refsOf = (d: Doc | string, options: RefOptions = {}): Ref[] =>
  held(asDoc(d), options).map(bare);

/**
 * Replaces references in place. `to` returns the new reference, or
 * undefined to keep it.
 */
export function relink(
  d: Doc | string,
  to: (ref: Ref) => string | undefined,
  options: RefOptions = {},
): string {
  const doc = asDoc(d);
  const all = held(doc, options);
  const next = all.map((r) => {
    const v = to(bare(r));
    return v === undefined || v === r.ref ? undefined : v;
  });
  if (next.every((v) => v === undefined)) return doc.source;
  editable(doc);

  const edits: Edit[] = [];
  const later: [Held, string][] = [];
  all.forEach((r, i) => {
    const v = next[i];
    if (v === undefined) return;
    const text = r.at && written(doc.source, r, v);
    if (text === undefined) later.push([r, v]);
    else edits.push({ ...r.at!, text });
  });
  let out = applyEdits(doc.source, edits);
  const expect = all.map((r, i) => next[i] ?? r.ref).join('\n');
  if (
    !later.length &&
    held(parse(out), options)
      .map((r) => r.ref)
      .join('\n') === expect
  )
    return out;

  // Some references need their surroundings rewritten.
  const index = new Map<BlockNode, number>();
  blocksOf(doc.children).forEach((b, i) => index.set(b, i));
  const meta: Record<string, Json> = {};
  const links = strings(own(doc.meta, 'links'));
  const imports = {
    ...((own(doc.meta, 'import') ?? {}) as Record<string, Json>),
  };
  let l = 0;
  const perBlock = new Map<number, Record<string, Json>>();
  const direct: Edit[] = [];
  all.forEach((r, i) => {
    const v = next[i];
    if (r.kind === 'meta') {
      if (v !== undefined) meta['links'] = links;
      if (v !== undefined) links[l] = v;
      l++;
    } else if (v === undefined) return;
    else if (r.kind === 'import') {
      imports[r.key!] = v;
      meta['import'] = imports;
    } else if (r.node) {
      const k = index.get(r.node)!;
      perBlock.set(k, { ...perBlock.get(k), [r.key!]: v });
    } else if (r.at)
      direct.push({ ...r.at, text: written(doc.source, r, v) ?? v });
  });
  out = applyEdits(doc.source, direct);
  for (const [k, props] of perBlock) {
    const now = parse(out);
    const b = blocksOf(now.children)[k];
    if (b && !b.broken) out = updateBlock(now, b, { props });
  }
  if (typeof own(doc.meta, 'links') === 'string' && meta['links'])
    meta['links'] = links[0]!;
  return Object.keys(meta).length ? setMeta(out, meta) : out;
}

function written(src: string, r: Held, v: string): string | undefined {
  const at = r.at!;
  if (r.kind === 'link' || r.kind === 'image') {
    const angled = src[at.start - 1] === '<';
    const clean = v
      .replace(/[\\<>]/gu, '\\$&')
      .replace(/&(?=#?\w+;)/gu, '&amp;');
    return angled || !/[\s()]/u.test(clean) ? clean : `<${clean}>`;
  }
  if (r.quote === '"') return quoteValue(v);
  if (r.quote === "'") return quoteValue(v).replace(/'/gu, '&#39;');
  if (r.quote === '')
    return /^[\w./#%:@~+,$-][^\s"'<>=`{}]*$/u.test(v)
      ? v
      : `"${quoteValue(v)}"`;
  // Inside YAML or JSON only plain text is safe to swap.
  const before = src[at.start - 1] ?? '';
  const after = src[at.end] ?? '';
  const whole = /[\s"'[,]|^$/u.test(before) && /[\s"',\]}]|^$/u.test(after);
  return whole && /^[\w./%~@+-][\w./#%~@+,=-]*$/u.test(v) && !v.includes(',')
    ? v
    : undefined;
}

export type Moves =
  | Record<string, string>
  | ((path: string) => string | undefined);

/** Where a path ends up after moves of files or folders. */
function movedTo(moves: Moves): (path: string) => string {
  if (typeof moves === 'function') return (p) => moves(p) ?? p;
  const keys = Object.keys(moves).sort((a, b) => b.length - a.length);
  return (p) => {
    const k = keys.find((m) => p === m || p.startsWith(`${m}/`));
    return k === undefined ? p : moves[k]! + p.slice(k.length);
  };
}

export interface MoveOptions extends RefOptions {
  /** The tree before the move, so folder links and host ids are followed. */
  tree?: Tree;
}

/**
 * Rewrites the references in the document at `from` so they still lead to
 * the same files after `moves`. Each keeps its relative or rooted form.
 */
export function followMoves(
  d: Doc | string,
  from: string,
  moves: Moves,
  options: MoveOptions = {},
): string {
  const now = movedTo(moves);
  const here = now(from);
  return relink(
    d,
    ({ ref, kind }) => {
      const t = resolveRef(from, ref);
      const parts = splitRef(ref);
      // Host ids and outside addresses don't depend on where files are.
      if (t.type !== 'local' || !parts.path) return undefined;
      let dest = now(t.path);
      let folder = parts.path.endsWith('/');
      if (options.tree) {
        const hit = options.tree.locate(from, ref);
        if (!hit) return undefined;
        if (hit.path !== t.path) {
          if (options.tree.owner(t.path) !== hit.path) return undefined;
          const there = now(hit.path);
          const home = fileTree([there]).home(there);
          if (there === hit.path) dest = t.path;
          else if (home) dest = home;
          else {
            dest = there;
            folder = false;
          }
        }
      }
      const again = resolveRef(here, ref);
      if (again.type === 'local' && again.path === dest) return undefined;
      const rooted = parts.path.startsWith('/');
      let path = rooted
        ? `/${encodePath(dest)}`
        : encodePath(relativePath(here, dest));
      if (
        !rooted &&
        !/^\.\.?(?:\/|$)/u.test(path) &&
        (parts.path.startsWith('./') || kind === 'import')
      )
        path = `./${path}`;
      if (folder && !path.endsWith('/')) path += '/';
      return path + parts.suffix;
    },
    options,
  );
}
