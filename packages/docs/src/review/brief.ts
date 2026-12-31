// Gathers answers, edits, and comments into one message for an agent.
import { showValue, type Answer } from '../answer.js';
import { answers, boundBy, docAnswers } from '../answers.js';
import { isShown } from '../blocks.js';
import { isMarkdown, isMedia, nameOf } from '../files.js';
import { equal, isProps, type Props } from '../json.js';
import { describe, sections } from '../outline.js';
import { isBlock, parse, type Doc, type Node } from '../parse.js';
import { defaults } from '../values.js';
import { locate, type Thread } from './anchor.js';
import { readSide, thingName } from './board.js';
import { diff, kindFor } from './diff.js';
import type { Diff, Hunk, Piece } from './types.js';
import { clip, list, oneLine } from './words.js';

export interface BriefFile {
  path: string;
  title?: string;
  before: string | null;
  after: string | null;
}

export interface BriefInput {
  /** What the recipient should do: `revise`, `implement`, or any request. */
  intent?: string;
  note?: string;
  files: BriefFile[];
  threads?: Thread[];
  /** The most characters `briefText` returns. 12000 unless given. */
  limit?: number;
}

export interface BriefSummary {
  /** Answers given or changed. */
  answers: number;
  /** Questions still unanswered. */
  open: number;
  edits: number;
  comments: number;
  /** Such as "2 answers and 1 edit". */
  text: string;
}

const LIMIT = 12_000;
const MAX_DOC = 400_000;

interface Read {
  file: BriefFile;
  title: string;
  doc?: Doc;
  diff: Diff;
  all: Answer[];
  given: { a: Answer; was: Answer }[];
  open: Answer[];
  edits: Hunk[];
}

/** Questions whose every control sits in a `When` that is hidden. */
function hidden(doc: Doc): Set<string> {
  const values = defaults(doc.state);
  const shown = new Set<string>();
  const seen = new Set<string>();
  const visit = (nodes: Node[], on: boolean): void => {
    for (const n of nodes) {
      let here = on;
      if (isBlock(n) && !n.broken) {
        const name = boundBy(n);
        if (name !== undefined) {
          seen.add(name);
          if (on) shown.add(name);
        }
        if (n.name === 'When') here = on && isShown(n, values);
      }
      if (n.children) visit(n.children, here);
    }
  };
  visit(doc.children, true);
  return new Set([...seen].filter((n) => !shown.has(n)));
}

function ask(text: string | null, path: string, doc?: Doc): Answer[] {
  if (text === null) return [];
  if (doc) return docAnswers(doc);
  if (kindFor({ path }) !== 'whiteboard') return [];
  try {
    return answers(text, { path });
  } catch {
    return [];
  }
}

function read(file: BriefFile): Read {
  const { path, before, after } = file;
  const md = isMarkdown(kindFor({ path }));
  const load = (t: string | null) =>
    md && t !== null && t.length <= MAX_DOC ? parse(t) : undefined;
  const doc = load(after);
  const d = diff(before, after, { path });
  const all = ask(after, path, doc);
  const changed = new Set(
    d.hunks.filter((h) => h.scope === 'answer').map((h) => h.at),
  );
  const old = new Map(
    (changed.size ? ask(before, path, load(before)) : []).map((a) => [
      a.name,
      a,
    ]),
  );
  const off = doc && all.length ? hidden(doc) : new Set<string>();
  const given: Read['given'] = [];
  for (const a of all) {
    const was = old.get(a.name);
    if (was && changed.has(a.name)) given.push({ a, was });
  }
  return {
    file,
    title: oneLine(
      file.title || (doc && describe(doc).title) || nameOf(path) || path,
    ),
    ...(doc ? { doc } : {}),
    diff: d,
    all,
    given,
    open: all.filter((a) => a.value === null && !off.has(a.name)),
    edits: d.hunks.filter((h) => h.scope !== 'answer'),
  };
}

const live = (b: BriefInput): Thread[] =>
  (b.threads ?? []).filter((t) => !t.resolved && t.comments.length);

const count = (n: number, one: string, many = `${one}s`): string[] =>
  n ? [`${n} ${n === 1 ? one : many}`] : [];

function tally(files: Read[], threads: Thread[]): BriefSummary {
  const s = {
    answers: files.reduce((n, f) => n + f.given.length, 0),
    open: files.reduce((n, f) => n + f.open.length, 0),
    edits: files.reduce((n, f) => n + f.edits.length, 0),
    comments: threads.reduce((n, t) => n + t.comments.length, 0),
  };
  const parts = [
    ...count(s.answers, 'answer'),
    ...count(s.edits, 'edit'),
    ...count(s.comments, 'comment'),
  ];
  return { ...s, text: list(parts, 3) || 'No feedback yet' };
}

/** Counts what a brief holds. Resolved threads are left out. */
export function summarize(b: BriefInput): BriefSummary {
  return tally(b.files.map(read), live(b));
}

// ---- Writing ----

const INTENTS: Record<string, [string, string]> = {
  revise: [
    'Please revise',
    'Revise this work using the feedback below. Keep these answers and edits, and point out anything that conflicts with them.',
  ],
  implement: [
    'Please implement',
    'Carry out this work following the decisions and feedback below.',
  ],
};

const trim = (s: string, max: number): string =>
  s.length <= max
    ? s
    : max < 1
      ? ''
      : `${s.slice(0, Math.max(0, max - 1)).trimEnd()}…`;

const fence = (s: string, lang = ''): string => {
  const longest = Math.max(
    2,
    ...[...s.matchAll(/`{3,}/gu)].map((m) => m[0].length),
  );
  const f = '`'.repeat(longest + 1);
  return `${f}${lang}\n${s}\n${f}`;
};
const quote = (s: string): string =>
  s
    .trim()
    .split(/\r\n|\r|\n/u)
    .map((l) => (l ? `> ${l}` : '>'))
    .join('\n');
const indent = (s: string): string => s.replace(/\n(?=.)/gu, '\n  ');

function answerLine(a: Answer, was: Answer | undefined, max: number): string {
  const label = oneLine(a.label);
  const value = trim(showValue(a), max);
  const notes: string[] = [];
  if (was && was.value !== null)
    notes.push(`was ${trim(oneLine(showValue(was)), 120)}`);
  if (a.recommended !== undefined)
    notes.push(
      equal(a.recommended, a.value)
        ? 'as recommended'
        : `recommended: ${trim(oneLine(showValue(a, a.recommended)), 120)}`,
    );
  const tail = notes.length ? ` (${notes.join('; ')})` : '';
  return value.includes('\n')
    ? `- **${label}**${tail}\n${indent(`\n${quote(value)}`).slice(1)}`
    : `- **${label}**${/[?:]$/u.test(label) ? '' : ':'} ${value}${tail}`;
}

function openLine(a: Answer): string {
  const notes: string[] = [];
  if (a.options?.length)
    notes.push(
      `options: ${trim(a.options.map((o) => oneLine(o.label)).join(', '), 200)}`,
    );
  if (a.recommended !== undefined)
    notes.push(
      `recommended: ${trim(oneLine(showValue(a, a.recommended)), 120)}`,
    );
  return `- ${oneLine(a.label)}${notes.length ? ` (${notes.join('; ')})` : ''}`;
}

/** Inline markup of an edit, with long unchanged runs shortened. */
function marked(w: Piece[]): string {
  return w
    .map((p, i) => {
      if (p.kind === 'add') return `{+${p.text}+}`;
      if (p.kind === 'del') return `[-${p.text}-]`;
      if (p.text.length <= 160) return p.text;
      const head = i > 0 ? p.text.slice(0, 70) : '';
      const tail = i < w.length - 1 ? p.text.slice(-70) : '';
      return `${head} … ${tail}`.trim();
    })
    .join('');
}

function element(text: string): string {
  try {
    const v: unknown = JSON.parse(text);
    const one = (e: Props) => {
      const name = e['label'] ?? e['text'] ?? e['name'] ?? e['of'];
      const pos =
        e['x'] !== undefined ? ` at ${String(e['x'])},${String(e['y'])}` : '';
      return `${String(e['type'])} \`${String(e['id'])}\`${name ? ` “${clip(String(name), 80)}”` : ''}${pos}`;
    };
    return Array.isArray(v)
      ? v.filter(isProps).map(one).join('; ')
      : isProps(v)
        ? one(v)
        : text;
  } catch {
    return text;
  }
}

function editText(h: Hunk, max: number): string {
  const head = `- ${h.label}${h.section && !h.label.includes(h.section) ? ` (in ${oneLine(h.section)})` : ''}`;
  if (max <= 0) return head;
  let body: string;
  if (h.scope === 'file') {
    if (h.kind === 'del') return `${head}. Leave it deleted.`;
    body = fence(trim(h.after, max));
  } else if (h.words) body = quote(trim(marked(h.words), max));
  else if (h.scope === 'element')
    body =
      h.kind === 'edit'
        ? `${trim(element(h.before), max / 2)} → ${trim(element(h.after), max / 2)}`
        : trim(element(h.after || h.before), max);
  else if (h.kind === 'move' && h.before === h.after) return head;
  else if (h.kind === 'add') body = fence(trim(h.after, max));
  else if (h.kind === 'del') body = fence(trim(h.before, max));
  else
    body = `Before:\n${fence(trim(h.before, max / 2))}\nAfter:\n${fence(trim(h.after, max / 2))}`;
  return `${head}\n${indent(`\n${body}`).slice(1)}`;
}

function whereIs(t: Thread, f: Read | undefined): string {
  const a = t.anchor;
  if (!a) return '';
  const src = f?.file.after ?? f?.file.before;
  if (f && src != null && a.at !== undefined) {
    const loc = locate(src, a, { path: f.file.path });
    const at = loc?.at ?? a.at;
    if (f.doc) {
      const s = sections(f.doc)
        .filter(
          (x) =>
            x.id === at ||
            (loc?.span && x.start <= loc.span.start && loc.span.start < x.end),
        )
        .at(-1);
      const q =
        a.quote && a.quote !== s?.title ? `“${clip(a.quote, 200)}”` : '';
      const gone = loc ? '' : ' (since changed)';
      if (s?.title)
        return q
          ? `On ${q} in ${oneLine(s.title)}${gone}`
          : `On ${oneLine(s.title)}${gone}`;
      return q ? `On ${q}${gone}` : `On ${at}${gone}`;
    }
    if (kindFor({ path: f.file.path }) === 'whiteboard') {
      const thing = readSide(src)?.things.get(at);
      const name =
        (thing && thingName(thing)) ||
        (a.quote ? `“${clip(a.quote, 200)}”` : '');
      return `On ${name ? `${name} ` : ''}(\`${at}\`)`;
    }
  }
  if (a.quote) return `On “${clip(a.quote, 200)}”`;
  return a.at ? `On ${a.at}` : '';
}

function threadText(t: Thread, f: Read | undefined, max: number): string {
  let where = whereIs(t, f);
  if (!f && t.file) where = where ? `${where} (${t.file})` : `On ${t.file}`;
  const said = t.comments.map(
    (c) => `**${oneLine(c.by.name || c.by.id)}:** ${trim(c.text.trim(), max)}`,
  );
  if (where && said.length === 1) return `- ${indent(`${where}. ${said[0]}`)}`;
  const [first, ...rest] = where ? [where, ...said] : said;
  return [
    `- ${indent(first!)}`,
    ...rest.map((r) => `  - ${indent(r).replace(/\n/gu, '\n  ')}`),
  ].join('\n');
}

interface Part {
  title: string;
  /** Lower numbers are kept first when space runs out. */
  rank: number;
  items: ((max: number) => string)[];
}

/** Readable Markdown for an agent, no longer than `limit`. */
export function briefText(b: BriefInput): string {
  const limit = Number.isFinite(b.limit)
    ? Math.max(0, Math.floor(b.limit!))
    : LIMIT;
  const files = b.files.map(read);
  const threads = live(b);
  const sum = tally(files, threads);

  const intent = b.intent?.trim() ?? '';
  const known = Object.hasOwn(INTENTS, intent) ? INTENTS[intent] : undefined;
  const about = files.length === 1 ? `: ${files[0]!.title}` : '';
  const single =
    files.length === 1 && files[0]!.title !== files[0]!.file.path
      ? `File: \`${files[0]!.file.path}\`. `
      : '';
  const head = [
    `# ${known?.[0] ?? 'Feedback'}${about}`,
    known ? known[1] : trim(intent, Math.min(2000, limit / 4)),
    `${single}${sum.text}.`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const parts: Part[] = [];
  const part = (title: string, rank: number, items: Part['items']) => {
    if (items.length) parts.push({ title, rank, items });
  };
  const note = b.note?.trim();
  if (note)
    part('## Note', 0, [
      (max) => trim(note, Math.max(max, Math.min(4000, limit / 3))),
    ]);

  const byPath = new Map<string, Read>();
  for (const f of files) {
    const id = f.doc && describe(f.doc).id;
    if (id) byPath.set(id, f);
  }
  for (const f of files) byPath.set(f.file.path, f);
  const home = (t: Thread): Read | undefined =>
    t.file === undefined ? undefined : byPath.get(t.file);
  const loose = threads.filter((t) => !home(t));
  part(
    '## Comments',
    2,
    loose.map((t) => (max) => threadText(t, undefined, max)),
  );

  const many = files.length > 1;
  const h = many ? '###' : '##';
  for (const f of files) {
    const mine = threads.filter((t) => home(t) === f);
    if (!f.given.length && !f.edits.length && !mine.length && !f.open.length)
      continue;
    if (many)
      parts.push({
        title:
          f.title === f.file.path
            ? `## \`${f.file.path}\``
            : `## ${f.title} (\`${f.file.path}\`)`,
        rank: -1,
        items: [],
      });
    const kept =
      intent === 'implement'
        ? f.all.filter(
            (a) => a.value !== null && !f.given.some((g) => g.a === a),
          )
        : [];
    part(
      `${h} Answers`,
      1,
      f.given.map(
        ({ a, was }) =>
          (max) =>
            answerLine(a, was, max),
      ),
    );
    part(
      `${h} Earlier answers`,
      3,
      kept.map((a) => (max) => answerLine(a, undefined, max)),
    );
    part(
      `${h} Comments`,
      2,
      mine.map((t) => (max) => threadText(t, f, max)),
    );
    const media = isMedia(kindFor({ path: f.file.path }));
    part(
      `${h} Edits`,
      4,
      f.edits.map((e) => (max) => editText(e, media ? 0 : max)),
    );
    part(
      `${h} Still open`,
      5,
      f.open.map((a) => () => openLine(a)),
    );
  }

  const render = (chosen: string[][], dropped: number[]): string => {
    const out = [head];
    parts.forEach((p, i) => {
      const items = chosen[i]!;
      const more = dropped[i]!;
      if (p.rank < 0) {
        // Show a file's heading only above something from it.
        let any = false;
        for (let k = i + 1; k < parts.length && parts[k]!.rank >= 0; k++)
          if (chosen[k]!.length) any = true;
        if (any) out.push(p.title);
        return;
      }
      if (!items.length) return;
      const body = more ? [...items, `- …and ${more} more`] : items;
      out.push(`${p.title}\n\n${body.join('\n')}`);
    });
    const lost = parts.reduce(
      (n, p, i) => n + (chosen[i]!.length ? 0 : p.items.length),
      0,
    );
    if (lost)
      out.push(
        `${lost} more ${lost === 1 ? 'item was' : 'items were'} left out for length.`,
      );
    return out.join('\n\n');
  };

  const none = parts.map(() => 0);
  for (const max of [1500, 600, 250]) {
    const full = render(
      parts.map((p) => p.items.map((f) => f(max))),
      none,
    );
    if (full.length <= limit) return full;
  }

  // Keep the most important items that fit.
  let left = limit - head.length - 60;
  const chosen: string[][] = parts.map(() => []);
  const dropped = [...none];
  const paid = new Set<number>();
  const owner: number[] = [];
  parts.forEach((p, i) => (owner[i] = p.rank < 0 ? i : (owner[i - 1] ?? -1)));
  const ranked = parts
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => p.rank >= 0)
    .sort((x, y) => x.p.rank - y.p.rank || x.i - y.i);
  for (const { p, i } of ranked) {
    const o = owner[i]!;
    let cost =
      p.title.length +
      24 +
      (o >= 0 && !paid.has(o) ? parts[o]!.title.length + 2 : 0);
    for (const f of p.items) {
      if (dropped[i]) {
        dropped[i]!++;
        continue;
      }
      let text = f(250);
      if (text.length + cost + 1 > left) text = f(p.rank === 4 ? 0 : 80);
      if (text.length + cost + 1 > left) {
        dropped[i]!++;
        continue;
      }
      left -= text.length + cost + 1;
      cost = 0;
      paid.add(o);
      chosen[i]!.push(text);
    }
  }
  return trim(render(chosen, dropped), limit);
}
