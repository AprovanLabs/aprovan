// Writes a book as EPUB 3 or as one Markdown file.
import { kindOf, mediaType, relink, resolveRef, slug } from '@aprovan/docs';
import { strToU8, zipSync, type Zippable } from 'fflate';
import { locate, refTo, type Book, type Chapter } from './model.js';
import { fromObsidian, imagesIn, render, xml } from './render.js';

export interface Picture {
  type: string;
  bytes: Uint8Array;
}

/** The path of the image an address in a chapter means. */
export function imagePath(from: string, url: string): string | undefined {
  const p = locate(from, url);
  return p && kindOf(p) === 'image' ? p : undefined;
}

/** References, from the book page, of every image the book shows. */
export function picturesOf(book: Book): string[] {
  const out = new Set<string>(book.cover ? [book.cover] : []);
  for (const c of book.chapters)
    for (const u of imagesIn(c.body ?? '')) {
      const p = imagePath(c.rec.path, u);
      if (p) out.add(refTo(book.path, p));
    }
  return [...out];
}

/** What a reader of the export might miss. */
export function checkBook(book: Book): string[] {
  const out = [...book.problems];
  if (!book.chapters.length) out.push('This book has no chapters.');
  if (!book.settings.author) out.push('No author is set.');
  if (!book.cover)
    out.push(
      book.settings.cover
        ? `The cover ${book.settings.cover} isn't an image.`
        : 'No cover is set.',
    );
  for (const c of book.chapters) {
    if (c.body === undefined) out.push(`${c.title} couldn't be read.`);
    else if (!c.body.trim()) out.push(`${c.title} is empty.`);
    for (const u of imagesIn(c.body ?? ''))
      if (!imagePath(c.rec.path, u))
        out.push(
          `${c.title} shows an image that can't be included: ${u.replace(/^wiki:/u, '')}`,
        );
  }
  return out;
}

/** A stable UUID drawn from text. */
function uuid(seed: string): string {
  let h = '';
  for (let k = 0; k < 4; k++) {
    let x = (0x811c9dc5 ^ (k * 0x9e3779b9)) >>> 0;
    for (let i = 0; i < seed.length; i++)
      x = Math.imul(x ^ seed.charCodeAt(i), 0x01000193) >>> 0;
    h += x.toString(16).padStart(8, '0');
  }
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const CSS = `body{font-family:Georgia,serif;line-height:1.5;margin:0 5%}
h1{font-size:1.6em;text-align:center;margin:2em 0 1.5em;font-weight:normal;page-break-after:avoid}
h2,h3,h4{page-break-after:avoid}
p{margin:0;text-indent:1.4em;text-align:justify}
h1+p,h2+p,h3+p,hr+p,.figure+p,blockquote p,li p,aside p{text-indent:0}
hr.break{border:0;margin:1.2em 0;text-align:center;height:1em}
hr.break:after{content:"* * *"}
img{max-width:100%}
p.figure{text-indent:0;text-align:center;margin:1em 0}
.verse p{text-indent:0;text-align:left;margin:0 0 1em}
.titlepage{text-align:center;margin-top:30%}
.titlepage p,.part p{text-indent:0;text-align:center}
.titlepage .sub{font-style:italic;margin-bottom:2em}
.part h1{margin-top:30%}
.cover{margin:0;padding:0;text-align:center}
.cover img{max-height:100%}
blockquote{margin:1em 1.5em;font-style:italic}
.notes{font-size:.85em;margin-top:2em;border-top:1px solid #999}
nav ol{list-style:none;padding-left:1em}
table{border-collapse:collapse}td,th{border:1px solid #999;padding:.2em .5em}
pre{white-space:pre-wrap}
`;

const page = (lang: string, title: string, body: string, cls = ''): string =>
  `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}">
<head><meta charset="utf-8"/><title>${xml(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body${cls ? ` class="${cls}"` : ''}>
${body}
</body>
</html>
`;

const langOf = (book: Book): string => {
  const l = book.settings.language ?? '';
  return /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u.test(l) ? l : 'en';
};

/** The chapter a link in another chapter leads to. */
export function chapterAt(
  book: Book,
  from: Chapter,
  url: string,
): Chapter | undefined {
  if (url.startsWith('wiki:')) {
    const name = decodeURIComponent(url.slice(5).split('#')[0]!)
      .replace(/\.md$/iu, '')
      .toLowerCase();
    return book.chapters.find(
      (c) =>
        c.rec.name.toLowerCase() === name ||
        c.rec.path.toLowerCase().endsWith(`/${name}.md`),
    );
  }
  const p = locate(from.rec.path, url);
  return p ? book.chapters.find((c) => c.rec.path === p) : undefined;
}

export interface EpubOptions {
  /** Images by their reference from the book page. */
  pictures?: Record<string, Picture>;
  /** A stable seed for the identifier. */
  seed?: string;
  modified?: Date;
}

export function toEpub(book: Book, o: EpubOptions = {}): Uint8Array {
  const lang = langOf(book);
  const s = book.settings;
  const pics = o.pictures ?? {};
  const files: Zippable = {
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  };
  const put = (name: string, text: string): void => {
    files[name] = strToU8(text);
  };
  put(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>
`,
  );
  put('OEBPS/style.css', CSS);

  const manifest = [
    '<item id="css" href="style.css" media-type="text/css"/>',
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
  ];
  const spine: string[] = [];
  const add = (id: string, title: string, body: string, cls = ''): string => {
    put(`OEBPS/${id}.xhtml`, page(lang, title, body, cls));
    manifest.push(
      `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`,
    );
    spine.push(`<itemref idref="${id}"/>`);
    return `${id}.xhtml`;
  };

  const stored = new Map<string, string>();
  const picture = (ref: string, cover = false): string | undefined => {
    const pic = pics[ref];
    if (!pic) return undefined;
    let href = stored.get(ref);
    if (!href) {
      const id = `img${stored.size + 1}`;
      const type = pic.type || mediaType(ref) || 'image/png';
      href = `images/${id}.${type.split('/')[1]!.replace('jpeg', 'jpg')}`;
      stored.set(ref, href);
      files[`OEBPS/${href}`] = [pic.bytes, { level: 0 }];
      manifest.push(
        `<item id="${id}" href="${href}" media-type="${type}"${cover ? ' properties="cover-image"' : ''}/>`,
      );
    }
    return href;
  };

  const cover = book.cover ? picture(book.cover, true) : undefined;
  if (cover)
    add(
      'cover',
      book.title,
      `<section epub:type="cover"><img src="${cover}" alt="${xml(book.title)}"/></section>`,
      'cover',
    );
  add(
    'title',
    book.title,
    `<section epub:type="titlepage"><h1>${xml(book.title)}</h1>${s.subtitle ? `<p class="sub">${xml(s.subtitle)}</p>` : ''}${s.author ? `<p>${xml(s.author)}</p>` : ''}${s.publisher ? `<p>${xml(s.publisher)}</p>` : ''}</section>`,
    'titlepage',
  );

  const names = new Map(
    book.chapters.map((c, i) => [c.rec.path, `ch${i + 1}`]),
  );
  interface Entry {
    title: string;
    href: string;
    kids: Entry[];
  }
  const toc: Entry[] = [];
  let part: Entry | undefined;
  let parts = 0;
  let start = '';
  for (const c of book.chapters) {
    if (c.part && c.part !== part?.title) {
      part = {
        title: c.part,
        href: add(
          `part${++parts}`,
          c.part,
          `<section epub:type="part"><h1>${xml(c.part)}</h1></section>`,
          'part',
        ),
        kids: [],
      };
      toc.push(part);
      start ||= part.href;
    } else if (!c.part) part = undefined;
    const body = render(c.body ?? '', {
      verse: s.style === 'verse',
      title: c.title,
      image: (u) => {
        const p = imagePath(c.rec.path, u);
        return p ? picture(refTo(book.path, p)) : undefined;
      },
      link: (u) => {
        const t = resolveRef(c.rec.path, u);
        if (u.startsWith('#'))
          return `#${slug(decodeURIComponent(u.slice(1)))}`;
        const to = chapterAt(book, c, u);
        if (to) return `${names.get(to.rec.path)}.xhtml`;
        return t.type === 'external' && /^(https?|mailto):/iu.test(u)
          ? u
          : undefined;
      },
    });
    const href = add(
      names.get(c.rec.path)!,
      c.title,
      `<section epub:type="chapter"><h1>${xml(c.title)}</h1>\n${body}</section>`,
      s.style === 'verse' ? 'verse' : '',
    );
    start ||= href;
    (part?.kids ?? toc).push({ title: c.title, href, kids: [] });
  }
  if (!toc.length)
    toc.push({ title: book.title, href: 'title.xhtml', kids: [] });

  const ol = (es: Entry[]): string =>
    `<ol>${es.map((e) => `<li><a href="${e.href}">${xml(e.title)}</a>${e.kids.length ? ol(e.kids) : ''}</li>`).join('')}</ol>`;
  put(
    'OEBPS/nav.xhtml',
    page(
      lang,
      'Contents',
      `<nav epub:type="toc" id="toc"><h1>Contents</h1>${ol(toc)}</nav>
<nav epub:type="landmarks" hidden="hidden"><ol>${cover ? '<li><a epub:type="cover" href="cover.xhtml">Cover</a></li>' : ''}${start ? `<li><a epub:type="bodymatter" href="${start}">Start</a></li>` : '<li><a epub:type="titlepage" href="title.xhtml">Title</a></li>'}</ol></nav>`,
    ),
  );

  const id = s.identifier
    ? /^(urn:|https?:)/u.test(s.identifier)
      ? s.identifier
      : /^[\d-]{10,17}X?$/u.test(s.identifier)
        ? `urn:isbn:${s.identifier}`
        : s.identifier
    : `urn:uuid:${uuid(o.seed ?? `${book.path}|${book.title}`)}`;
  let n = 0;
  const points = (es: Entry[]): string =>
    es
      .map(
        (e) =>
          `<navPoint id="n${++n}" playOrder="${n}"><navLabel><text>${xml(e.title)}</text></navLabel><content src="${e.href}"/>${points(e.kids)}</navPoint>`,
      )
      .join('');
  put(
    'OEBPS/toc.ncx',
    `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="${xml(id)}"/></head><docTitle><text>${xml(book.title)}</text></docTitle><navMap>${points(toc)}</navMap></ncx>
`,
  );
  const when = (o.modified ?? new Date())
    .toISOString()
    .replace(/\.\d+Z$/u, 'Z');
  const dc = (k: string, v?: string): string =>
    v ? `<dc:${k}>${xml(v)}</dc:${k}>\n` : '';
  put(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="${lang}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="uid">${xml(id)}</dc:identifier>
${dc('title', book.title)}${dc('language', lang)}${dc('creator', s.author)}${dc('description', book.summary)}${dc('publisher', s.publisher)}${dc('date', s.date && /^\d{4}(-\d{2}(-\d{2})?)?$/u.test(s.date) ? s.date : undefined)}${dc('rights', s.rights)}<meta property="dcterms:modified">${when}</meta>
${s.series ? `<meta property="belongs-to-collection" id="series">${xml(s.series)}</meta><meta refines="#series" property="collection-type">series</meta>\n` : ''}${cover ? '<meta name="cover" content="img1"/>\n' : ''}</metadata>
<manifest>
${manifest.join('\n')}
</manifest>
<spine toc="ncx">
${spine.join('\n')}
</spine>
</package>
`,
  );
  return zipSync(files, { level: 6, mtime: new Date(2000, 0, 1) });
}

/** The whole book as one Markdown file, with links from the book page. */
export function toMarkdown(book: Book): string {
  const out = [`# ${book.title}`];
  if (book.settings.author) out.push(`*${book.settings.author}*`);
  const deep = book.chapters.some((c) => c.part);
  let part: string | undefined;
  for (const c of book.chapters) {
    if (c.part && c.part !== part) out.push(`## ${c.part}`);
    part = c.part;
    let body = fromObsidian(c.body ?? '')
      .replace(/^:::+notes[^\n]*\n[\s\S]*?^:::+[ \t]*$/gmu, '')
      .trim();
    const lead = /^#{1,6}\s+(.*)\n?/u.exec(body);
    if (lead && lead[1]!.trim().toLowerCase() === c.title.toLowerCase())
      body = body.slice(lead[0].length).trim();
    body = relink(body, (r) => {
      const p = r.ref.startsWith('#') ? undefined : locate(c.rec.path, r.ref);
      return p ? refTo(book.path, p) : undefined;
    });
    if (book.settings.style === 'verse')
      body = body.replace(/([^\n ])\n(?=[^\n])/gu, '$1  \n');
    out.push(`${deep ? '###' : '##'} ${c.title}`);
    if (body) out.push(body);
  }
  return `${out.join('\n\n')}\n`;
}
