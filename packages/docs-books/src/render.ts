// Turns a chapter's Markdown into XHTML for reading and for export.
import {
  isBlock,
  parse,
  slug,
  textOf,
  walk,
  type MarkdownNode,
  type Node,
} from '@aprovan/docs';

export interface RenderOptions {
  verse?: boolean;
  /** The address for an image, or undefined to leave it out. */
  image: (url: string) => string | undefined;
  /** The address for a link, or undefined to keep only its text. */
  link: (url: string) => string | undefined;
  /** The heading the page already shows, dropped when the text opens with it. */
  title?: string;
}

export const xml = (s: string): string =>
  s
    // Characters XML can't carry.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/gu, '')
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;');

const WIKI = 'wiki:';

/** Rewrites Obsidian's own syntax as ordinary Markdown. */
export function fromObsidian(src: string): string {
  if (!/\[\[|%%|\^/u.test(src)) return src;
  const doc = parse(src);
  const code: [number, number][] = [];
  walk(doc.children, (n) => {
    if (n.type === 'code' || n.type === 'inlineCode')
      code.push([n.start, n.end]);
  });
  const fix = (s: string): string =>
    s
      .replace(/%%[\s\S]*?%%/gu, '')
      .replace(/[ \t]+\^[A-Za-z0-9-]+[ \t]*$/gmu, '')
      .replace(
        /(!?)\[\[([^\]|\n]+)(?:\|([^\]\n]*))?\]\]/gu,
        (_m, bang: string, to: string, label?: string) => {
          const [file = '', hash = ''] = to.split('#');
          const name = file.trim();
          const url = `${WIKI}${encodeURIComponent(name)}${hash ? `#${slug(hash)}` : ''}`;
          const text = (label ?? (name || hash)).replace(/[[\]]/gu, '');
          if (bang && /\.(png|jpe?g|gif|webp)$/iu.test(name))
            return `![${/^\d/u.test(text) ? '' : text}](${url})`;
          return `[${text}](${url})`;
        },
      );
  let out = '';
  let at = 0;
  for (const [a, b] of code.sort((x, y) => x[0] - y[0])) {
    if (a < at) continue;
    out += fix(src.slice(at, a)) + src.slice(a, b);
    at = b;
  }
  return out + fix(src.slice(at));
}

/** The file name a rewritten wikilink points to. */
export const wikiTarget = (url: string): string | undefined =>
  url.startsWith(WIKI)
    ? decodeURIComponent(url.slice(WIKI.length).split('#')[0]!)
    : undefined;

/** Images a chapter shows. */
export function imagesIn(src: string): string[] {
  const out: string[] = [];
  const defs = new Map<string, string>();
  const doc = parse(fromObsidian(src));
  walk(doc.children, (n) => {
    if (n.type === 'definition' && n.url) defs.set(n.identifier ?? '', n.url);
  });
  walk(doc.children, (n) => {
    const u =
      n.type === 'image'
        ? n.url
        : n.type === 'imageReference'
          ? defs.get(n.identifier ?? '')
          : undefined;
    if (u) out.push(u);
  });
  return out;
}

export function render(src: string, o: RenderOptions): string {
  const doc = parse(fromObsidian(src));
  const defs = new Map<string, string>();
  const notes = new Map<string, MarkdownNode>();
  walk(doc.children, (n) => {
    if (n.type === 'definition' && n.url) defs.set(n.identifier ?? '', n.url);
    if (n.type === 'footnoteDefinition') notes.set(n.identifier ?? '', n);
  });
  const cited: string[] = [];
  const ids = new Set<string>();
  const anchor = (t: string): string => {
    const base = slug(t);
    let id = base;
    for (let i = 2; ids.has(id); i++) id = `${base}-${i}`;
    ids.add(id);
    return id;
  };
  const all = (ns: Node[] | undefined): string => (ns ?? []).map(one).join('');
  const tag = (t: string, n: Node, attrs = ''): string =>
    `<${t}${attrs}>${all(n.children)}</${t}>`;

  const link = (n: MarkdownNode, url: string | undefined): string => {
    const to = url ? o.link(url) : undefined;
    return to ? tag('a', n, ` href="${xml(to)}"`) : all(n.children);
  };
  const image = (n: MarkdownNode, url: string | undefined): string => {
    const to = url ? o.image(url) : undefined;
    return to
      ? `<img src="${xml(to)}" alt="${xml(n.alt ?? '')}"/>`
      : n.alt
        ? `<em>${xml(n.alt)}</em>`
        : '';
  };

  function one(n: Node): string {
    if (isBlock(n)) {
      if (n.name === 'notes' || n.form === 'inline') return '';
      if (n.name === 'Callout') {
        const t = String(n.props['title'] ?? n.label ?? '');
        return `<blockquote>${t ? `<p><strong>${xml(t)}</strong></p>` : ''}${all(n.children)}</blockquote>\n`;
      }
      if (n.name === 'Embed' && typeof n.props['of'] === 'string') {
        const to = o.image(n.props['of']);
        if (to)
          return `<p class="figure"><img src="${xml(to)}" alt="${xml(n.label ?? '')}"/></p>\n`;
      }
      return all(n.children);
    }
    switch (n.type) {
      case 'paragraph': {
        const body = all(n.children).trim();
        if (!body) return '';
        const only =
          n.children?.length === 1 && /^image/u.test(n.children[0]!.type);
        return `<p${only ? ' class="figure"' : ''}>${body}</p>\n`;
      }
      case 'heading': {
        const d = Math.min(6, (n.depth ?? 1) + 1);
        return tag(`h${d}`, n, ` id="${xml(anchor(textOf(n)))}"`) + '\n';
      }
      case 'thematicBreak':
        return '<hr class="break"/>\n';
      case 'blockquote':
        return tag('blockquote', n) + '\n';
      case 'list':
        return (
          tag(
            n.ordered ? 'ol' : 'ul',
            n,
            n.ordered && n.first !== undefined && n.first !== 1
              ? ` start="${n.first}"`
              : '',
          ) + '\n'
        );
      case 'listItem': {
        const kids = n.children ?? [];
        const inner = kids
          .map((k) =>
            !n.spread && k.type === 'paragraph' ? all(k.children) : one(k),
          )
          .join('');
        return `<li>${inner}</li>\n`;
      }
      case 'code':
        return `<pre><code>${xml(n.value ?? '')}</code></pre>\n`;
      case 'html':
        return /^<\x21--[\s\S]*-->$/u.test((n.value ?? '').trim())
          ? ''
          : xml(n.value ?? '');
      case 'table': {
        const rows = (n.children ?? []).map(
          (r, i) =>
            `<tr>${(r.children ?? [])
              .map((c, j) =>
                tag(
                  i ? 'td' : 'th',
                  c,
                  n.align?.[j] ? ` style="text-align:${n.align[j]}"` : '',
                ),
              )
              .join('')}</tr>`,
        );
        return `<table><thead>${rows[0] ?? ''}</thead><tbody>${rows.slice(1).join('')}</tbody></table>\n`;
      }
      case 'text': {
        const t = xml(n.value ?? '');
        return o.verse ? t.replace(/\r?\n/gu, '<br/>\n') : t;
      }
      case 'emphasis':
        return tag('em', n);
      case 'strong':
        return tag('strong', n);
      case 'delete':
        return tag('del', n);
      case 'inlineCode':
        return `<code>${xml(n.value ?? '')}</code>`;
      case 'break':
        return '<br/>';
      case 'link':
        return link(n, n.url);
      case 'linkReference':
        return link(n, defs.get(n.identifier ?? ''));
      case 'image':
        return image(n, n.url);
      case 'imageReference':
        return image(n, defs.get(n.identifier ?? ''));
      case 'footnoteReference': {
        const id = n.identifier ?? '';
        if (!notes.has(id)) return '';
        let i = cited.indexOf(id);
        const first = i < 0;
        if (first) i = cited.push(id) - 1;
        return `<a epub:type="noteref" href="#fn${i + 1}"${first ? ` id="fr${i + 1}"` : ''}><sup>${i + 1}</sup></a>`;
      }
      default:
        return '';
    }
  }

  let top = doc.children;
  const head = top[0];
  if (
    o.title &&
    head?.type === 'heading' &&
    textOf(head).trim().toLowerCase() === o.title.trim().toLowerCase()
  )
    top = top.slice(1);
  let out = all(top);
  if (cited.length) {
    out += '<section class="notes" epub:type="footnotes">\n';
    for (let i = 0; i < cited.length; i++)
      out += `<aside id="fn${i + 1}" epub:type="footnote"><p><a href="#fr${i + 1}">${i + 1}.</a></p>${all(notes.get(cited[i]!)!.children)}</aside>\n`;
    out += '</section>\n';
  }
  return out;
}
