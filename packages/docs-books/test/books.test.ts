import { parse } from '@aprovan/docs';
import { snapshot } from '@aprovan/docs/data';
import {
  createPath,
  fromTemplate,
  prepareView,
  readManifest,
  viewFor,
  writeMeta,
} from '@aprovan/docs/extensions';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain module
import manifest from '../manifest.mjs';
import {
  bareName,
  bodyOf,
  change,
  checkBook,
  fromObsidian,
  including,
  moved,
  newChapter,
  picturesOf,
  readBook,
  render,
  toEpub,
  toMarkdown,
  without,
} from '../src/index.js';

const m = readManifest(manifest);
const png = { type: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]) };

function open(files: Record<string, string>, path: string) {
  const meta = parse(files[path]!).meta;
  const view = viewFor(m, path, meta)!;
  const p = prepareView(m, view, path, snapshot(files), true);
  const bodies = Object.fromEntries(
    Object.entries(p.grant.files).map(([r, f]) => [r, bodyOf(files[f]!)]),
  );
  return { ...p, book: readBook(p.input, bodies) };
}

const longform: Record<string, string> = {
  'w/Salt/Index.md':
    '---\nlongform:\n  format: scenes\n  title: The Salt Road\n  sceneFolder: Sections\n  scenes:\n    - Title Page\n    - Zephyr\n    - "Ann\'s Crossing"\n    - Middle\n  ignoredFiles: [Skip]\n---\n',
  'w/Salt/Sections/Title Page.md': '![Cover](../Assets/cover.png)',
  'w/Salt/Sections/Zephyr.md':
    'One two.\n\n---\n\nThree four. ^abc-1\n\n---\n\nFive.',
  "w/Salt/Sections/Ann's Crossing.md":
    '![](../Assets/map.png)\n\nSee [[Middle|ahead]].',
  'w/Salt/Sections/Middle.md': 'Fish & <chips> %%secret%%',
  'w/Salt/Sections/Skip.md': 'no',
  'w/Salt/Overview.md': 'notes',
  'w/Salt/Assets/cover.png': '',
  'w/Salt/Assets/map.png': '',
};
const at = 'w/Salt/Index.md';

describe('books', () => {
  it('reads Longform projects in place', () => {
    const { book, grant } = open(longform, at);
    expect(book.title).toBe('The Salt Road');
    expect(book.chapters.map((c) => c.title)).toEqual([
      'Zephyr',
      "Ann's Crossing",
      'Middle',
    ]);
    expect(book.cover).toBe('Assets/cover.png');
    expect(Object.keys(grant.images).sort()).toEqual(picturesOf(book).sort());
    expect(book.notes.map((n) => n.name).sort()).toEqual(['Overview', 'Skip']);
  });

  it('converts and keeps the order', () => {
    const { book, input } = open(longform, at);
    const next = writeMeta(
      m,
      input.content,
      change(book, input.meta, { order: moved(book, 2, 0) }),
    );
    expect(parse(next).meta['longform']).toEqual(input.meta['longform']);
    const again = open({ ...longform, [at]: next }, at);
    expect(again.book.longform).toBe(false);
    expect(again.book.cover).toBe('Assets/cover.png');
    expect(again.book.chapters.map((c) => c.title)).toEqual([
      'Middle',
      'Zephyr',
      "Ann's Crossing",
    ]);

    const less = writeMeta(
      m,
      next,
      change(
        again.book,
        again.input.meta,
        without(again.book, 'Sections/Zephyr.md'),
      ),
    );
    const third = open({ ...longform, [at]: less }, at);
    expect(third.book.chapters).toHaveLength(2);
    const overview = third.book.notes.find((n) => n.name === 'Overview')!;
    const more = writeMeta(
      m,
      less,
      change(third.book, third.input.meta, including(third.book, overview)),
    );
    expect(
      open({ ...longform, [at]: more }, at).book.chapters.at(-1)!.title,
    ).toBe('Overview');
    expect(
      createPath(m, again.grant, newChapter(again.book, 'What now?')),
    ).toBe('w/Salt/Sections/What now.md');
  });

  it('writes an EPUB with every word', () => {
    const { book } = open(longform, at);
    expect(checkBook(book)).toEqual(['No author is set.']);
    const o = {
      pictures: { 'Assets/cover.png': png, 'Assets/map.png': png },
      modified: new Date(0),
    };
    const bytes = toEpub(book, o);
    expect(toEpub(book, o)).toEqual(bytes);
    expect(strFromU8(bytes.slice(30, 58))).toBe('mimetypeapplication/epub+zip');
    const z = unzipSync(bytes);
    const t = (f: string) => strFromU8(z[`OEBPS/${f}`]!);
    expect(t('ch1.xhtml')).toMatch(/One two[\s\S]*Three four\.[\s\S]*Five/);
    expect(t('ch1.xhtml')).not.toContain('abc-1');
    expect(t('ch2.xhtml')).toContain('href="ch3.xhtml"');
    expect(t('ch2.xhtml')).toContain('images/img2.png');
    expect(t('ch3.xhtml')).toContain('Fish &amp; &lt;chips&gt;');
    expect(t('ch3.xhtml')).not.toContain('secret');
    expect(t('content.opf')).toContain('cover-image');
    expect(toMarkdown(book)).toContain('![](Assets/map.png)');
  });

  it('starts from templates', () => {
    const t = fromTemplate(m.templates[0]!, 'new', 'Fresh');
    const files = Object.fromEntries(t.files.map((f) => [f.path, f.text]));
    expect(open(files, t.open).book.chapters.map((c) => c.title)).toEqual([
      'Chapter 1',
    ]);
    const shelf = fromTemplate(m.templates[2]!, 'w', 'Shelf');
    const s = open(
      { ...longform, [shelf.open]: shelf.files[0]!.text },
      shelf.open,
    );
    expect(s.input.view).toBe('shelf');
    expect(s.grant.images['Salt/Assets/cover.png']).toBeTruthy();
  });

  it('groups subfolders into parts', () => {
    const { book } = open(
      {
        'b/README.md': '---\nbook: { style: verse }\n---\n',
        'b/chapters/1. Dawn/01 - Rise.md': 'a\nb',
        'b/chapters/2. Dusk/Fall.md': 'c',
      },
      'b/README.md',
    );
    expect(book.title).toBe('b');
    expect(book.chapters.map((c) => [c.part, c.title])).toEqual([
      ['Dawn', 'Rise'],
      ['Dusk', 'Fall'],
    ]);
    expect(strFromU8(unzipSync(toEpub(book))['OEBPS/ch1.xhtml']!)).toContain(
      'a<br/>',
    );
  });
});

describe('rendering', () => {
  const r = (s: string) =>
    render(s, { image: () => undefined, link: () => undefined, title: 'T' });
  it('cleans names and syntax', () => {
    expect(bareName('3. The Crossing')).toBe('The Crossing');
    expect(bareName('1984')).toBe('1984');
    expect(fromObsidian('`[[x]]`')).toBe('`[[x]]`');
  });
  it('drops the repeated title, notes, and unsafe links', () => {
    expect(
      r(
        '# T\n\nHi[^a] [x](javascript:alert(1))\n\n:::notes\nhidden\n:::\n\n[^a]: Note',
      ),
    ).toMatch(/^<p>Hi<a[\s\S]*x<\/p>[\s\S]*Note/);
    expect(r('a\n\n:::notes\nhidden\n:::')).toBe('<p>a</p>\n');
  });
});
