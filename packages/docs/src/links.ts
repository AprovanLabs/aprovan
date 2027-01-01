// The references a document holds, and rewriting them in place.
import { deckRefs, notRef } from './deck/blocks.js';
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
import { own, readProps, type Json } from './json.js';
import { openerAt, quoteValue, type Span } from './markdown.js';
import { strings } from './outline.js';
import {
  addresses,
  blocksOf,
  isBlock,
  layouts,
  readings,
  parse,
  walk,
  type BlockNode,
  type Doc,
} from './parse.js';
import { destination, follower, type Moves } from './moves.js';
import { dirOf, joinPath, normalizePath, relativePath } from './files.js';
import { mapSources, refBinding, splitGlob } from './sources.js';
import type { Tree } from './tree.js';

export interface Ref extends Span {
  /** The reference as written. */
  ref: string;
  kind: 'link' | 'image' | 'embed' | 'prop' | 'meta' | 'import' | 'data';
  /** The block that holds it. */
  block?: string;
  /** The prop, or the `import` or `data` name. */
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
    let seen = keyAt('data');
    const whole = doc.head;
    mapSources(own(doc.meta, 'data'), (ref, key, glob) => {
      if (glob) return undefined;
      const at = find(ref, seen);
      if (at) seen = at.end - base;
      out.push({ ref, kind: 'data', key, ...(at ?? whole), at });
      return undefined;
    });
    for (const [key, ref] of deckRefs(own(doc.meta, 'deck'))) {
      const at = find(ref, keyAt('deck'));
      out.push({ ref, kind: 'prop', key: `deck.${key}`, ...(at ?? doc.head), at });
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
        if (refBinding(v) || notRef(n.name, key, v)) continue;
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
      n.url &&
      !refBinding(n.url)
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
    held(parse(out, readings.get(doc)), options)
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
  const data: (string | undefined)[] = [];
  const perBlock = new Map<number, Record<string, Json>>();
  const direct: Edit[] = [];
  all.forEach((r, i) => {
    const v = next[i];
    if (r.kind === 'meta') {
      if (v !== undefined) meta['links'] = links;
      if (v !== undefined) links[l] = v;
      l++;
    } else if (r.kind === 'data') data.push(v);
    else if (v === undefined) return;
    else if (r.kind === 'import') {
      imports[r.key!] = v;
      meta['import'] = imports;
    } else if (!r.node && r.kind === 'prop' && r.key?.startsWith('deck.')) {
      const deck = (meta['deck'] ?? own(doc.meta, 'deck')) as Record<string, Json>;
      meta['deck'] = { ...deck, [r.key.slice(5)]: v };
    } else if (r.node) {
      const k = index.get(r.node)!;
      perBlock.set(k, { ...perBlock.get(k), [r.key!]: v });
    } else if (r.at)
      direct.push({ ...r.at, text: written(doc.source, r, v) ?? v });
  });
  out = applyEdits(doc.source, direct);
  for (const [k, props] of perBlock) {
    const now = parse(out, readings.get(doc));
    const b = blocksOf(now.children)[k];
    if (b && !b.broken && !layouts.get(b)?.lenient)
      out = updateBlock(now, b, { props });
  }
  if (data.some((v) => v !== undefined)) {
    let i = 0;
    const next = mapSources(own(doc.meta, 'data'), (_r, _n, glob) =>
      glob ? undefined : data[i++],
    );
    if (next.changed) meta['data'] = next.value!;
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
  const doc = asDoc(d);
  const out = relink(doc, followRef(from, moves, options), options);
  if (own(doc.meta, 'data') === undefined) return out;
  const next = parse(out);
  const data = followGlobs(own(next.meta, 'data'), from, moves);
  return data === undefined ? out : setMeta(next, { data });
}

/** What one reference becomes after `moves`. */
export function followRef(
  from: string,
  moves: Moves,
  options: MoveOptions = {},
): (r: Ref) => string | undefined {
  const follow = follower(from, moves, options.tree);
  return ({ ref, kind }) =>
    follow(ref, {
      plain: kind !== 'link' && kind !== 'image',
      dotted: kind === 'import',
    });
}

/** `data` with its patterns following `moves`, when any changed. */
export function followGlobs(
  raw: Json | undefined,
  from: string,
  moves: Moves,
): Json | undefined {
  if (raw === undefined) return undefined;
  const now = destination(moves);
  const here = now(from);
  const moved = mapSources(raw, (glob, _n, pattern) => {
    if (!pattern) return undefined;
    const [fixed, rest] = splitGlob(glob);
    const rooted = glob.startsWith('/');
    const dir = normalizePath(rooted ? fixed : joinPath(dirOf(from), fixed));
    if (dir === undefined) return undefined;
    const dest = now(dir);
    const again = normalizePath(rooted ? fixed : joinPath(dirOf(here), fixed));
    if (again === dest) return undefined;
    if (rooted) return `/${joinPath(dest, rest)}`;
    const rel = relativePath(here, dest);
    return rel === '.' ? rest : `${rel}/${rest}`;
  });
  return moved.changed ? moved.value : undefined;
}
