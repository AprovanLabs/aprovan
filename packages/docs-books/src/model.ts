// Reads a book from its page and the files around it.
import {
  bindingOf,
  isFileRecord,
  isMarkdown,
  kindOf,
  formatRef,
  parse,
  resolveRef,
  sourcesOf,
  type FileKind,
  type Json,
  type Props,
  type Query,
} from '@aprovan/docs';

/** A file as a query returns it. */
export interface Rec {
  path: string;
  ref: string;
  name: string;
  folder: string;
  kind: FileKind;
  id?: string;
  title: string;
  summary: string;
  tags: string[];
  words?: number;
  meta: Props;
  content?: Json;
}

export interface Chapter {
  rec: Rec;
  title: string;
  part?: string;
  words: number;
  /** Markdown after the frontmatter, once read. */
  body?: string;
}

export interface Settings {
  author?: string;
  subtitle?: string;
  cover?: string;
  language?: string;
  identifier?: string;
  publisher?: string;
  date?: string;
  rights?: string;
  series?: string;
  style?: 'prose' | 'verse';
  chapters?: string;
}

export interface Book {
  path: string;
  title: string;
  summary: string;
  settings: Settings;
  /** The cover's reference from the book page. */
  cover?: string;
  chapters: Chapter[];
  /** Other documents in the folder. */
  notes: Rec[];
  words: number;
  /** The `data` entry that selects the chapters. */
  source: string;
  query: Query;
  /** True while the book is read from Longform's frontmatter. */
  longform: boolean;
  problems: string[];
}

export const isMap = (v: unknown): v is Props =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const str = (v: unknown): string =>
  typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
const dirOf = (p: string): string =>
  p.slice(0, Math.max(0, p.lastIndexOf('/')));
const join = (a: string, b: string): string => (a && b ? `${a}/${b}` : a || b);
const list = (v: Json | undefined): string[] =>
  (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])
    .map(str)
    .filter(Boolean);

export const records = (v: Json | undefined): Rec[] =>
  Array.isArray(v) ? (v.filter(isFileRecord) as unknown as Rec[]) : [];

/** The reference from one file to another, as queries write it. */
export const refTo = (from: string, to: string): string =>
  formatRef(from, to, { plain: true });

export function locate(from: string, ref: string): string | undefined {
  const t = resolveRef(from, ref);
  return t.type === 'local' && t.path ? t.path : undefined;
}

export const bodyOf = (text: string): string => {
  const doc = parse(text);
  return text.slice(doc.head?.end ?? 0).replace(/^(?:[ \t]*\r?\n)+/u, '');
};

/** `3. The Crossing` and `03 - The Crossing` read as `The Crossing`. */
export const bareName = (name: string): string =>
  name.replace(/^\d+(?:\.\d+)*\s*(?:[.)_]|[-–—:])\s*(?=\S)/u, '').trim() ||
  name;

const SETTINGS = [
  'author',
  'subtitle',
  'cover',
  'language',
  'identifier',
  'publisher',
  'date',
  'rights',
  'series',
  'chapters',
] as const;

export function settingsOf(meta: Props): Settings {
  const raw = isMap(meta['book']) ? meta['book'] : {};
  const out: Settings = {};
  for (const k of SETTINGS) {
    const v = Array.isArray(raw[k]) ? list(raw[k]).join(', ') : str(raw[k]);
    if (v) out[k] = v;
  }
  if (raw['style'] === 'verse') out.style = 'verse';
  return out;
}

export const isBook = (meta: Props): boolean =>
  (meta['book'] !== undefined &&
    meta['book'] !== null &&
    meta['book'] !== false) ||
  isMap(meta['longform']);

export function titleOf(path: string, meta: Props): string {
  const lf = isMap(meta['longform']) ? meta['longform'] : {};
  const own = str(meta['title']) || str(lf['title']);
  if (own) return own;
  const name = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/iu, '');
  const dir = dirOf(path);
  return /^(readme|index)$/iu.test(name) && dir
    ? dir.slice(dir.lastIndexOf('/') + 1)
    : name;
}

/** Longform lists scenes by name, with nested lists for indented scenes. */
function scenes(v: Json | undefined, out: string[] = []): string[] {
  if (Array.isArray(v)) for (const x of v) scenes(x, out);
  else if (str(v)) out.push(str(v));
  return out;
}

const FOLDERS = ['chapters', 'sections', 'scenes', 'manuscript'];

/** Where chapters probably are when nothing says. */
function guess(all: Rec[]): string {
  for (const f of FOLDERS) {
    const hit = all.find((r) => r.folder.split('/')[0]!.toLowerCase() === f);
    if (hit) return hit.folder.split('/')[0]!;
  }
  return '';
}

const inFolder = (r: Rec, folder: string): boolean =>
  !folder || r.folder === folder || r.folder.startsWith(`${folder}/`);

const globIn = (folder: string): string =>
  folder ? `${folder}/**/*.md` : '**/*.md';

/** The image of a page that holds nothing else. */
function onlyImage(body: string): string | undefined {
  const m =
    /^\[?!\[([^\]]*)\]\(<?([^)>\s]+)>?(?:\s+"[^"]*")?\)(?:\]\([^)]*\))?$/u.exec(
      body.trim(),
    );
  return m?.[2];
}

const isTitlePage = (r: Rec): boolean =>
  /^title\s*page$/iu.test(bareName(r.name));

/** Whether a record is the page of a book. */
const other = (r: Rec): boolean =>
  isBook(r.meta) || r.meta['shelf'] !== undefined;

export interface Input {
  path: string;
  content: string;
  meta: Props;
  values: Props;
  problems?: { name: string; message: string }[];
}

/**
 * Assembles a book. `values.folder` lists the documents around the page.
 * `bodies` holds chapter text by reference as it arrives.
 */
export function readBook(
  input: Input,
  bodies: Record<string, string> = {},
): Book {
  const { path, meta, values } = input;
  const doc = parse(input.content);
  const declared = sourcesOf(doc);
  const all = records(values['folder']).filter((r) => isMarkdown(r.kind));
  const native =
    meta['book'] !== undefined &&
    meta['book'] !== null &&
    meta['book'] !== false;
  const lf = !native && isMap(meta['longform']) ? meta['longform'] : undefined;
  const settings = settingsOf(meta);
  const source = bindingOf(settings.chapters) ?? 'chapters';
  const problems = (input.problems ?? [])
    .filter((p) => p.name === source || p.name === 'folder')
    .map((p) => p.message);

  let chosen: Rec[];
  let query: Query;
  let base: string;
  const given = declared[source];
  if (given && typeof given === 'object' && !lf) {
    query = given;
    chosen = records(values[source]).filter((r) => isMarkdown(r.kind));
    const first = list(given.files as Json)[0] ?? '';
    base = first
      .replace(/^\.\//u, '')
      .split('/')
      .filter(
        (_s, i, a) =>
          i < a.length - 1 && !a.slice(0, i + 1).some((x) => /[*{]/u.test(x)),
      )
      .join('/');
  } else if (lf) {
    const sf = str(lf['sceneFolder']).replace(/^\/+|\/+$/gu, '');
    base = sf === '.' ? '' : sf;
    const at = (name: string): string =>
      join(join(dirOf(path), base), `${name}.md`);
    const ignored = new Set(list(lf['ignoredFiles']).map(at));
    const order = scenes(lf['scenes']).map(at);
    const rank = new Map(order.map((p, i) => [p, i]));
    chosen = all
      .filter((r) => inFolder(r, base) && !ignored.has(r.path))
      .sort((a, b) => (rank.get(a.path) ?? 1e9) - (rank.get(b.path) ?? 1e9));
    const known = new Set(all.map((r) => r.path));
    for (const p of order)
      if (!known.has(p))
        problems.push(
          `Longform lists ${p.slice(dirOf(path).length + 1)}, which isn't here`,
        );
    query = { files: globIn(base) };
    const skip = all.filter((r) => ignored.has(r.path)).map((r) => r.ref);
    if (skip.length) query.exclude = skip;
  } else {
    base = guess(all);
    chosen = all.filter((r) => inFolder(r, base) && !other(r));
    query = { files: globIn(base) };
    const skip = all
      .filter((r) => inFolder(r, base) && other(r))
      .map((r) => r.ref);
    if (skip.length) query.exclude = skip;
  }

  const text = (r: Rec): string | undefined =>
    bodies[r.ref] ?? (typeof r.content === 'string' ? r.content : undefined);

  let cover = settings.cover ? locate(path, settings.cover) : undefined;
  const lead = chosen.find(isTitlePage);
  let dropped: Rec | undefined;
  if (lead) {
    const body = text(lead);
    const img = body === undefined ? undefined : onlyImage(body);
    if (img || (body === undefined && !lead.words)) {
      cover ||= img && locate(lead.path, img);
      chosen = chosen.filter((r) => r !== lead);
      dropped = lead;
      if (!given || lf)
        query.exclude = [...list(query.exclude as Json), lead.ref];
    }
  }
  cover ||= records(values['images']).find((r) =>
    /^cover$/iu.test(r.name),
  )?.path;

  const chapters = chosen.map((rec): Chapter => {
    const body = text(rec);
    const sub =
      inFolder(rec, base) && rec.folder !== base && rec.folder !== '.'
        ? rec.folder.slice(base ? base.length + 1 : 0)
        : '';
    const part =
      str(rec.meta['part']) ||
      (sub ? sub.split('/').map(bareName).join(' · ') : '');
    return {
      rec,
      title: rec.title === rec.name ? bareName(rec.name) : rec.title,
      ...(part ? { part } : {}),
      words: rec.words ?? 0,
      ...(body !== undefined ? { body } : {}),
    };
  });
  const used = new Set(chapters.map((c) => c.rec.path));
  if (dropped) used.add(dropped.path);
  return {
    path,
    title: titleOf(path, meta),
    summary: str(meta['summary']) || str(meta['description']),
    settings,
    ...(cover && kindOf(cover) === 'image'
      ? { cover: refTo(path, cover) }
      : {}),
    chapters,
    notes: all.filter((r) => !used.has(r.path)),
    words: chapters.reduce((n, c) => n + c.words, 0),
    source,
    query,
    longform: Boolean(lf),
    problems,
  };
}

// ---- Changes ----

const clean = (q: Query): Props => {
  const out: Props = {};
  for (const [k, v] of Object.entries(q))
    if (v !== undefined && !(Array.isArray(v) && !v.length && k !== 'files'))
      out[k] = v as Json;
  return out;
};

/** Frontmatter changes that keep a book in the native format. */
export function change(
  book: Book,
  meta: Props,
  o: {
    settings?: Settings;
    order?: string[];
    query?: Query;
    summary?: string;
  } = {},
): Props {
  const before = isMap(meta['book']) ? meta['book'] : {};
  const next: Props = { ...before };
  const s = { ...book.settings, ...o.settings };
  if (!s.cover && book.cover && !(o.settings && 'cover' in o.settings))
    s.cover = book.cover;
  for (const k of [...SETTINGS, 'style'] as const) {
    const v = str(s[k]);
    if (v) next[k] = v;
    else delete next[k];
  }
  const q: Query = { ...(o.query ?? book.query) };
  const order =
    o.order ??
    (q.order || book.longform
      ? book.chapters.map((c) => c.rec.ref)
      : undefined);
  if (order) q.order = order;
  const out: Props = { book: next, data: { [book.source]: clean(q) } };
  if (!str(meta['title'])) out['title'] = book.title;
  if (o.summary !== undefined) out['summary'] = o.summary.trim() || null;
  return out;
}

/** Moves one chapter to another place. */
export function moved(book: Book, from: number, to: number): string[] {
  const refs = book.chapters.map((c) => c.rec.ref);
  const [r] = refs.splice(from, 1);
  refs.splice(Math.max(0, Math.min(to, refs.length)), 0, r!);
  return refs;
}

const fixed = (q: Query): boolean =>
  Array.isArray(q.files) && q.files.every((f) => !/[*{]|\/$/u.test(f));

export function without(
  book: Book,
  ref: string,
): { query: Query; order?: string[] } {
  const q = { ...book.query };
  const rest = book.chapters.map((c) => c.rec.ref).filter((r) => r !== ref);
  if (fixed(q)) return { query: { ...q, files: rest, order: undefined } };
  return {
    query: { ...q, exclude: [...list(q.exclude as Json), ref] },
    order: rest,
  };
}

export function including(
  book: Book,
  rec: Rec,
): { query: Query; order: string[] } {
  const q = { ...book.query };
  const order = [...book.chapters.map((c) => c.rec.ref), rec.ref];
  if (fixed(q)) return { query: { ...q, files: order }, order };
  const skip = list(q.exclude as Json);
  const same = (x: string): boolean => locate(book.path, x) === rec.path;
  if (skip.some(same)) q.exclude = skip.filter((x) => !same(x));
  else q.files = [...list(q.files as Json), rec.ref];
  return { query: q, order };
}

/** The folder new chapters go in, relative to the book page. */
export function chapterFolder(book: Book): string {
  const first = list(book.query.files as Json)[0] ?? '';
  const parts = first.replace(/^\.\//u, '').split('/').slice(0, -1);
  const i = parts.findIndex((p) => /[*{]/u.test(p));
  return (i < 0 ? parts : parts.slice(0, i)).join('/');
}

/** A file name for a new chapter. */
export function newChapter(book: Book, title: string): string {
  const name =
    title
      .replace(/[^\p{L}\p{N} _'’(),&!+-]+/gu, ' ')
      .replace(/\s+/gu, ' ')
      .replace(/^[^\p{L}\p{N}_(]+/u, '')
      .trim()
      .slice(0, 80) || 'Untitled';
  const taken = new Set(
    [
      ...book.chapters.map((c) => c.rec.ref),
      ...book.notes.map((n) => n.ref),
    ].map((r) => r.toLowerCase()),
  );
  const dir = chapterFolder(book);
  let ref = join(dir, `${name}.md`);
  for (let i = 2; taken.has(ref.toLowerCase()); i++)
    ref = join(dir, `${name} ${i}.md`);
  return ref;
}
