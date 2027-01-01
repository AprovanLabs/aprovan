// Adapters over the document and whiteboard code that predates types.
import { blockIn, boardRefs, bump, live, mergeBoards, parseBoard, relinkBoard, writeBoard } from '../board/model.js';
import { describeBoard, framesOf, patchBoard, shortenBoard } from '../board/short.js';
import { applyEdits, updateBlock, writeBlock } from '../edit.js';
import { DocError, type Json, type Props } from '../json.js';
import { refsOf, relink } from '../links.js';
import { mergeDoc } from '../merge.js';
import { anchor, describe } from '../outline.js';
import { blocksOf, parse } from '../parse.js';
import { toPlain } from '../plain.js';
import { boardPlan } from '../review/board.js';
import { docPlan } from '../review/doc.js';
import { textPlan } from '../review/text.js';
import { validate } from '../validate.js';
import { asBlock, docBlocks } from './declared.js';
import { fail, fresh, setDocMeta, writable } from './model.js';
import type { Patch, TypeAdapter, TypeDef, TypedFile } from './types.js';

const def = (name: string, label: string, encoding: 'md' | 'json'): TypeDef => ({
  name,
  label,
  version: 1,
  encoding,
  schema: { type: 'object' },
});

const body = (f: TypedFile, fragment = ''): string | undefined => {
  const doc = f.doc!;
  if (!fragment) return doc.source.slice(doc.head?.end ?? 0).trim();
  const at = anchor(doc, fragment);
  return at && doc.source.slice(at.start, at.end).trim();
};

/** Markdown documents. Existing functions keep their own paths. */
export function markdownAdapter(name = 'document', label = 'Document'): TypeAdapter {
  return {
    def: def(name, label, 'md'),
    handles: () => false,
    describe: (f) => describe(f.doc!),
    validate: (f) => validate(f.doc!, { path: f.path }),
    refs: (f) => refsOf(f.doc!),
    relink: (f, to) => (f.readOnly ? f.source : relink(f.doc!, to)),
    setMeta: setDocMeta,
    blocks: docBlocks,
    setProps(f, id, props) {
      writable(f);
      return updateBlock(f.doc!, id, { props });
    },
    patch(f, p: Patch) {
      writable(f);
      let out = f.source;
      for (const id of p.remove ?? []) {
        const b = blocksOf(parse(out).children).find((x) => x.id === id);
        if (!b) throw new DocError('not-found', `There is no block ${id}`);
        out = applyEdits(out, [{ start: b.start, end: b.end, text: '' }]);
      }
      for (const e of p.set ?? []) {
        const { id, name: n, label, body: inner, ...props } = e;
        const b = blocksOf(parse(out).children).find((x) => x.id === id);
        if (b)
          out = updateBlock(out, id, {
            props: Object.fromEntries(Object.entries(props).map(([k, v]) => [k, v ?? undefined])),
            ...(typeof label === 'string' ? { label } : {}),
            ...(typeof inner === 'string' ? { body: inner } : {}),
          });
        else {
          const made = asBlock({ id, name: n ?? null, label: label ?? null, props, body: inner ?? null });
          if (!made) return fail(`There is no block ${id}. Give name to add one`);
          out = `${out.trimEnd()}\n\n${writeBlock(made)}\n`;
        }
      }
      return out;
    },
    merge: (b, m, t) => mergeDoc(b.source, m.source, t.source),
    diff: (a, b) => docPlan(a.source, b.source),
    read: (f, fragment) => body(f, fragment),
    plain(f, fragment = '') {
      if (!fragment) return toPlain(f.doc!);
      const part = body(f, fragment);
      return part === undefined ? '' : toPlain(part);
    },
    create: (_path, title) => fresh({ doc: 1, title }, 'md'),
  };
}

export function boardAdapter(): TypeAdapter {
  return {
    def: def('whiteboard', 'Whiteboard', 'json'),
    handles: () => false,
    describe: (f) => ({
      title: '',
      summary: describeBoard(f.source),
      tags: [],
      sections: framesOf(f.source).map((id) => ({ id, title: id, depth: 2 })),
    }),
    validate: (f) => f.problems,
    refs: (f) => boardRefs(f.source).map((r) => ({ ref: r.ref, kind: 'embed', block: 'Embed', key: 'of', start: 0, end: 0 })),
    relink: (f, to) =>
      relinkBoard(f.source, (r) => to({ ref: r.ref, kind: 'embed', block: 'Embed', key: 'of', start: 0, end: 0 })),
    setMeta: () => fail('A whiteboard has no shared keys'),
    blocks(f) {
      try {
        return live(parseBoard(f.source)).flatMap((e) => {
          const block = blockIn(e);
          return block ? [{ id: String(e.id), block }] : [];
        });
      } catch {
        return [];
      }
    },
    setProps(f, id, props) {
      const d = parseBoard(f.source);
      const e = live(d).find((x) => x.id === id);
      const b = blockIn(e);
      if (!e || !b) throw new DocError('not-found', `There is no block ${id}`);
      e.customData = { ...e.customData, block: { ...e.customData.block, props: { ...b.props, ...props } } };
      bump(e, e);
      return writeBoard(d);
    },
    patch: (f, p) => patchBoard(p, { prior: f.source }),
    merge: (b, m, t) => mergeBoards(b.source, m.source, t.source),
    diff: (a, b) => boardPlan(a.source, b.source) ?? textPlan(a.source, b.source),
    read(f, fragment): Json | undefined {
      try {
        return shortenBoard(f.source, fragment || undefined) as Props[];
      } catch {
        return undefined;
      }
    },
    plain: (f) => describeBoard(f.source),
    create: () => `${JSON.stringify({ type: 'excalidraw', version: 2, elements: [] }, null, 2)}\n`,
  };
}
