import { Node, type Editor, type JSONContent } from '@tiptap/core';
import { NodeSelection, Selection, TextSelection } from '@tiptap/pm/state';
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from '@tiptap/react';
import { ArrowDown, ArrowUp, GripVertical, Pencil, Trash2 } from 'lucide-react';
import {
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { own } from '../json.js';
import { blocksOf, isBlock, type BlockNode } from '../parse.js';
import { useDocs } from '../view/context.js';
import { isQuiet } from '../view/outline.js';
import { CalloutHead, Piece, toneOf } from '../view/render.js';
import { PieceAt } from '../view/scope.js';
import { reload, stringify, type Reading } from './source.js';

import type { Node as PMNode } from '@tiptap/pm/model';

/** Replaces the block at `pos` with what `source` now reads as. */
function replaceAt(
  editor: Editor,
  pos: number,
  source: string,
  how: Reading,
): void {
  const { state, view } = editor;
  const old = state.doc.nodeAt(pos);
  if (!old) return;
  const nodes = reload(
    source,
    (n: JSONContent) => {
      const pm = state.schema.nodeFromJSON(n);
      pm.check();
      return pm.toJSON() as JSONContent;
    },
    how,
  ).map((n) => state.schema.nodeFromJSON(n));
  view.dispatch(state.tr.replaceWith(pos, pos + old.nodeSize, nodes));
}

/** Puts a block where the caret is, in place of an empty paragraph. */
export function insertBlock(editor: Editor, content: JSONContent): void {
  const { state, view } = editor;
  const { $from } = state.selection;
  const node = state.schema.nodeFromJSON(content);
  const tr = state.tr;
  let at: number;
  if (!$from.depth) at = $from.pos;
  else if (
    $from.parent.type.name === 'paragraph' &&
    !$from.parent.content.size &&
    $from.depth === 1
  ) {
    at = $from.before(1);
    tr.delete(at, $from.after(1));
  } else at = $from.after(1);
  tr.insert(at, node);
  const after = at + node.nodeSize;
  if (node.isAtom) {
    if (tr.doc.resolve(after).nodeAfter?.type.name !== 'paragraph')
      tr.insert(after, state.schema.nodes.paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, after + 1));
  } else tr.setSelection(Selection.near(tr.doc.resolve(at + 1)));
  view.dispatch(tr.scrollIntoView());
  view.focus();
}

function Tools({
  editor,
  node,
  getPos,
  deleteNode,
  edit,
}: Pick<ReactNodeViewProps, 'editor' | 'node' | 'getPos' | 'deleteNode'> & {
  edit: () => void;
}): ReactNode {
  const shift = (by: -1 | 1): void => {
    const pos = getPos();
    if (pos === undefined) return;
    const { doc, tr } = editor.state;
    const $pos = doc.resolve(pos);
    const j = $pos.index() + by;
    if (j < 0 || j >= $pos.parent.childCount) return;
    const other: PMNode = $pos.parent.child(j);
    const target = by < 0 ? pos - other.nodeSize : pos + other.nodeSize;
    editor.view.dispatch(
      tr.delete(pos, pos + node.nodeSize).insert(target, node),
    );
  };
  const tool = (label: string, run: () => void, icon: ReactNode): ReactNode => (
    <button
      type="button"
      className="docs-icon"
      aria-label={label}
      title={label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    >
      {icon}
    </button>
  );
  return (
    <div
      className="docs-row raw-tools"
      contentEditable={false}
    >
      <span
        className="raw-grip docs-icon"
        data-drag-handle=""
        draggable
        title="Drag to move"
      >
        <GripVertical size={13} />
      </span>
      {tool('Edit block', edit, <Pencil size={13} />)}
      {tool('Move block up', () => shift(-1), <ArrowUp size={13} />)}
      {tool('Move block down', () => shift(1), <ArrowDown size={13} />)}
      {tool('Delete block', deleteNode, <Trash2 size={13} />)}
    </div>
  );
}

function SourceForm({
  initial,
  done,
  cancel,
}: {
  initial: string;
  done: (source: string) => void;
  cancel: () => void;
}): ReactNode {
  const [v, setV] = useState(initial);
  const save = (): void => (v === initial ? cancel() : done(v.trim()));
  return (
    <div
      className="docs-col raw-form"
      contentEditable={false}
    >
      <textarea
        autoFocus
        aria-label="Block source"
        spellCheck={false}
        rows={Math.min(18, Math.max(2, v.split('\n').length + 1))}
        value={v}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            cancel();
          } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            save();
          }
        }}
      />
      <div className="docs-row">
        <button
          type="button"
          className="docs-btn primary"
          onClick={save}
        >
          Apply
        </button>
        <button
          type="button"
          className="docs-btn"
          onClick={cancel}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function useSource(
  props: ReactNodeViewProps,
  source: () => string,
): { form: ReactNode; tools: ReactNode } {
  const [editing, setEditing] = useState<string | null>(null);
  const { read, views } = useDocs();
  const form =
    editing === null ? null : (
      <SourceForm
        initial={editing}
        cancel={() => setEditing(null)}
        done={(next) => {
          setEditing(null);
          const pos = props.getPos();
          if (pos !== undefined)
            replaceAt(props.editor, pos, next, { read, hide: views.hide });
        }}
      />
    );
  const tools = props.editor.isEditable && editing === null && (
    <Tools
      {...props}
      edit={() => setEditing(source())}
    />
  );
  return { form, tools };
}

function RawView(props: ReactNodeViewProps): ReactNode {
  const { node, selected } = props;
  const source = String(node.attrs.source);
  const { read } = useDocs();
  const quiet = useMemo(
    () => read(source).children.every(isQuiet),
    [read, source],
  );
  const outer = useContext(PieceAt);
  const here = useRef({ props, read, outer });
  here.current = { props, read, outer };
  const at = useCallback((like: (b: BlockNode) => boolean): number => {
    const { props, read, outer } = here.current;
    let n = outer?.(like) ?? 0;
    props.editor.state.doc.nodesBetween(0, props.getPos() ?? 0, (x) => {
      if (x.type.name !== 'raw') return;
      const text = String(x.attrs.source);
      if (text.includes('::'))
        n += blocksOf(read(text).children).filter(like).length;
    });
    return n;
  }, []);
  const { form, tools } = useSource(props, () => source);
  return (
    <NodeViewWrapper
      className={`raw-block${selected ? ' on' : ''}`}
      contentEditable={false}
      role="group"
      aria-label={`${node.attrs.label} block`}
      onMouseDown={(e: MouseEvent) => {
        // Using a control inside the block doesn't select the block.
        const el = e.target as Element;
        if (
          el.closest('a, button, input, select, textarea, label, video') &&
          !el.closest('.raw-tools')
        ) {
          e.stopPropagation();
          const { state, view } = props.editor;
          if (state.selection instanceof NodeSelection) {
            const next = Selection.findFrom(
              state.doc.resolve(state.selection.to),
              1,
              true,
            );
            if (next) view.dispatch(state.tr.setSelection(next));
          }
        }
      }}
    >
      {tools}
      {form ??
        (quiet ? (
          <p className="k-hidden docs-trunc">{source}</p>
        ) : (
          <PieceAt.Provider value={at}>
            <Piece source={source} />
          </PieceAt.Provider>
        ))}
    </NodeViewWrapper>
  );
}

export const Raw = Node.create({
  name: 'raw',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return { source: { default: '' }, label: { default: 'Markdown' } };
  },
  parseHTML() {
    return [
      {
        tag: 'div[data-raw]',
        getAttrs: (el) => ({
          source: el.getAttribute('data-raw') ?? '',
          label: el.getAttribute('data-label') ?? 'Markdown',
        }),
      },
    ];
  },
  renderHTML({ node }) {
    return [
      'div',
      { 'data-raw': node.attrs.source, 'data-label': node.attrs.label },
      node.attrs.source,
    ];
  },
  renderText({ node }) {
    return node.attrs.source;
  },
  addNodeView() {
    return ReactNodeViewRenderer(RawView);
  },
});

function CalloutView(props: ReactNodeViewProps): ReactNode {
  const head = String(props.node.attrs.head);
  const { read } = useDocs();
  const p = useMemo(() => {
    const src = `${head}\n${/^:+/u.exec(head)?.[0] ?? ':::'}`;
    const n = read(src).children[0];
    return n && isBlock(n) ? n.props : {};
  }, [head, read]);
  const { form, tools } = useSource(props, () =>
    stringify(props.node.toJSON() as JSONContent),
  );
  return (
    <NodeViewWrapper
      className="raw-block callout-block"
      role="group"
      aria-label="Callout block"
    >
      {tools}
      {form}
      <aside
        className={`k-card k-callout k-${toneOf(own(p, 'tone'))}`}
        hidden={Boolean(form)}
      >
        <div contentEditable={false}>
          <CalloutHead props={p} />
        </div>
        <NodeViewContent className="k-callout-body" />
      </aside>
    </NodeViewWrapper>
  );
}

/** A callout whose text is edited in place. */
export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  isolating: true,
  draggable: true,
  addAttributes() {
    return { head: { default: ':::Callout', rendered: false } };
  },
  parseHTML() {
    return [
      {
        tag: 'aside[data-callout]',
        getAttrs: (el) => ({
          head: /^:{3,}Callout[^\n]*$/u.test(
            el.getAttribute('data-callout') ?? '',
          )
            ? el.getAttribute('data-callout')
            : ':::Callout',
        }),
      },
    ];
  },
  renderHTML({ node }) {
    return ['aside', { 'data-callout': node.attrs.head }, 0];
  },
  addKeyboardShortcuts() {
    return {
      // Enter on an empty last line leaves the callout.
      Enter: ({ editor }) => {
        const { state } = editor;
        const { $from, empty } = state.selection;
        if (!empty || $from.depth < 2 || $from.parent.content.size)
          return false;
        const box = $from.node(-1);
        if (
          box.type.name !== 'callout' ||
          $from.index(-1) !== box.childCount - 1
        )
          return false;
        const after = $from.after(-1);
        const tr = state.tr;
        if (box.childCount > 1) tr.delete($from.before(), $from.after());
        const at = tr.mapping.map(after);
        tr.insert(at, state.schema.nodes.paragraph.create());
        tr.setSelection(TextSelection.create(tr.doc, at + 1));
        editor.view.dispatch(tr.scrollIntoView());
        return true;
      },
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(CalloutView);
  },
});
