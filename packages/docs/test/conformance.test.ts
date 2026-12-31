// Runs the conformance fixtures in spec/fixtures. `UPDATE_FIXTURES=1` rewrites
// their expectations from this implementation.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  describe as about,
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
