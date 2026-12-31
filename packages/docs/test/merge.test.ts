import { describe, expect, it } from 'vitest';
import { merge, parse, settle } from '../src/index.js';

const doc = (...b: string[]): string => b.map((x) => `${x}\n`).join('\n');

function rng(seed: number): () => number {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

describe('merge', () => {
  it('settles conflicts either way', () => {
    const m = merge(doc('a', 'b', 'c'), doc('a', 'mine', 'c'), doc('a', 'c'));
    expect(settle(m, 'theirs')).toBe(doc('a', 'c'));
    expect(settle(m, 'base')).toBe(doc('a', 'b', 'c'));
    expect(settle(m, (c) => `${c.mine}!`)).toBe(doc('a', 'mine!', 'c'));
    const end = merge(doc('a', 'b'), doc('a', 'mine'), doc('a'));
    expect(settle(end, 'theirs')).toBe(doc('a'));
    const gone = merge(
      doc('a', 'b', 'c'),
      doc('a', 'c'),
      doc('a', 'theirs', 'c'),
    );
    expect(settle(gone, 'theirs')).toBe(doc('a', 'theirs', 'c'));
  });

  it('keeps CRLF', () => {
    const crlf = (s: string) => s.replace(/\n/gu, '\r\n');
    const b = crlf(`---\na: 1\nb: 1\n---\n\n${doc('x', 'y', 'z')}`);
    const m = merge(
      b,
      b.replace('a: 1', 'a: 2').replace('x', 'X'),
      b.replace('b: 1', 'b: 2').replace('z', 'Z'),
    );
    expect(m.conflicts).toEqual([]);
    expect(m.text).toBe(crlf(`---\na: 2\nb: 2\n---\n\n${doc('X', 'y', 'Z')}`));
  });

  it('falls back to lines for flow frontmatter', () => {
    const m = merge(
      '---\n{a: 1}\n---\n',
      '---\n{a: 2}\n---\n',
      '---\n{a: 3}\n---\n',
    );
    expect(m.conflicts).toHaveLength(1);
    expect(settle(m, 'theirs')).toBe('---\n{a: 3}\n---\n');
  });

  it('treats whiteboards as whole files for now', () => {
    expect(
      merge('a\nb\nc\n', 'A\nb\nc\n', 'a\nb\nC\n', { path: 'x.excalidraw' })
        .conflicts[0]!.kind,
    ).toBe('file');
  });

  it('handles large rewrites', () => {
    const big = (p: string) =>
      Array.from({ length: 3000 }, (_, i) => `${p}${i}\n`).join('');
    const m = merge(big('a'), big('b'), big('c'), { path: 'x.ts' });
    expect(m.text).toBe(big('b'));
    expect(settle(m, 'theirs')).toBe(big('c'));
  });

  it('keeps every independent edit and is symmetric', () => {
    const r = rng(7);
    for (let round = 0; round < 200; round++) {
      const n = 4 + Math.floor(r() * 12);
      const base = Array.from({ length: n }, (_, i) => `block ${i}`);
      const mine: string[] = [];
      const theirs: string[] = [];
      const want: string[] = [];
      for (const b of base) {
        const roll = r();
        const who = roll < 0.3 ? 'm' : roll < 0.6 ? 't' : '';
        const op = Math.floor(r() * 3);
        const edit =
          op === 0 ? [`${b} edited`] : op === 1 ? [] : [`new ${b}`, b];
        mine.push(...(who === 'm' ? edit : [b]));
        theirs.push(...(who === 't' ? edit : [b]));
        want.push(...(who ? edit : [b]));
      }
      const m = merge(doc(...base), doc(...mine), doc(...theirs));
      expect(m.conflicts).toEqual([]);
      expect(m.text).toBe(doc(...want));
      expect(merge(doc(...base), doc(...theirs), doc(...mine)).text).toBe(
        m.text,
      );
    }
  });

  it('never loses a side in overlapping edits', () => {
    const r = rng(11);
    const mutate = (b: string[], tag: string): string[] => {
      const out: string[] = [];
      b.forEach((x, i) => {
        const roll = r();
        if (roll < 0.2) out.push(`${x} ${tag}`);
        else if (roll < 0.3) return;
        else if (roll < 0.4) out.push(x, `${tag} ${i}`);
        else out.push(x);
      });
      return out;
    };
    for (let round = 0; round < 200; round++) {
      const base = Array.from({ length: 10 }, (_, i) => `p${i}`);
      const mine = mutate(base, 'mine');
      const theirs = mutate(base, 'theirs');
      const m = merge(doc(...base), doc(...mine), doc(...theirs));
      for (const c of m.conflicts)
        expect(m.text.slice(c.start, c.end)).toBe(c.mine);
      const kept = (s: string) =>
        parse(s).children.map((n) => s.slice(n.start, n.end));
      const a = kept(settle(m, 'mine'));
      const b = kept(settle(m, 'theirs'));
      for (const x of mine) if (!base.includes(x)) expect(a).toContain(x);
      for (const x of theirs) if (!base.includes(x)) expect(b).toContain(x);
    }
  });
});
