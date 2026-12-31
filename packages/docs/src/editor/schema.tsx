import {
  Extension,
  getSchema,
  type AnyExtension,
  type JSONContent,
} from '@tiptap/core';
import { Code } from '@tiptap/extension-code';
import { CodeBlock } from '@tiptap/extension-code-block';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { Placeholder } from '@tiptap/extensions';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { highlight, LANGUAGES, type Token } from '../view/highlight.js';
import { Callout, Raw } from './blocks.js';
import { safeLink } from './source.js';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { ReactNode } from 'react';

const hidden = (value: unknown = null) => ({
  default: value,
  rendered: false,
  keepOnSplit: false,
});

const TOP = [
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'taskList',
  'blockquote',
  'codeBlock',
  'table',
  'horizontalRule',
  'raw',
  'callout',
];

const Kept = Extension.create({
  name: 'kept',
  addGlobalAttributes() {
    return [
      { types: TOP, attributes: { keep: hidden() } },
      {
        types: ['bulletList', 'orderedList', 'taskList'],
        attributes: { spread: hidden(false) },
      },
      { types: ['hardBreak'], attributes: { soft: hidden(false) } },
    ];
  },
});

function CodeView({
  node,
  editor,
  updateAttributes,
}: ReactNodeViewProps): ReactNode {
  const lang = String(node.attrs.language ?? '');
  return (
    <NodeViewWrapper className="code-block">
      {editor.isEditable ? (
        <select
          aria-label="Code language"
          contentEditable={false}
          value={lang}
          onChange={(e) =>
            updateAttributes({ language: e.target.value || null })
          }
        >
          <option value="">Plain text</option>
          {(lang && !LANGUAGES.includes(lang)
            ? [lang, ...LANGUAGES]
            : LANGUAGES
          ).map((l) => (
            <option
              key={l}
              value={l}
            >
              {l}
            </option>
          ))}
        </select>
      ) : (
        lang && <span className="code-lang">{lang}</span>
      )}
      <pre spellCheck={false}>
        <NodeViewContent<'code'> as="code" />
      </pre>
    </NodeViewWrapper>
  );
}

export type Painter = (code: string, lang?: string) => Token[];
const cache = new WeakMap<PMNode, Token[]>();
function paint(doc: PMNode, color: Painter): DecorationSet {
  const out: Decoration[] = [];
  doc.descendants((n, pos) => {
    if (n.type.name === 'codeBlock') {
      let tokens = cache.get(n);
      if (!tokens)
        cache.set(
          n,
          (tokens = color(n.textContent, n.attrs.language ?? undefined)),
        );
      for (const [a, b, k] of tokens)
        out.push(
          Decoration.inline(pos + 1 + a, pos + 1 + b, { class: `hl-${k}` }),
        );
      return false;
    }
    return !n.isTextblock;
  });
  return DecorationSet.create(doc, out);
}

const paintKey = new PluginKey<DecorationSet>('paint');
const Highlighted = CodeBlock.extend<{ color: Painter } & Record<string, any>>({
  addNodeView() {
    return ReactNodeViewRenderer(CodeView);
  },
  addProseMirrorPlugins() {
    const color = this.options.color ?? highlight;
    return [
      ...(this.parent?.() ?? []),
      new Plugin<DecorationSet>({
        key: paintKey,
        state: {
          init: (_, s) => paint(s.doc, color),
          apply: (tr, old) => (tr.docChanged ? paint(tr.doc, color) : old),
        },
        props: { decorations: (s) => paintKey.getState(s) },
      }),
    ];
  },
});

export const schemaExtensions = (
  color: Painter = highlight,
): AnyExtension[] => [
  StarterKit.configure({
    code: false,
    codeBlock: false,
    underline: false,
    link: {
      openOnClick: false,
      // `.md` is a real domain, so file names would turn into links.
      autolink: false,
      defaultProtocol: 'https',
      HTMLAttributes: { target: null, rel: null },
      isAllowedUri: (url) => safeLink(url),
    },
  }),
  // Markdown allows code inside links and emphasis.
  Code.extend({ excludes: '' }),
  Highlighted.configure({ enableTabIndentation: true, tabSize: 2, color }),
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: { resizable: false, renderWrapper: true } }),
  Raw,
  Callout,
  Kept,
];

export const placeholder = Placeholder.configure({
  placeholder: ({ node }) =>
    node.type.name === 'heading' ? 'Heading' : "Write, or press '/' for blocks",
});

const schema = getSchema(schemaExtensions());

/** Content as the editor will hold it. Throws when it does not fit. */
export function check(n: JSONContent): JSONContent {
  const pm = schema.nodeFromJSON(n);
  pm.check();
  return pm.toJSON() as JSONContent;
}
