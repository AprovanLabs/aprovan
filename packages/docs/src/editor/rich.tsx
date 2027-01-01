import { Extension, type Editor, type JSONContent } from '@tiptap/core';
import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model';
import {
  NodeSelection,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type EditorState,
} from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import {
  Bold,
  Box,
  Code,
  Heading1,
  Heading2,
  Heading3,
  ImagePlus,
  Info,
  Italic,
  Link,
  List,
  FilePlus,
  PanelTop,
  ListOrdered,
  ListTodo,
  Minus,
  Pilcrow,
  SquareCode,
  Strikethrough,
  Table,
  TextQuote,
  Trash2,
  Unlink,
  type LucideIcon,
} from 'lucide-react';
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import { createPortal } from 'react-dom';
import { own } from '../json.js';
import { slug } from '../outline.js';
import type { Views } from '../view/context.js';
import { isOutside } from '../view/parts.js';
import { colorOf, type Mark, type Overlays } from '../view/render.js';
import { focusSoon } from './autofocus.js';
import { insertBlock } from './blocks.js';
import { check, placeholder, schemaExtensions } from './schema.js';
import { pasted, reload, safeLink, type Reading } from './source.js';
import type { Selection as Picked } from './types.js';

export interface RichHandle {
  reset: (doc: JSONContent) => void;
  focus: () => void;
  /** Adds a block after the caret. */
  insert?: (label: string, source: string) => void;
}

type Insert = (source: string) => void;
export interface Embedding {
  create?: (insert: Insert) => void;
  pick: (insert: Insert) => void;
  /** Saves images and videos. Without `files`, asks for them. */
  upload?: (insert: Insert, files?: File[]) => void;
}

interface Props {
  doc: JSONContent;
  editable: boolean;
  autoFocus?: boolean;
  onChange: (doc: JSONContent) => void;
  onSave: () => void;
  onBlur: () => void;
  /** Opens a link inside the tree. False when it leads elsewhere. */
  follow: (url: string) => boolean;
  reaches: (url: string) => boolean;
  files: { id: string; url: string; name: string; title: string }[];
  views: Views;
  how: Reading;
  overlays?: Overlays;
  marks?: Mark[];
  /** Where each top-level node starts in the source. */
  offsets: () => number[];
  around: (from: number, to: number) => Pick<Picked, 'source' | 'span'>;
  section?: string;
  embed?: Embedding;
  actions?: (selected: Picked) => ReactNode;
  ref?: Ref<RichHandle>;
  /** Names the text being edited. */
  label?: string;
  /** Edits part of a slide, where a `##` heading would start another. */
  part?: boolean;
}

// ---- Slash menu ----

interface Block {
  label: string;
  words: string;
  icon: LucideIcon;
  drawn?: ReactNode;
  run: (e: Editor) => void;
}
const chain = (e: Editor) => e.chain().focus();
const BLOCKS: Block[] = [
  {
    label: 'Text',
    words: 'paragraph plain',
    icon: Pilcrow,
    run: (e) => chain(e).setParagraph().run(),
  },
  {
    label: 'Heading 1',
    words: 'h1 title',
    icon: Heading1,
    run: (e) => chain(e).setHeading({ level: 1 }).run(),
  },
  {
    label: 'Heading 2',
    words: 'h2',
    icon: Heading2,
    run: (e) => chain(e).setHeading({ level: 2 }).run(),
  },
  {
    label: 'Heading 3',
    words: 'h3',
    icon: Heading3,
    run: (e) => chain(e).setHeading({ level: 3 }).run(),
  },
  {
    label: 'Bulleted list',
    words: 'ul bullet',
    icon: List,
    run: (e) => chain(e).toggleBulletList().run(),
  },
  {
    label: 'Numbered list',
    words: 'ol ordered',
    icon: ListOrdered,
    run: (e) => chain(e).toggleOrderedList().run(),
  },
  {
    label: 'Checklist',
    words: 'todo task check',
    icon: ListTodo,
    run: (e) => chain(e).toggleTaskList().run(),
  },
  {
    label: 'Quote',
    words: 'blockquote',
    icon: TextQuote,
    run: (e) => chain(e).toggleBlockquote().run(),
  },
  {
    label: 'Code block',
    words: 'pre snippet',
    icon: SquareCode,
    run: (e) => chain(e).toggleCodeBlock().run(),
  },
  {
    label: 'Table',
    words: 'grid',
    icon: Table,
    run: (e) =>
      chain(e).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    label: 'Divider',
    words: 'hr rule line',
    icon: Minus,
    run: (e) => chain(e).setHorizontalRule().run(),
  },
];

interface Slash {
  from: number;
  to: number;
  items: Block[];
}
const raw = (label: string, source: string): JSONContent => ({
  type: 'raw',
  attrs: { source, label },
});

function extra(embed: Props['embed'], views: Views, how: Reading): Block[] {
  const hosted: Block[] = Object.entries(views.blocks ?? {}).flatMap(
    ([name, { insert }]) =>
      insert
        ? [
            {
              label: insert.label,
              words: `${name} ${insert.keywords ?? ''}`,
              icon: Box,
              drawn: insert.icon,
              run: (e: Editor) => {
                for (const n of reload(insert.source, check, how))
                  insertBlock(e, n);
              },
            },
          ]
        : [],
  );
  const later =
    (ask: (insert: Insert) => void, label = 'Embed') =>
    (e: Editor): void =>
      ask((source) => !e.isDestroyed && insertBlock(e, raw(label, source)));
  return [
    ...(embed?.create
      ? [
          {
            label: 'New child page',
            words: 'embed create subpage widget slides whiteboard',
            icon: FilePlus,
            run: later(embed.create),
          },
        ]
      : []),
    ...(embed
      ? [
          {
            label: 'Embed page',
            words: 'existing child widget whiteboard insert inline',
            icon: PanelTop,
            run: later(embed.pick),
          },
        ]
      : []),
    ...(embed?.upload
      ? [
          {
            label: 'Image or video',
            words: 'upload picture photo media file',
            icon: ImagePlus,
            run: later((insert) => embed.upload!(insert), 'Image'),
          },
        ]
      : []),
    {
      label: 'Callout',
      words: 'note info aside',
      icon: Info,
      run: (e) =>
        insertBlock(e, {
          type: 'callout',
          attrs: { head: ':::Callout{tone="info"}' },
          content: [{ type: 'paragraph' }],
        }),
    },
    ...hosted,
  ];
}

const PART_BLOCKS = BLOCKS.filter(
  (b) => b.label !== 'Heading 1' && b.label !== 'Heading 2',
);

function slashAt(
  state: EditorState,
  more: Block[],
  base: Block[] = BLOCKS,
): Slash | null {
  const { selection } = state;
  const { $from } = selection;
  if (!selection.empty || $from.parent.type.name !== 'paragraph') return null;
  for (let d = $from.depth; d > 0; d--)
    if ($from.node(d).type.name === 'table') return null;
  const before = $from.parent.textBetween(
    0,
    $from.parentOffset,
    undefined,
    '￼',
  );
  const m = /(?:^|\s)\/([\p{L}\p{N}]{0,20})$/u.exec(before);
  if (!m) return null;
  const q = m[1].toLowerCase();
  const named = (b: Block): boolean => b.label.toLowerCase().includes(q);
  const items = [...base, ...($from.depth === 1 ? more : [])]
    .filter((b) => `${b.label} ${b.words}`.toLowerCase().includes(q))
    .sort((a, b) => Number(named(b)) - Number(named(a)));
  return items.length
    ? { from: $from.pos - m[1].length - 1, to: $from.pos, items }
    : null;
}

// ---- Sections ----

/** The id of a block held as source. */
const blockId = (n: PMNode): string | undefined =>
  n.type.name === 'raw' || n.type.name === 'callout'
    ? /^:{2,}[\w-]+(?:\[[^\]\n]*\])?\{[^}\n]*?(?:#|\bid=["']?)([\w:.-]+)/u.exec(
        String(n.attrs.source ?? n.attrs.head),
      )?.[1]
    : undefined;

function sections(doc: PMNode): { id: string; from: number; to: number }[] {
  const used = new Set<string>();
  const out: { id: string; from: number; to: number }[] = [];
  doc.forEach((n, pos) => {
    if (n.type.name !== 'heading') return;
    const base = slug(n.textContent);
    let id = base;
    for (let i = 2; used.has(id); i++) id = `${base}-${i}`;
    used.add(id);
    if (n.attrs.level > 1) {
      const last = out.at(-1);
      if (last) last.to = pos;
      out.push({ id, from: pos, to: doc.content.size });
    }
  });
  return out;
}

const liveKey = new PluginKey<DecorationSet>('live');

/** One stable element per section, which React fills through a portal. */
function slots(): (section: string) => HTMLElement {
  const made = new Map<string, HTMLElement>();
  return (section) => {
    let el = made.get(section);
    if (!el) {
      el = document.createElement('div');
      el.className = 'live-mark';
      el.contentEditable = 'false';
      // Keep the caret where it was.
      el.addEventListener('mousedown', (e) => e.preventDefault());
      made.set(section, el);
    }
    return el;
  };
}

interface Range {
  id: string;
  from: number;
  to: number;
}

/** Sections and blocks with ids. */
function places(doc: PMNode): Range[] {
  const out: Range[] = sections(doc);
  doc.forEach((n, pos) => {
    const id = blockId(n);
    if (id) out.push({ id, from: pos, to: pos + n.nodeSize });
  });
  return out;
}

const widget = (at: number, el: HTMLElement, key: string, side = -1) =>
  Decoration.widget(at, el, {
    side,
    ignoreSelection: true,
    stopEvent: () => true,
    key,
  });

function tint(
  out: Decoration[],
  doc: PMNode,
  from: number,
  to: number,
  color: string | undefined,
  extra?: string,
): void {
  const cls = [color && 'live-block', extra].filter(Boolean).join(' ');
  if (!cls) return;
  doc.nodesBetween(from, to, (n, pos) => {
    if (
      n.type.name === 'paragraph' &&
      !n.content.size &&
      pos + n.nodeSize === doc.content.size
    )
      return false;
    out.push(
      Decoration.node(pos, pos + n.nodeSize, {
        class: cls,
        ...(color ? { style: `--c:${color}` } : {}),
      }),
    );
    return false;
  });
}

function liveMarks(
  doc: PMNode,
  { overlays = {}, marks = [], offsets }: Props,
  slot: (key: string) => HTMLElement,
  box: (key: string) => HTMLElement,
): DecorationSet {
  const out: Decoration[] = [];
  if (!Object.keys(overlays).length && !marks.length)
    return DecorationSet.empty;
  for (const s of places(doc)) {
    const o = own(overlays, s.id);
    if (!o) continue;
    const color = colorOf(o.color);
    tint(out, doc, s.from, s.to, color);
    if (!o.mark) continue;
    const el = slot(s.id);
    if (color) el.style.setProperty('--c', color);
    else el.style.removeProperty('--c');
    out.push(widget(s.from, el, s.id));
  }
  if (marks.length) {
    const at = offsets();
    const nodes: { start: number; from: number; to: number }[] = [];
    doc.forEach((n, pos, i) => {
      if ((at[i] ?? -1) >= 0)
        nodes.push({ start: at[i]!, from: pos, to: pos + n.nodeSize });
    });
    const end = nodes.at(-1)?.to ?? 0;
    marks.forEach((m, i) => {
      const k = nodes.findIndex(
        (_, j) => (nodes[j + 1]?.start ?? Infinity) > m.start,
      );
      const first = k < 0 ? undefined : nodes[k];
      let to = first?.from ?? end;
      if (first && m.end > m.start) {
        const hit = nodes.slice(k).filter((n, j) => !j || n.start < m.end);
        to = hit.at(-1)!.to;
        tint(out, doc, first.from, to, colorOf(m.color), m.className);
        if (m.mark) out.push(widget(first.from, slot(`#${i}`), `m${i}`));
      }
      if (m.before) out.push(widget(first?.from ?? end, box(`<${i}`), `b${i}`));
      if (m.after) out.push(widget(to, box(`>${i}`), `a${i}`, -200 + i));
    });
  }
  return DecorationSet.create(doc, out);
}

const answerKey = new PluginKey<DecorationSet>('answers');

function answerSlots(): (section: string) => HTMLElement {
  const made = new Map<string, HTMLElement>();
  return (section) => {
    let el = made.get(section);
    if (!el) {
      el = document.createElement('div');
      el.className = 'doc-slot';
      el.contentEditable = 'false';
      // Keep the caret where it was, except in fields.
      el.addEventListener('mousedown', (e) => {
        if ((e.target as HTMLElement).closest('button, a')) e.preventDefault();
      });
      made.set(section, el);
    }
    return el;
  };
}

/** Places each answer after its section and everything nested in it. */
function answerMarks(
  doc: PMNode,
  ids: string[],
  slot: (section: string) => HTMLElement,
): DecorationSet {
  if (!ids.length) return DecorationSet.empty;
  const all = places(doc);
  const out: Decoration[] = [];
  all.forEach((s, i) => {
    if (!ids.includes(s.id)) return;
    if (doc.nodeAt(s.from)?.type.name !== 'heading') {
      out.push(widget(s.to, slot(s.id), `answer:${s.id}`));
      return;
    }
    const level = (at: number): number =>
      Number(doc.nodeAt(at)?.attrs.level ?? 1);
    let to = doc.content.size;
    doc.forEach((n, pos) => {
      if (
        to === doc.content.size &&
        pos > s.from &&
        n.type.name === 'heading' &&
        n.attrs.level <= level(s.from)
      )
        to = pos;
    });
    // Stay above a closing rule or the empty line that ends a page.
    const before = doc.resolve(to).nodeBefore;
    if (
      before &&
      to - before.nodeSize > s.from &&
      (before.type.name === 'horizontalRule' ||
        (before.type.name === 'paragraph' && !before.content.size))
    )
      to -= before.nodeSize;
    out.push(
      Decoration.widget(to, slot(s.id), {
        side: -100 + i,
        ignoreSelection: true,
        stopEvent: () => true,
        key: `answer:${s.id}`,
      }),
    );
  });
  return DecorationSet.create(doc, out);
}

function reveal(el: HTMLElement | null): void {
  const list = el?.parentElement;
  if (!el || !list) return;
  if (el.offsetTop < list.scrollTop) list.scrollTop = el.offsetTop - 6;
  else if (el.offsetTop + el.offsetHeight > list.scrollTop + list.clientHeight)
    list.scrollTop = el.offsetTop + el.offsetHeight - list.clientHeight + 6;
}

// ---- Toolbars ----

function Tool({
  label,
  icon: I,
  on,
  run,
}: {
  label: string;
  icon: LucideIcon;
  on?: boolean;
  run: () => void;
}): ReactNode {
  return (
    <button
      type="button"
      className={`docs-icon${on ? ' on' : ''}`}
      aria-label={label}
      title={label}
      aria-pressed={on}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    >
      <I size={15} />
    </button>
  );
}

function scaleOf(box: HTMLElement, r: DOMRect): number {
  const k = box.offsetWidth ? r.width / box.offsetWidth : 1;
  return Math.abs(k - 1) < 0.01 || k <= 0 ? 1 : k;
}

function place(
  editor: Editor,
  box: HTMLElement,
  from: number,
  to: number,
): { left: number; top: number; below: number; x: number; up: boolean } {
  const a = editor.view.coordsAtPos(from);
  const b = editor.view.coordsAtPos(to);
  const r = box.getBoundingClientRect();
  // Inside a scaled slide, screen pixels and layout pixels differ.
  const k = scaleOf(box, r);
  const width = r.width / k;
  const mid = (a.top === b.top ? (a.left + b.left) / 2 - r.left : a.left - r.left + 80) / k;
  return {
    left: Math.max(0, Math.min(mid - 110, width - 290)),
    top: (a.top - r.top) / k,
    below: (b.bottom - r.top) / k,
    x: Math.max(0, Math.min((a.left - r.left) / k, width - 220)),
    up: b.bottom + 320 > window.innerHeight && a.top > 360,
  };
}

function LinkForm({
  initial,
  files,
  done,
  cancel,
}: {
  initial: string;
  files: Props['files'];
  done: (url: string) => void;
  cancel: () => void;
}): ReactNode {
  const [v, setV] = useState(initial);
  const [bad, setBad] = useState(false);
  const q = v.trim().toLowerCase();
  const hits = /^https?:/u.test(q)
    ? []
    : files
        .filter(
          (f) =>
            !q ||
            f.name.toLowerCase().includes(q) ||
            f.title.toLowerCase().includes(q),
        )
        .slice(0, 5);
  const submit = (): void => {
    const raw = v.trim();
    if (!raw) return done('');
    const url =
      /^[\w-]+(\.[\w-]+)*\.(com|org|net|io|dev|ai|app|co)(\/.*)?$/iu.test(raw)
        ? `https://${raw}`
        : raw;
    if (safeLink(url)) done(url);
    else setBad(true);
  };
  return (
    <div
      className="docs-col link-form"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          cancel();
        }
      }}
    >
      <input
        className="docs-field"
        autoFocus
        aria-label="Link address"
        placeholder="Paste a link or find a file"
        value={v}
        onChange={(e) => {
          setV(e.target.value);
          setBad(false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            submit();
          }
        }}
      />
      {bad && (
        <span className="docs-xs docs-err">Use a web address or a file.</span>
      )}
      {hits.map((f) => (
        <button
          type="button"
          key={f.id}
          className="docs-row link-hit"
          onClick={() => done(f.url)}
        >
          <span className="docs-trunc">{f.name}</span>
          {f.title && (
            <span className="docs-xs docs-mut docs-trunc">{f.title}</span>
          )}
        </button>
      ))}
    </div>
  );
}

function follow(url: string, to: Props['follow']): void {
  if (!to(url) && isOutside(url))
    window.open(url, '_blank', 'noopener,noreferrer');
}

const trailing = (o: Overlays = {}): string[] =>
  Object.keys(o).filter((k) => o[k]!.after);

export function Rich(props: Props): ReactNode {
  const latest = useRef(props);
  latest.current = props;
  const box = useRef<HTMLDivElement>(null);
  const [linking, setLinking] = useState(false);
  const [picked, setPicked] = useState({ at: '', i: 0 });
  const [closed, setClosed] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const keys = useRef<(e: KeyboardEvent) => boolean>(() => false);

  const [slot] = useState(slots);
  const [answerSlot] = useState(answerSlots);
  const [extensions] = useState(() => [
    ...schemaExtensions(props.views.highlight),
    placeholder,
    Extension.create({
      name: 'page',
      addKeyboardShortcuts() {
        return {
          'Mod-s': () => (latest.current.onSave(), true),
          'Mod-Shift-k': () => (setLinking(true), true),
          Escape: () => {
            this.editor.commands.blur();
            return true;
          },
        };
      },
      onCreate() {
        // A page that opens with a block shouldn't start with it selected.
        const { state, view } = this.editor;
        if (!(state.selection instanceof NodeSelection)) return;
        const at = Selection.findFrom(state.doc.resolve(0), 1, true);
        if (at)
          view.dispatch(
            state.tr.setSelection(at).setMeta('addToHistory', false),
          );
      },
      addProseMirrorPlugins() {
        return [
          ...(props.part
            ? [
                new Plugin({
                  appendTransaction: (trs, _old, state) => {
                    if (!trs.some((t) => t.docChanged)) return null;
                    const tr = state.tr;
                    state.doc.forEach((n, at) => {
                      if (n.type.name === 'heading' && n.attrs.level === 2)
                        tr.setNodeMarkup(at, undefined, { ...n.attrs, level: 3 });
                    });
                    return tr.docChanged ? tr : null;
                  },
                }),
              ]
            : []),
          new Plugin<DecorationSet>({
            key: liveKey,
            state: {
              init: (_, s) =>
                liveMarks(s.doc, latest.current, slot, answerSlot),
              apply: (tr, old) =>
                tr.getMeta(liveKey) ||
                (tr.docChanged && !latest.current.marks?.length)
                  ? liveMarks(tr.doc, latest.current, slot, answerSlot)
                  : // Marks follow the text until the host gives new ones.
                    old.map(tr.mapping, tr.doc),
            },
            props: { decorations: (s) => liveKey.getState(s) },
          }),
          new Plugin<DecorationSet>({
            key: answerKey,
            state: {
              init: (_, s) =>
                answerMarks(
                  s.doc,
                  trailing(latest.current.overlays),
                  answerSlot,
                ),
              apply: (tr, old) =>
                tr.docChanged || tr.getMeta(answerKey)
                  ? answerMarks(
                      tr.doc,
                      trailing(latest.current.overlays),
                      answerSlot,
                    )
                  : old,
            },
            props: { decorations: (s) => answerKey.getState(s) },
          }),
        ];
      },
    }),
  ]);

  const held = useRef<Editor | null>(null);
  const take = (files: File[]): boolean => {
    const upload = latest.current.embed?.upload;
    const e = held.current;
    if (!upload || !e) return false;
    upload(
      (source) => !e.isDestroyed && insertBlock(e, raw('Image', source)),
      files,
    );
    return true;
  };
  const editor = useEditor({
    extensions,
    content: props.doc,
    editable: props.editable,
    editorProps: {
      attributes: {
        class: 'prose',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': props.label ?? 'Page content',
      },
      scrollMargin: { top: 60, bottom: 120, left: 0, right: 0 },
      scrollThreshold: { top: 40, bottom: 110, left: 0, right: 0 },
      handleKeyDown: (_, e) => keys.current(e),
      handleClick: (view, _pos, e) => {
        const a = (e.target as HTMLElement).closest('a');
        if (a?.closest('.raw-block:not(.callout-block)')) return false;
        const url = a?.getAttribute('href');
        if (!url) return false;
        if (view.editable && !e.metaKey && !e.ctrlKey) return false;
        e.preventDefault();
        follow(url, latest.current.follow);
        return true;
      },
      handleDOMEvents: {
        click: (view, e) => {
          // Links inside rendered blocks already lead where they should.
          if (
            (e.target as HTMLElement).closest(
              '.raw-block:not(.callout-block), .doc-slot',
            )
          )
            return false;
          const url = (e.target as HTMLElement)
            .closest('a')
            ?.getAttribute('href');
          if (!url) return false;
          e.preventDefault();
          if (!view.editable) follow(url, latest.current.follow);
          return !view.editable;
        },
      },
      handleDrop: (view, e, _slice, moved) => {
        const files = [...(e.dataTransfer?.files ?? [])];
        if (moved || !files.length || !view.editable) return false;
        if (!latest.current.embed?.upload) return false;
        e.preventDefault();
        const at = view.posAtCoords({ left: e.clientX, top: e.clientY });
        if (at)
          view.dispatch(
            view.state.tr.setSelection(
              Selection.near(view.state.doc.resolve(at.pos)),
            ),
          );
        return take(files);
      },
      handlePaste: (view, e) => {
        const data = e.clipboardData;
        if (
          data?.files.length &&
          !data.getData('text/plain') &&
          take([...data.files])
        )
          return true;
        if (!data || data.types.includes('text/html')) return false;
        if (view.state.selection.$from.parent.type.spec.code) return false;
        const content = pasted(
          data.getData('text/plain'),
          check,
          latest.current.how,
        );
        if (!content?.length) return false;
        const nodes = content.map((n) => view.state.schema.nodeFromJSON(n));
        const frag = Fragment.from(nodes);
        const open = nodes.length === 1 && nodes[0].type.name === 'paragraph';
        view.dispatch(
          view.state.tr
            .replaceSelection(
              open ? new Slice(frag, 1, 1) : Slice.maxOpen(frag, false),
            )
            .scrollIntoView(),
        );
        return true;
      },
    },
    onUpdate: ({ editor: e, transaction }) => {
      if (transaction.docChanged && !transaction.getMeta('reset'))
        latest.current.onChange(e.getJSON());
    },
    onFocus: () => setFocused(true),
    onBlur: () => {
      setFocused(false);
      latest.current.onBlur();
    },
  });

  held.current = editor;
  useImperativeHandle(
    props.ref,
    () => ({
      reset: (doc) => {
        const { state, view } = editor;
        const next = state.schema.nodeFromJSON(doc);
        // Replace only the blocks that differ, so the caret, the scroll, and
        // running widgets stay put.
        const bare = (n: PMNode): PMNode =>
          n.type.create({ ...n.attrs, keep: null }, n.content, n.marks);
        const old = state.doc;
        const same = (i: number, j: number): boolean =>
          bare(old.child(i)).eq(bare(next.child(j)));
        let head = 0;
        let from = 0;
        while (
          head < old.childCount &&
          head < next.childCount &&
          same(head, head)
        )
          from += old.child(head++).nodeSize;
        let tail = 0;
        let to = old.content.size;
        while (
          tail < old.childCount - head &&
          tail < next.childCount - head &&
          same(old.childCount - 1 - tail, next.childCount - 1 - tail)
        )
          to -= old.child(old.childCount - 1 - tail++).nodeSize;
        const mid: PMNode[] = [];
        for (let i = head; i < next.childCount - tail; i++)
          mid.push(next.child(i));
        const tr = state.tr;
        // Blocks whose source changed keep their view, and widgets in them.
        const kept =
          mid.length === old.childCount - head - tail &&
          mid.every(
            (n, i) =>
              n.type.name === 'raw' && old.child(head + i).type === n.type,
          );
        if (kept) {
          let at = from;
          for (const n of mid) {
            tr.setNodeAttribute(at, 'source', n.attrs.source);
            tr.setNodeAttribute(at, 'label', n.attrs.label);
            at += n.nodeSize;
          }
        } else if (from < to || mid.length) tr.replaceWith(from, to, mid);
        let pos = 0;
        for (let i = 0; i < next.childCount; i++) {
          const n = tr.doc.maybeChild(i);
          if (!n) break;
          const keep = next.child(i).attrs.keep ?? null;
          if ('keep' in n.attrs && n.attrs.keep !== keep)
            tr.setNodeAttribute(pos, 'keep', keep);
          pos += n.nodeSize;
        }
        if (tr.docChanged)
          view.dispatch(
            tr.setMeta('reset', true).setMeta('addToHistory', false),
          );
      },
      focus: () => editor.commands.focus('end'),
      insert: (label, source) => insertBlock(editor, raw(label, source)),
    }),
    [editor],
  );

  // Effects can run before the view is mounted.
  const mounted = (run: () => void): (() => void) => {
    if (!editor.isDestroyed) {
      run();
      return () => undefined;
    }
    const later = (): void => {
      if (!editor.isDestroyed) run();
    };
    editor.on('mount', later);
    return () => void editor.off('mount', later);
  };
  const onMount = useRef(mounted);
  onMount.current = mounted;

  const wanted = props.autoFocus;
  useEffect(() => {
    if (!wanted) return;
    let off = (): void => undefined;
    const stop = onMount.current(() => {
      const { view } = editor;
      const root = box.current ?? view.dom;
      // Waits for any dialog that led here to close.
      off = focusSoon(
        root,
        () => editor.isDestroyed || root.contains(document.activeElement),
        () => {
          const { state } = view;
          view.dispatch(
            state.tr.setSelection(Selection.atEnd(state.doc)).scrollIntoView(),
          );
          // At once, so no click can land before focus does.
          view.focus();
        },
      );
    });
    return () => {
      stop();
      off();
    };
  }, [editor, wanted]);

  useEffect(
    () =>
      onMount.current(() => {
        if (editor.isEditable !== props.editable)
          editor.setEditable(props.editable, false);
      }),
    [editor, props.editable],
  );

  const overlays = props.overlays ?? {};
  const marks = props.marks ?? [];
  const liveKeyText = JSON.stringify([
    Object.entries(overlays).map(([k, o]) => [k, o.color, Boolean(o.mark)]),
    marks.map((m) => [
      m.start,
      m.end,
      m.color,
      m.className,
      Boolean(m.mark),
      Boolean(m.before),
      Boolean(m.after),
    ]),
  ]);
  useEffect(
    () =>
      onMount.current(() =>
        editor.view.dispatch(editor.state.tr.setMeta(liveKey, true)),
      ),
    [editor, liveKeyText],
  );
  const answers = trailing(overlays);
  const answerText = answers.join(' ');
  useEffect(
    () =>
      onMount.current(() =>
        editor.view.dispatch(editor.state.tr.setMeta(answerKey, true)),
      ),
    [editor, answerText],
  );

  useEffect(() => {
    if (!props.section) return;
    return onMount.current(() => {
      const s = places(editor.state.doc).find((x) => x.id === props.section);
      const el = s && editor.view.nodeDOM(s.from);
      if (el instanceof HTMLElement) el.scrollIntoView({ block: 'start' });
    });
  }, [editor, props.section]);

  const more = extra(props.embed, props.views, props.how);
  const ui = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const { selection } = e.state;
      const slash = slashAt(
          e.state,
          more,
          latest.current.part ? PART_BLOCKS : BLOCKS,
        );
      return {
        from: selection.from,
        to: selection.to,
        range:
          selection instanceof TextSelection &&
          !selection.empty &&
          !e.isActive('codeBlock'),
        caret: selection instanceof TextSelection && selection.empty,
        slash,
        bold: e.isActive('bold'),
        italic: e.isActive('italic'),
        strike: e.isActive('strike'),
        code: e.isActive('code'),
        link: e.isActive('link')
          ? String(e.getAttributes('link').href ?? '')
          : '',
        table: e.isActive('table'),
        size: e.state.doc.content.size,
        node: selection instanceof NodeSelection,
      };
    },
  });

  const slash =
    focused && ui.slash && ui.slash.from !== closed ? ui.slash : null;
  const menu = slash ? `${slash.from}:${slash.to}` : '';
  const pick = picked.at === menu ? picked.i : 0;
  const setPick = (i: number): void => setPicked({ at: menu, i });
  const at = slash ? Math.min(pick, slash.items.length - 1) : 0;
  const choose = (b: Block): void => {
    if (!slash) return;
    // The selected state may be a copy, so find the entry itself.
    const run = [...BLOCKS, ...more].find((x) => x.label === b.label)?.run;
    editor
      .chain()
      .focus()
      .deleteRange({ from: slash.from, to: slash.to })
      .run();
    run?.(editor);
    setPick(0);
  };
  useEffect(() => {
    if (closed !== null && ui.slash?.from !== closed) setClosed(null);
  }, [closed, ui.slash?.from]);
  keys.current = (e) => {
    if (!slash) return false;
    const n = slash.items.length;
    if (e.key === 'ArrowDown') setPick((at + 1) % n);
    else if (e.key === 'ArrowUp') setPick((at + n - 1) % n);
    else if (e.key === 'Enter' || e.key === 'Tab') choose(slash.items[at]);
    else if (e.key === 'Escape') setClosed(slash.from);
    else return false;
    return true;
  };

  const spot =
    box.current &&
    editor.isInitialized &&
    !editor.isDestroyed &&
    (slash || ui.range || ui.link || linking || ui.table)
      ? place(editor, box.current, ui.from, ui.to)
      : null;
  const c = () => editor.chain().focus();
  const setLink = (url: string): void => {
    setLinking(false);
    if (!url) c().extendMarkRange('link').unsetLink().run();
    else if (editor.state.selection.empty && !editor.isActive('link'))
      c()
        .insertContent({
          type: 'text',
          text: url,
          marks: [{ type: 'link', attrs: { href: url } }],
        })
        .run();
    else c().extendMarkRange('link').setLink({ href: url }).run();
  };
  const reachable = ui.link && (isOutside(ui.link) || props.reaches(ui.link));
  const selected = (): Picked => {
    const { doc, selection } = editor.state;
    const i = doc.resolve(selection.from).index(0);
    const j = Math.max(i, doc.resolve(selection.to).index(0));
    const section = sections(doc)
      .filter((s) => s.from <= selection.from)
      .at(-1)?.id;
    return {
      text: doc.textBetween(selection.from, selection.to, '\n'),
      ...(section ? { section } : {}),
      ...props.around(i, j),
    };
  };

  let tableTop = 0;
  if (spot && ui.table) {
    const { $from } = editor.state.selection;
    for (let d = $from.depth; d > 0; d--)
      if ($from.node(d).type.name === 'table') {
        const el = editor.view.nodeDOM($from.before(d));
        if (el instanceof HTMLElement)
          tableTop =
            (el.getBoundingClientRect().top -
              box.current!.getBoundingClientRect().top) /
            scaleOf(box.current!, box.current!.getBoundingClientRect());
      }
  }

  return (
    <div
      className="rich"
      ref={box}
      onBlur={(e) => {
        if (linking && !e.currentTarget.contains(e.relatedTarget))
          setLinking(false);
      }}
    >
      <EditorContent editor={editor} />
      {Object.entries(overlays).map(
        ([id, o]) => o.mark && createPortal(o.mark, slot(id), id),
      )}
      {answers.map((id) =>
        createPortal(overlays[id]!.after, answerSlot(id), `answer:${id}`),
      )}
      {marks.flatMap((m, i) => [
        m.mark && createPortal(m.mark, slot(`#${i}`), `m${i}`),
        m.before && createPortal(m.before, answerSlot(`<${i}`), `b${i}`),
        m.after && createPortal(m.after, answerSlot(`>${i}`), `a${i}`),
      ])}
      {props.editable && spot && slash && (
        <ul
          className="docs-menu slash"
          role="listbox"
          aria-label="Insert block"
          style={
            spot.up
              ? {
                  left: spot.x,
                  bottom: box.current!.clientHeight - spot.top + 6,
                }
              : { left: spot.x, top: spot.below + 6 }
          }
        >
          {slash.items.map((b, i) => (
            <li
              key={b.label}
              role="option"
              aria-selected={i === at}
              className={i === at ? 'on' : ''}
              ref={i === at ? reveal : undefined}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(b);
              }}
              onMouseMove={() => i !== at && setPick(i)}
            >
              {[...BLOCKS, ...more].find((x) => x.label === b.label)?.drawn ?? (
                <b.icon size={15} />
              )}
              {b.label}
            </li>
          ))}
        </ul>
      )}
      {props.editable && spot && linking && (
        <div
          className="bubble"
          style={{ left: spot.left, top: spot.below + 6 }}
        >
          <LinkForm
            initial={ui.link}
            files={props.files}
            done={setLink}
            cancel={() => {
              setLinking(false);
              editor.commands.focus();
            }}
          />
        </div>
      )}
      {props.editable && spot && focused && !linking && ui.range && (
        <div
          className="bubble docs-row"
          role="toolbar"
          aria-label="Formatting"
          style={{ left: spot.left, top: spot.top - 44 }}
        >
          <Tool
            label="Bold"
            icon={Bold}
            on={ui.bold}
            run={() => c().toggleBold().run()}
          />
          <Tool
            label="Italic"
            icon={Italic}
            on={ui.italic}
            run={() => c().toggleItalic().run()}
          />
          <Tool
            label="Strikethrough"
            icon={Strikethrough}
            on={ui.strike}
            run={() => c().toggleStrike().run()}
          />
          <Tool
            label="Inline code"
            icon={Code}
            on={ui.code}
            run={() => c().toggleCode().run()}
          />
          <Tool
            label="Link"
            icon={Link}
            on={Boolean(ui.link)}
            run={() => setLinking(true)}
          />
          {!ui.table && (
            <>
              <span className="sep" />
              <Tool
                label="Heading"
                icon={Heading2}
                run={() => c().toggleHeading({ level: props.part ? 3 : 2 }).run()}
              />
              <Tool
                label="Bulleted list"
                icon={List}
                run={() => c().toggleBulletList().run()}
              />
              <Tool
                label="Quote"
                icon={TextQuote}
                run={() => c().toggleBlockquote().run()}
              />
            </>
          )}
          {props.actions && (
            <span
              className="docs-row bubble-actions"
              onMouseDown={(e) => e.preventDefault()}
            >
              <span className="sep" />
              {props.actions(selected())}
            </span>
          )}
        </div>
      )}
      {props.editable && spot && focused && !linking && ui.caret && ui.link && (
        <div
          className="bubble docs-row link-peek"
          role="toolbar"
          aria-label="Link"
          style={{ left: spot.left, top: spot.below + 6 }}
        >
          {reachable ? (
            <button
              type="button"
              className="docs-quiet docs-sm docs-trunc"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => follow(ui.link, props.follow)}
            >
              Open {ui.link}
            </button>
          ) : (
            <span className="docs-sm docs-mut docs-trunc pad">{ui.link}</span>
          )}
          <button
            type="button"
            className="docs-quiet docs-sm"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setLinking(true)}
          >
            Change
          </button>
          <Tool
            label="Remove link"
            icon={Unlink}
            run={() => setLink('')}
          />
        </div>
      )}
      {props.editable && spot && focused && ui.table && (
        <div
          className="bubble docs-row table-tools"
          role="toolbar"
          aria-label="Table"
          style={{ top: tableTop - 38 }}
        >
          {(
            [
              ['+ Row', () => c().addRowAfter().run()],
              ['+ Column', () => c().addColumnAfter().run()],
              ['− Row', () => c().deleteRow().run()],
              ['− Column', () => c().deleteColumn().run()],
            ] as const
          ).map(([label, run]) => (
            <button
              type="button"
              key={label}
              className="docs-quiet docs-xs"
              onMouseDown={(e) => e.preventDefault()}
              onClick={run}
            >
              {label}
            </button>
          ))}
          <Tool
            label="Delete table"
            icon={Trash2}
            run={() => c().deleteTable().run()}
          />
        </div>
      )}
    </div>
  );
}
