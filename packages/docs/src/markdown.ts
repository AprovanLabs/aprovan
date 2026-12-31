import { directiveFromMarkdown } from 'mdast-util-directive';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { frontmatterFromMarkdown } from 'mdast-util-frontmatter';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { directive } from 'micromark-extension-directive';
import { frontmatter } from 'micromark-extension-frontmatter';
import { gfm } from 'micromark-extension-gfm';

/** Offsets into the source, in UTF-16 code units. `end` is exclusive. */
export interface Span {
  start: number;
  end: number;
}

/** The parser's own tree, before it becomes document nodes. */
export interface Raw {
  type: string;
  children?: Raw[];
  value?: string;
  depth?: number;
  url?: string;
  alt?: string | null;
  title?: string | null;
  lang?: string | null;
  meta?: string | null;
  ordered?: boolean | null;
  start?: number | null;
  spread?: boolean | null;
  checked?: boolean | null;
  align?: (string | null)[] | null;
  name?: string;
  identifier?: string;
  label?: string | null;
  referenceType?: string;
  attributes?: Record<string, string | null> | null;
  data?: { directiveLabel?: boolean };
  position?: { start: { offset?: number }; end: { offset?: number } };
}

const options = {
  extensions: [gfm(), frontmatter(['yaml']), directive()],
  mdastExtensions: [
    gfmFromMarkdown(),
    frontmatterFromMarkdown(['yaml']),
    directiveFromMarkdown(),
  ],
};
export const readMarkdown = (text: string): Raw[] =>
  (fromMarkdown(text, options) as unknown as Raw).children ?? [];

export const startOf = (n: Raw): number => n.position?.start.offset ?? 0;
export const endOf = (n: Raw): number => n.position?.end.offset ?? 0;

export const lineStart = (text: string, at: number): number => {
  let i = at;
  while (i > 0 && text[i - 1] !== '\n' && text[i - 1] !== '\r') i--;
  return i;
};

export const lineEnd = (text: string, at: number): number => {
  let i = at;
  while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++;
  return i;
};

/** The offset after the line ending at `at`. */
export const nextLine = (text: string, at: number): number =>
  text.startsWith('\r\n', at)
    ? at + 2
    : text[at] === '\n' || text[at] === '\r'
      ? at + 1
      : at;

export const eolOf = (text: string): string =>
  text.includes('\r\n') ? '\r\n' : '\n';

export const withEol = (text: string, eol: string): string =>
  eol === '\n' ? text : text.replace(/\r?\n/gu, eol);

/** Removes what an enclosing quote or list puts before each line. */
export function stripPrefix(lines: string, prefix: string): string {
  if (!prefix) return lines;
  const quotes = prefix.split('>').length - 1;
  const rest = prefix.slice(prefix.lastIndexOf('>') + 1);
  const indent = rest.length - (quotes && rest.startsWith(' ') ? 1 : 0);
  return lines.replace(
    /([^\r\n]*)(\r\n|\r|\n|$)/gu,
    (all, line: string, eol: string) => {
      if (!all) return all;
      let i = 0;
      for (let q = 0; q < quotes; q++) {
        const m = /^[^>]*> ?/u.exec(line.slice(i));
        if (!m) break;
        i += m[0].length;
      }
      for (let k = 0; k < indent && (line[i] === ' ' || line[i] === '\t'); k++)
        i++;
      return line.slice(i) + eol;
    },
  );
}

// ---- Directive syntax ----

export interface Attribute {
  key: string;
  /** The whole attribute. */
  start: number;
  end: number;
  /** Its value, without quotes. */
  from: number;
  to: number;
  quote: '' | '"' | "'";
  /** Written as `#id` or `.class`. */
  short: boolean;
}

export interface Opener {
  colons: number;
  /** The label's text, without brackets. */
  label?: Span;
  /** The attributes, with braces. */
  braces?: Span;
  attributes: Attribute[];
  end: number;
}

const space = (c: string | undefined): boolean =>
  c === ' ' || c === '\t' || c === '\n' || c === '\r';

/** Finds where each part of an already parsed directive sits. */
export function openerAt(text: string, start: number, limit: number): Opener {
  let i = start;
  while (text[i] === ':') i++;
  const colons = i - start;
  while (i < limit && text[i] !== '[' && text[i] !== '{' && !space(text[i]))
    i++;
  const out: Opener = { colons, attributes: [], end: i };
  if (text[i] === '[' && i < limit) {
    const from = ++i;
    for (let depth = 0; i < limit; i++) {
      const c = text[i];
      if (c === '\\') i++;
      else if (c === '[') depth++;
      else if (c === ']' && depth-- === 0) break;
    }
    out.label = { start: from, end: i };
    out.end = ++i;
  }
  if (text[i] !== '{' || i >= limit) return out;
  const open = i++;
  const skip = (): void => {
    while (i < limit && space(text[i])) i++;
  };
  for (skip(); i < limit && text[i] !== '}'; skip()) {
    const at = i;
    if (text[i] === '#' || text[i] === '.') {
      const key = text[i++] === '#' ? 'id' : 'class';
      const from = i;
      while (i < limit && !space(text[i]) && !'#.}'.includes(text[i]!)) i++;
      out.attributes.push({
        key,
        start: at,
        end: i,
        from,
        to: i,
        quote: '',
        short: true,
      });
      continue;
    }
    while (i < limit && !space(text[i]) && text[i] !== '=' && text[i] !== '}')
      i++;
    const key = text.slice(at, i);
    const named = i;
    skip();
    if (text[i] !== '=') {
      i = named;
      out.attributes.push({
        key,
        start: at,
        end: i,
        from: i,
        to: i,
        quote: '',
        short: false,
      });
      continue;
    }
    i++;
    skip();
    const q = text[i];
    if (q === '"' || q === "'") {
      const from = ++i;
      while (i < limit && text[i] !== q) i++;
      const to = i++;
      out.attributes.push({
        key,
        start: at,
        end: i,
        from,
        to,
        quote: q,
        short: false,
      });
    } else {
      const from = i;
      while (i < limit && !space(text[i]) && text[i] !== '}') i++;
      out.attributes.push({
        key,
        start: at,
        end: i,
        from,
        to: i,
        quote: '',
        short: false,
      });
    }
  }
  out.end = i + 1;
  out.braces = { start: open, end: out.end };
  return out;
}

/** A value as it is written between double quotes. */
export const quoteValue = (v: string): string =>
  v.replace(/[&"\r\n\0]/gu, (c) =>
    c === '&' ? '&amp;' : c === '"' ? '&quot;' : `&#${c.charCodeAt(0)};`,
  );

export const writeLabel = (v: string): string =>
  v.replace(/\s*[\r\n]+\s*/gu, ' ').replace(/[\\`*_[\]<>&~]/gu, '\\$&');

/** Where the address of a link, image, or definition sits in its source. */
export function addressAt(n: Raw, text: string): Span | undefined {
  const start = startOf(n);
  const end = endOf(n);
  let i: number;
  if (n.type === 'definition') {
    i = start + 1;
    while (i < end && text[i] !== ']') i += text[i] === '\\' ? 2 : 1;
    i += 2;
  } else {
    if (text[start] !== '[' && text[start] !== '!') return undefined;
    if (n.type === 'image') {
      i = start + 2;
      for (let depth = 0; i < end; i++) {
        const c = text[i];
        if (c === '\\') i++;
        else if (c === '[') depth++;
        else if (c === ']' && depth-- === 0) break;
      }
    } else {
      const last = n.children?.at(-1);
      i = last ? endOf(last) : start + 1;
      while (i < end && text[i] !== ']') i += text[i] === '\\' ? 2 : 1;
    }
    if (text[i + 1] !== '(') return undefined;
    i += 2;
  }
  while (
    i < end &&
    (space(text[i]) ||
      (text[i] === '>' &&
        n.type === 'definition' &&
        /[\r\n]\s*$/u.test(text.slice(start, i))))
  )
    i++;
  if (text[i] === '<') {
    let j = i + 1;
    while (j < end && text[j] !== '>') j += text[j] === '\\' ? 2 : 1;
    return j < end ? { start: i + 1, end: j } : undefined;
  }
  let j = i;
  for (let depth = 0; j < end; j++) {
    const c = text[j]!;
    if (c === '\\') j++;
    else if (space(c)) break;
    else if (c === '(') depth++;
    else if (c === ')' && depth-- === 0) break;
  }
  return j > i ? { start: i, end: Math.min(j, end) } : undefined;
}
