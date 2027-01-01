import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as d from '../src/index.js';

const fixture = (f: string): string => readFileSync(new URL(`../spec/fixtures/slides/${f}`, import.meta.url), 'utf8');
const src = fixture('review.slides.md');
const want = JSON.parse(fixture('expect.json'));
const P = 'launch/review.slides.md';
const deck = (s: string) => d.readDeck(s)!;
const make = (body: string, head = 'deck: {}') => `---\n${head}\n---\n\n${body}`;
const titles = (s: string) => deck(s).slides.map((x) => x.title);

describe('reading', () => {
  it('matches the fixture', () => {
    const m = deck(src);
    expect([m.width, m.height]).toEqual(want.size);
    expect(m.problems).toEqual([]);
    expect(
      m.slides.map((s) => ({
        id: s.id,
        layout: s.layout,
        number: s.number,
        ...(s.background ? { background: s.background } : {}),
        areas: s.areas.map((a) => ({
          ...(a.id ? { id: a.id } : {}),
          ...(a.slot ? { slot: a.slot } : {}),
          rect: [a.rect.x, a.rect.y, a.rect.w, a.rect.h],
        })),
      })),
    ).toEqual(want.slides);
    expect(d.refsOf(src).map((r) => r.ref)).toEqual(want.refs);
    expect(d.validate(src, { path: P })).toEqual([]);
  });

  it('leaves decks without settings alone', () => {
    expect(d.readDeck('# A\n\n## B')).toBeUndefined();
    expect(d.readDeck(make('# A', 'deck: true'))).toBeUndefined();
    expect(d.validate(make('# A', 'deck: true'), { path: P })[0]?.message).toMatch(/mapping/u);
  });

  it('keeps every slot inside both stages', () => {
    for (const size of ['16:9', '4:3'] as const)
      for (const l of d.LAYOUTS) {
        const x = d.layoutOf(l, size);
        for (const r of [x.heading, ...Object.values(x.slots)])
          if (r) {
            expect(r.x + r.w).toBeLessThanOrEqual(d.STAGES[size].width);
            expect(r.y + r.h).toBeLessThanOrEqual(720);
          }
      }
  });

  it('reports misplaced blocks and falls back', () => {
    const m = deck(make('## A\n\ntext\n\n::Slide{layout=full}\n\n:::Area{slot=right}\nr\n:::\n\n:::Area{x=1}\nq\n:::', 'deck: { size: wide }'));
    expect(m.size).toBe('16:9');
    expect(m.problems).toHaveLength(4);
    expect(m.slides[0]!.areas[0]!.nodes).toHaveLength(2);
  });

  it('accepts Slide before the cover heading', () => {
    const s = deck(make('::Slide{#top layout=section}\n\n# Hi\n\nthere')).slides[0]!;
    expect([s.id, s.title, s.layout]).toEqual(['top', 'Hi', 'section']);
  });

  it('finds a slide by its id', () => {
    const at = d.anchor(d.parse(src), 'spend')!;
    expect(src.slice(at.start, at.end)).toMatch(/^## Spend so far/u);
    const f = d.readFile(P, src)!;
    const a = d.adapterFor(f);
    expect(a.describe(f).sections.map((s) => s.id)).toContain('spend');
    expect(a.read(f, 'spend')).toMatch(/^## Spend/u);
    expect(a.plain(f)).not.toContain('Kept for questions');
    expect(a.plain(f)).toContain('Over budget');
    expect(a.blocks(f).map((b) => [b.block.name, b.at])).toContainEqual(['Callout', 'model']);
    expect(d.slideAt(deck(src), 'chart')?.id).toBe('spend');
  });

  it('follows moved files', () => {
    const s = make('## A\n\n::Slide{background="img/a.png"}\n\n## B\n\n::Slide{background="#ffffff"}', 'deck: { theme: brand/design.md, logo: logo.png }');
    const out = d.followMoves(s, 'x.slides.md', { 'img/a.png': 'pics/a.png', 'brand/design.md': 'design.md', 'logo.png': 'l/logo.png' });
    expect(d.refsOf(out).map((r) => r.ref)).toEqual(['design.md', 'l/logo.png', 'pics/a.png']);
    expect(out).toContain('#ffffff');
    const spaced = d.relink(s, (r) => (r.key === 'deck.logo' ? 'my logo.png' : undefined));
    expect(deck(spaced).logo).toBe('my logo.png');
  });

  it('merges as Markdown', () => {
    const a = d.setSlide(src, 'spend', { hidden: true });
    const b = src.replace('Spring results', 'Fall results');
    const m = d.merge(src, a, b, { path: P });
    expect(m.conflicts).toEqual([]);
    expect(m.text).toContain('Fall results');
  });
});

describe('themes', () => {
  it('reads design.md', () => {
    const t = d.themeOf('design.md', fixture('design.md'));
    expect(t).toMatchObject(want.theme);
    expect(t.headingFont).toContain('Georgia');
    expect(t.font).toContain('Inter');
  });
  it('falls back to light', () => {
    expect(d.themeOf('x.md')).toEqual(d.THEMES.light);
    expect(d.designTheme('---\ncolors: { surface: "url(x)", primary: nope }\n---\n')).toEqual(d.THEMES.light);
    expect(d.designTheme('---\ncolors: { background: "rgb(0, 0, 0)", primary: "oklch(0.6 0.2 25)" }\n---\n').background).toBe('#000000');
    expect(d.designTokens('---\ncolors: { a: "{colors.b}", b: "{colors.a}" }\n---\n').problems.length).toBeGreaterThan(0);
  });
});

describe('editing', () => {
  const two = make('# T\n\n## A\n\none\n\n:::notes\nn\n:::\n\n## B\n\ntwo\n');

  it('sets slide fields in place', () => {
    let s = d.setSlide(two, 'a', { layout: 'split', hidden: true });
    expect(s).toContain('## A\n\n::Slide{layout=split hidden}\n\none');
    s = d.setSlide(s, 'a', { layout: 'full', hidden: false });
    expect(s).toContain('::Slide{layout="full"}');
    expect(d.setSlide(s, 'a', { layout: null })).toBe(two);
    expect(d.setSlide(two, 'a', { title: 'Z' })).toBe(two.replace('## A', '## Z'));
    expect(d.slideNotes(deck(d.setSlide(two, 'a', { notes: 'm' })).slides[1]!)).toBe('m');
    expect(d.setSlide(two, 'a', { notes: '' })).not.toContain('notes');
  });

  it('adds, moves, copies, and removes', () => {
    const s = d.addSlide(two, { title: 'C', index: 2, body: 'three' });
    expect(titles(s)).toEqual(['T', 'A', 'C', 'B']);
    expect(titles(d.moveSlide(s, 'b', 1))).toEqual(['T', 'B', 'A', 'C']);
    expect(titles(d.moveSlide(s, 'b', 0))[1]).toBe('B');
    expect(() => d.moveSlide(s, 0, 2)).toThrow(/cover/u);
    expect(titles(d.removeSlide(s, 'c'))).toEqual(['T', 'A', 'B']);
    const dup = d.duplicateSlide(src, 'spend');
    expect(d.parse(dup).problems).toEqual([]);
    expect(deck(dup).slides[2]!.id).toBe('spend-2');
    expect(titles(d.duplicateSlide(two, 0))).toEqual(['T', 'T', 'A', 'B']);
    expect(titles(d.addSlide(make(''), { title: 'X' }))).toEqual(['X']);
    expect(d.removeSlide(make('## X\n'), 0)).toBe('---\ndeck: {}\n---\n');
  });

  it('edits areas', () => {
    let s = d.setLayout(two, 'a', 'split');
    s = d.setSlot(s, 'a', 'right', ':::Callout\nhi\n:::');
    s = d.setSlot(s, 'a', 'main', 'uno');
    const m = deck(s);
    expect(d.areaBody(m, m.slides[1]!, 0)).toBe('uno');
    expect(d.areaBody(m, m.slides[1]!, 1)).toContain('Callout');
    expect(s.indexOf('Area')).toBeLessThan(s.indexOf(':::notes'));
    const back = d.setLayout(s, 'a', 'content');
    expect(back).not.toContain('Area');
    expect(back).toContain('Callout');
    expect(() => d.setSlot(s, 'a', 'main', '## no')).toThrow(/##/u);
    expect(d.setSlot(two, 'b', 'main', '')).toMatch(/## B\n$/u);
  });

  it('changes settings and keeps unknown keys', () => {
    const s = d.setDeck(make('# A', 'deck: { theme: light, extra: 1 }'), { theme: 'dark', numbers: true });
    expect(d.parse(s).meta['deck']).toEqual({ theme: 'dark', extra: 1, numbers: true });
    expect(deck(d.setDeck('# A\n', { size: '4:3' })).width).toBe(960);
  });

  it('applies patches', () => {
    const out = d.patchFile(P, src, {
      remove: ['backup'],
      set: [
        { id: 'spend', title: 'Spend', hidden: true, background: '#eeeeee' },
        { id: 'warning', x: 100, body: 'Fine.' },
        { id: 'next', title: 'Next', layout: 'section', index: 1 },
      ],
    });
    const m = deck(out);
    expect(m.slides.map((s) => s.id)).toEqual(['launch-review', 'next', 'spend', 'model']);
    expect(m.slides[2]).toMatchObject({ title: 'Spend', hidden: true, background: '#eeeeee' });
    expect(m.slides[3]!.areas[1]!.rect.x).toBe(100);
    expect(deck(d.patchFile(P, src, { set: [{ id: 'chart', x: 0, y: 0, w: 10, h: 10 }] })).slides[1]!.areas[1]!.slot).toBeUndefined();
    expect(d.patchFile(P, src, { remove: ['warning'] })).not.toContain('warning');
    expect(() => d.patchFile(P, src, { set: [{ id: 'nope', hidden: true }] })).toThrow(/no slide/u);
    expect(() => d.patchFile(P, src, { set: [{ id: 'spend', color: 1 }] })).toThrow(/no field/u);
    expect(() => d.patchFile(P, src, { set: [{ id: 'chart', x: 1 }] })).toThrow(/all of/u);
  });

  it('refuses newer versions and creates decks', () => {
    expect(() => d.patchFile(P, make('# A', 'deck: { version: 2 }'), {})).toThrow(/read-only/u);
    const s = d.createFile('deck', 'a.slides.md', 'Plan: Q3');
    expect(deck(s).title).toBe('Plan: Q3');
    expect(d.validate(s, { path: 'a.slides.md' })).toEqual([]);
  });
});
