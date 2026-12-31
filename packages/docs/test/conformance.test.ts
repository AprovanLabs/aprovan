// Runs the conformance fixtures in spec/fixtures. `UPDATE_FIXTURES=1` rewrites
// their expectations from this implementation.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  boardRefs,
  expandBoard,
  followBoardMoves,
  shortenBoard,
  type BoardElement,
} from '../src/board/index.js';
import {
  answers,
  blocksOf,
  readEditable,
  updateProps,
  describe as about,
  DocError,
  matches,
  setValues,
  showValue,
  valuesOf,
  fileTree,
  followMoves,
  kindOf,
  merge,
  parse,
  resolveRef,
  refsOf,
  settle,
  slides,
  toBlock,
  toPlain,
  validate,
  type Json,
  type Node,
  type Props,
} from '../src/index.js';
import { load, snapshot } from '../src/data/index.js';
import { feedbackCase, reviewCase } from './review-fixtures.js';

const dir = new URL('../spec/fixtures/', import.meta.url);
const update = process.env['UPDATE_FIXTURES'] === '1';

/** Multiline text may be written as a list of lines. */
type Text = string | string[];
const text = (t: Text): string =>
  Array.isArray(t) ? t.map((l) => `${l}\n`).join('') : t;
const lines = (t: string): Text => {
  const l = t.split('\n');
  return l.length > 1 && l.at(-1) === '' ? l.slice(0, -1) : t;
};

const strip = (n: Node): unknown => {
  const { start: _s, end: _e, children, ...rest } = n;
  if (n.type === 'block') {
    const b = n;
    return {
      type: 'block',
      form: b.form,
      ...toBlock(b),
      ...(b.broken ? { broken: true } : {}),
      ...(b.children.length ? { children: b.children.map(strip) } : {}),
    };
  }
  return { ...rest, ...(children ? { children: children.map(strip) } : {}) };
};

type Case = Record<string, any>;

const suites: Record<string, (c: Case) => Json | unknown> = {
  data: (c) => {
    const files = Object.fromEntries(
      Object.entries(c['files']).map(([k, v]) => [k, text(v as Text)]),
    );
    const doc = parse(text(c['source']));
    const { values, refs, problems } = load(doc, c['path'], snapshot(files));
    return {
      values,
      refs,
      problems: problems.map((p) => p.name),
      plain: lines(toPlain(doc, { values, refs })),
    };
  },
  parse: (c) => {
    const doc = parse(text(c['source']));
    return {
      ...(doc.version !== 1 ? { version: doc.version } : {}),
      ...(doc.readOnly ? { readOnly: true } : {}),
      ...(Object.keys(doc.meta).length ? { meta: doc.meta } : {}),
      ...(Object.keys(doc.state).length ? { state: doc.state } : {}),
      tree: doc.children.map(strip),
      ...(doc.problems.length
        ? { problems: doc.problems.map((p) => p.code) }
        : {}),
    };
  },
  outline: (c) => {
    const doc = parse(text(c['source']));
    return c['deck']
      ? slides(doc).map((s) => ({
          title: s.title,
          cover: s.cover,
          nodes: s.nodes.map((n) => (n.type === 'block' ? n.name : n.type)),
          notes: s.notes.map((n) => doc.source.slice(n.start, n.end)),
        }))
      : { ...about(doc) };
  },
  review: reviewCase,
  feedback: feedbackCase,
  kinds: (c) => kindOf(c['path']) ?? null,
  refs: (c) => resolveRef(c['from'], c['ref']),
  tree: (c) => {
    const ids: Record<string, string> = c['ids'] ?? {};
    const tree = fileTree(c['files'], {
      find: (r) => (Object.hasOwn(ids, r) ? ids[r] : undefined),
    });
    return {
      located: (c['locate'] as [string, string][]).map(
        ([f, r]) => tree.locate(f, r) ?? null,
      ),
      owners: Object.fromEntries(
        (c['folders'] as string[]).map((f) => [f, tree.owner(f) ?? null]),
      ),
      parents: Object.fromEntries(
        (c['files'] as string[]).map((f) => [f, tree.parent(f) ?? null]),
      ),
    };
  },
  links: (c) => {
    const doc = parse(text(c['source']));
    return {
      refs: refsOf(doc).map(({ ref, kind }) => ({
        ref,
        kind,
        target: resolveRef(c['path'], ref),
      })),
      ...(c['moves']
        ? {
            moved: lines(
              followMoves(
                doc,
                c['path'],
                c['moves'],
                c['files'] ? { tree: fileTree(c['files']) } : {},
              ),
            ),
          }
        : {}),
    };
  },
  validate: (c) =>
    validate(text(c['source']), {
      ...(c['path'] ? { path: c['path'] } : {}),
      ...(c['files'] ? { tree: fileTree(c['files']) } : {}),
    }).map((p) => p.code),
  plain: (c) =>
    lines(toPlain(text(c['source']), { values: (c['values'] ?? {}) as Props })),
  answers: (c) => {
    const o = c['path'] ? { path: c['path'] as string } : {};
    let src = c['board'] ? JSON.stringify(c['board']) : text(c['source']);
    if (c['set'])
      try {
        src = setValues(src, c['set'], o);
      } catch (e) {
        if (e instanceof DocError) return { error: e.code };
        throw e;
      }
    const values = valuesOf(src, o);
    return {
      answers: answers(src, o).map((a) => ({ ...a, shown: showValue(a) })),
      values,
      ...(c['set'] && !c['board'] ? { source: lines(src) } : {}),
      ...(c['when']
        ? {
            matches: (c['when'] as Case[]).map((w) =>
              matches(w as any, values),
            ),
          }
        : {}),
    };
  },
  editable: (c) => {
    if (!c['target']) return readEditable(c['editable']) ?? null;
    const src = c['board'] ? JSON.stringify(c['board']) : text(c['source']);
    try {
      const out = updateProps(
        src,
        c['target'],
        c['props'],
        c['editable'],
        c['path'] ? { path: c['path'] } : {},
      );
      if (c['board'])
        return (JSON.parse(out).elements as BoardElement[]).find(
          (e) => e['id'] === c['target'],
        )!['customData'].block.props;
      return {
        props: blocksOf(parse(out).children).find((b) => b.id === c['target'])!
          .props,
        values: valuesOf(out),
      };
    } catch (e) {
      if (e instanceof DocError) return { error: e.code };
      throw e;
    }
  },
  boards: (c) => {
    const j = (v: unknown): string => JSON.stringify(v);
    if (c['author'])
      return (
        JSON.parse(expandBoard(c['author'])).elements as BoardElement[]
      ).map(
        ({
          id,
          type,
          x,
          y,
          width,
          height,
          frameId,
          link,
          customData,
          name,
        }) => ({
          id,
          type,
          x,
          y,
          width,
          height,
          ...(name ? { name } : {}),
          ...(frameId ? { frameId } : {}),
          ...(link ? { link, customData } : {}),
        }),
      );
    if (c['base']) {
      const m = merge(j(c['base']), j(c['mine']), j(c['theirs']), {
        path: 'b.excalidraw',
      });
      const els = (t: string) =>
        (JSON.parse(t).elements as BoardElement[]).map(
          ({ version: _v, versionNonce: _n, updated: _u, ...e }) => e,
        );
      return {
        elements: els(m.text),
        ...(m.conflicts.length
          ? {
              conflicts: m.conflicts.map((k) => k.key),
              settledTheirs: els(settle(m, 'theirs')),
            }
          : {}),
      };
    }
    const src = j(c['board']);
    if (c['part'])
      return {
        short: shortenBoard(src),
        part: shortenBoard(src, c['part']).map((e) => e.id),
      };
    return {
      refs: boardRefs(src).map((r) => ({
        ...r,
        target: resolveRef(c['path'], r.ref),
      })),
      moved: boardRefs(followBoardMoves(src, c['path'], c['moves'])).map(
        (r) => r.ref,
      ),
    };
  },
  merge: (c) => {
    const m = merge(
      text(c['base']),
      text(c['mine']),
      text(c['theirs']),
      c['path'] ? { path: c['path'] } : {},
    );
    for (const k of m.conflicts)
      expect(m.text.slice(k.start, k.end)).toBe(k.mine);
    expect(settle(m, 'mine')).toBe(m.text);
    return {
      text: lines(m.text),
      ...(m.conflicts.length
        ? {
            conflicts: m.conflicts.map(({ kind, key, base, mine, theirs }) => ({
              kind,
              ...(key ? { key } : {}),
              base,
              mine,
              theirs,
            })),
          }
        : {}),
    };
  },
};

for (const file of readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .sort()) {
  const name = file.replace(/\.json$/u, '');
  const url = new URL(file, dir);
  const cases = JSON.parse(readFileSync(url, 'utf8')) as Case[];
  const run = suites[name];
  if (!run) throw new Error(`No runner for ${file}`);
  if (update) {
    for (const c of cases) c['expect'] = run(c);
    writeFileSync(url, `${JSON.stringify(cases, null, 2)}\n`);
  }
  describe(name, () => {
    for (const c of cases)
      it(c['name'], () => {
        expect(JSON.parse(JSON.stringify(run(c)))).toEqual(c['expect']);
      });
  });
}
