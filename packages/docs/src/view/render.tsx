// Draws documents. Code in a document is only ever shown as text.
import {
  createElement,
  Fragment,
  useEffect,
  createContext,
  useContext,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  defOf,
  eachItems,
  figuresOf,
  isCore,
  isShown,
  propsOf,
  tableOf,
} from '../blocks.js';
import { readEditable, routeIn, routeUpdate, type Editable, type Routed } from '../editable.js';
import { readFile } from '../typed/index.js';
import { outputKey } from '../widgetdef/index.js';
import { isMarkdown, isMedia, kindOf } from '../files.js';
import type { Span } from '../markdown.js';
import { DocError, equal, own, type Json, type Props } from '../json.js';
import {
  blocksOf,
  isBlock,
  parse,
  sourceOf,
  textOf,
  type Block,
  type BlockNode,
  type Doc,
  type Node,
} from '../parse.js';
import {
  bindingOf,
  format,
  fill,
  lookup,
  namedBy,
  toNumber,
  toText as str,
} from '../values.js';
import {
  kindIn,
  titleOf,
  useDocs,
  type BlockProps,
  type BlockView,
  type Update,
} from './context.js';
import { refBinding } from '../sources.js';
import { importedFile } from '../pack/manifest.js';
import { BUILTIN_BLOCKS } from './builtin.js';
import { readsAny, Seated, Staging, useWidgetContext, type Seating } from './placed.js';
import { CONTROL_VIEWS, readable } from './controls.js';
import { boundPath, DataProblems, grantedPath, recordPath } from './data.js';
import { Embed, viewFor } from './embed.js';
import { hiddenIn, isNote, isQuiet, outlineOf, partOf } from './outline.js';
import {
  CodeBlock,
  FileLink,
  Guard,
  isOutside,
  Media,
  Muted,
  Problem,
} from './parts.js';
import {
  PieceAt,
  Scoped,
  ScopeContext,
  useScope,
  type Scope,
  type ScopeProps,
} from './scope.js';

const cell = (v: Json | undefined): string =>
  Array.isArray(v) && v.every((x) => x === null || typeof x !== 'object')
    ? v.map(str).join(', ')
    : format(v);

// ---- Markdown ----

const TAGS: Record<string, string> = {
  paragraph: 'p',
  strong: 'strong',
  emphasis: 'em',
  delete: 'del',
  blockquote: 'blockquote',
};

function Link({
  url,
  scope,
  children,
}: {
  url: string;
  scope: Scope;
  children: ReactNode;
}): ReactNode {
  if (refBinding(url)) {
    const path = boundPath(scope.data, url, scope.values);
    return path ? <FileLink path={path}>{children}</FileLink> : <span>{children}</span>;
  }
  const to = url ? scope.docs.locate(scope.path, url, 'link') : undefined;
  if (to)
    return (
      <FileLink
        path={to.path}
        hash={to.hash}
      >
        {children}
      </FileLink>
    );
  if (isOutside(url))
    return (
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
      >
        {children}
      </a>
    );
  return <span>{children}</span>;
}

/** Only files in the tree are shown, so reading contacts no one. */
function Picture({
  url,
  alt,
  scope,
}: {
  url: string;
  alt: string;
  scope: Scope;
}): ReactNode {
  if (/^data:image\/(png|jpe?g|gif|webp);/iu.test(url))
    return (
      <img
        className="doc-img"
        src={url}
        alt={alt}
      />
    );
  const file = refBinding(url)
    ? scope.docs.get(boundPath(scope.data, url, scope.values) ?? '')
    : url
      ? scope.docs.locate(scope.path, url, 'link')?.file
      : undefined;
  return file && isMedia(kindIn(file)) ? (
    <Media
      file={file}
      alt={alt}
    />
  ) : (
    <em className="docs-mut">{alt ? `(${alt})` : '(image)'}</em>
  );
}

const draw = (nodes: Node[] | undefined, doc: Doc, s: Scope): ReactNode =>
  (nodes ?? []).map((n, i) => <Fragment key={i}>{one(n, doc, s)}</Fragment>);

function one(n: Node, doc: Doc, s: Scope): ReactNode {
  if (isBlock(n)) {
    if (n.form === 'inline')
      return (
        <Var
          props={n.props}
          scope={s}
        />
      );
    return (
      <Guard fallback={<Problem>{n.name} couldn't be shown.</Problem>}>
        <Placed
          node={n}
          doc={doc}
        />
      </Guard>
    );
  }
  const kids = (): ReactNode => draw(n.children, doc, s);
  const target = (): string =>
    n.url ??
    outlineOf(s.doc).defs.get((n.identifier ?? '').toLowerCase()) ??
    '';
  switch (n.type) {
    case 'definition':
      return null;
    case 'text':
      return filled(n.value ?? '', s);
    case 'inlineCode':
      return <code>{n.value}</code>;
    case 'break':
      return <br />;
    case 'thematicBreak':
      return <hr />;
    case 'heading':
      return createElement(`h${n.depth ?? 2}`, null, kids());
    case 'link':
    case 'linkReference':
      return (
        <Link
          url={target()}
          scope={s}
        >
          {kids()}
        </Link>
      );
    case 'image':
    case 'imageReference':
      return (
        <Picture
          url={target()}
          alt={filled(n.alt ?? '', s)}
          scope={s}
        />
      );
    case 'code':
      return (
        <CodeBlock
          code={n.value ?? ''}
          lang={n.lang}
        />
      );
    case 'list':
      return n.ordered ? (
        <ol start={n.first ?? 1}>{kids()}</ol>
      ) : (
        <ul>{kids()}</ul>
      );
    case 'listItem':
      return typeof n.checked === 'boolean' ? (
        <li className="doc-task">
          <input
            type="checkbox"
            checked={n.checked}
            disabled
            aria-label={textOf(n)}
          />
          <div>{kids()}</div>
        </li>
      ) : (
        <li>{kids()}</li>
      );
    case 'table': {
      const [head, ...body] = n.children ?? [];
      const row = (r: Node, tag: 'th' | 'td', i: number): ReactNode => (
        <tr key={i}>
          {(r.children ?? []).map((c, j) =>
            createElement(
              tag,
              {
                key: j,
                style: n.align?.[j] ? { textAlign: n.align[j] } : undefined,
              },
              draw(c.children, doc, s),
            ),
          )}
        </tr>
      );
      return (
        <div className="doc-table">
          <table>
            {head && <thead>{row(head, 'th', 0)}</thead>}
            <tbody>{body.map((r, i) => row(r, 'td', i))}</tbody>
          </table>
        </div>
      );
    }
    case 'footnoteReference':
      return <sup>[{n.identifier}]</sup>;
    case 'footnoteDefinition':
      return (
        <div className="doc-foot">
          <sup>[{n.identifier}]</sup>
          <div>{kids()}</div>
        </div>
      );
    case 'html':
      return n.value;
    default:
      return TAGS[n.type] ? createElement(TAGS[n.type], null, kids()) : kids();
  }
}

/** Draws nodes of the surrounding document, or of `doc`. */
export function Nodes({ nodes, doc }: { nodes: Node[]; doc?: Doc }): ReactNode {
  const s = useScope();
  const from = doc ?? s.doc;
  const hide = s.docs.views.hide;
  const gone = useMemo(() => hiddenIn(nodes, from, hide), [nodes, from, hide]);
  return nodes.map((n, i) =>
    gone.has(n) || isQuiet(n) ? null : n.type === 'html' ? (
      // Block-level HTML is shown as the text it is.
      <p key={i}>{n.value}</p>
    ) : (
      <Fragment key={i}>{one(n, from, s)}</Fragment>
    ),
  );
}

// ---- Blocks ----

/** Whether two blocks stand for the same thing in different versions. */
const alike = (a: BlockNode) => (b: BlockNode) =>
  a.name === b.name && equal(own(a.props, 'of') ?? a.label, own(b.props, 'of') ?? b.label);

const shape = (d: Doc): string =>
  blocksOf(d.children)
    .map((b) => `${b.name}${b.broken ? '!' : ''}`)
    .join();

/** Routes props on the `nth` block like `was`. */
export function routeAt(
  source: string,
  was: BlockNode,
  nth: number,
  props: Props,
  editable: Editable,
  read: (source: string) => Doc = parse,
  o: { path?: string; present?: boolean } = {},
): Routed {
  const allowed = readEditable(editable);
  if (!allowed)
    throw new DocError('invalid', "This widget's editable declaration can't be used");
  const doc = read(source);
  const find = (d: Doc): BlockNode | undefined =>
    was.id !== undefined
      ? blocksOf(d.children).find((b) => b.id === was.id)
      : blocksOf(d.children).filter(alike(was))[nth];
  const node = find(doc);
  if (!node) throw new DocError('not-found', 'This embed is no longer in the document');
  const file = (o.path && node.id && isMarkdown(kindOf(o.path)) && readFile(o.path, source, doc)) || readFile('doc.md', source, doc)!;
  const r = routeUpdate(file, node, props, allowed, { present: o.present });
  if (r.source === source) return r;
  // Never keep a result that reads differently around the block.
  const next = read(r.source);
  if (shape(next) !== shape(doc) || !find(next))
    throw new DocError('invalid', "These inputs can't be saved in this part of the document");
  return r;
}

/** Saves props on the `nth` block like `was`. */
export const updateAt = (
  source: string,
  was: BlockNode,
  nth: number,
  props: Props,
  editable: Editable,
  read: (source: string) => Doc = parse,
): string => routeAt(source, was, nth, props, editable, read).source;

function useUpdate(s: Scope, node: BlockNode, doc: Doc): Update | undefined {
  const before = useContext(PieceAt);
  const latest = useRef({ node, doc, before, s });
  latest.current = { node, doc, before, s };
  const { writer } = s;
  return useMemo<Update | undefined>(
    () =>
      writer &&
      (async (props, editable) => {
        const { node, doc, before, s } = latest.current;
        const read = s.docs.read;
        const like = alike(node);
        const nth =
          blocksOf(doc.children).filter((b) => like(b) && b.start < node.start)
            .length + (before?.(like) ?? 0);
        const route = (t: string): Routed =>
          routeAt(t, node, nth, props, editable, read, { path: s.path });
        let r: Routed | undefined;
        try {
          r = route(s.doc.source);
        } catch {
          // The open editor may be ahead of what was drawn.
        }
        if (!r || r.source !== s.doc.source)
          await writer.write((t) => (r = route(t)).source);
        for (const [k, v] of Object.entries(r?.visit ?? {})) s.set(k, v);
      }),
    [writer],
  );
}

/** Marks content by where it sits in the source. */
export interface Mark extends Overlay, Span {
  /** A class for the content it covers. */
  className?: string;
  /** Drawn before it. */
  before?: ReactNode;
}

const Overlaid = createContext<Overlays | null>(null);

/** Whether a value reads data, derived values, or an item drawn from them. */
export function isBound(s: Scope, v: Json): boolean {
  const names = new Set(Object.keys(s.data?.values ?? {}));
  // Values a host supplies beyond the file's own variables.
  for (const k of Object.keys(s.values))
    if (k !== 'item' && !Object.hasOwn(s.doc.state, k)) names.add(k);
  if (!s.data && !names.size) return false;
  if (s.itemBound) names.add('item');
  return readsAny(v, names);
}

/** The file an imported block name stands for. */
const imported = (s: Scope, name: string): string | undefined =>
  isCore(name) || (s.docs.views.blocks && own(s.docs.views.blocks, name))
    ? undefined
    : importedFile(s.imports && own(s.imports, name));

function Imported({
  of,
  props,
  children,
  update,
}: Inner & { of: string }): ReactNode {
  return (
    <Embed
      of={of}
      inputs={props}
      update={update}
      fallback={children}
    />
  );
}

/** Draws an embed or imported block with what its view should know. */
function seat(
  s: Scope,
  block: Block,
  id: string | undefined,
  context: Seating['context'] | null,
  drawn: ReactNode,
): ReactNode {
  const outputs = s.data?.outputs ? own(s.data.outputs, outputKey(id, block)) : undefined;
  const value: Seating = {
    block: { name: block.name, props: block.props, ...(block.label ? { label: block.label } : {}) },
    ...(s.wantOutputs ? { wantOutputs: s.wantOutputs } : {}),
    placement: { from: s.path, ...(id ? { id } : {}) },
    bound: isBound(s, block.props),
    ...(context ? { context } : {}),
    ...(outputs ? { outputs } : {}),
  };
  return <Seated.Provider value={value}>{drawn}</Seated.Provider>;
}

const coreView = (name: string): ((p: Inner) => ReactNode) | undefined =>
  own(CORE, name) ?? (own(BUILTIN_BLOCKS, name) as ((p: Inner) => ReactNode) | undefined);

/** Keeps what a widget changes for as long as the presentation lasts. */
function useHeld(s: Scope, node: BlockNode, on: boolean): [BlockNode, Update | undefined] {
  const [held, setHeld] = useState<Props | null>(null);
  const latest = useRef({ s, node });
  latest.current = { s, node };
  useEffect(() => {
    if (!on) setHeld(null);
  }, [on]);
  const update = useMemo<Update | undefined>(
    () =>
      on
        ? async (props, editable) => {
            const allowed = readEditable(editable);
            if (!allowed) throw new Error("This widget's editable declaration can't be used");
            const { s, node } = latest.current;
            const r = routeIn(s.path || 'deck.slides.md', s.doc.source, node, props, allowed, { present: true });
            const kept: Props = {};
            for (const [k, v] of Object.entries(r.held)) {
              const bound = bindingOf(own(node.props, k));
              if (bound !== undefined && own(s.doc.state, bound)) s.set(bound, v);
              else kept[k] = v;
            }
            if (Object.keys(kept).length) setHeld((h) => ({ ...h, ...kept }));
          }
        : undefined,
    [on],
  );
  const shown = useMemo(() => (on && held ? { ...node, props: { ...node.props, ...held } } : node), [on, held, node]);
  return [shown, update];
}

function Placed({ node, doc }: { node: BlockNode; doc: Doc }): ReactNode {
  const context = useWidgetContext();
  const staging = useContext(Staging);
  const s = useScope();
  const extra = s.docs.views.blocks;
  const refs = s.data?.refs;
  const present = staging === 'present' || context?.mode === 'present';
  const [shown, hold] = useHeld(s, node, present);
  const props = useMemo(
    () => propsOf(shown, s.values, extra, refs),
    [shown, s.values, extra, refs],
  );
  const saved = useUpdate(s, node, doc);
  const update = present ? hold : staging === 'still' ? undefined : saved;
  const over = useContext(Overlaid);
  if (node.broken) {
    const why = doc.problems.find(
      (p) => p.start >= node.start && p.end <= node.end,
    );
    return <Problem>{why?.message ?? `${node.name} can't be read.`}</Problem>;
  }
  const body = node.children.length ? (
    <Nodes
      nodes={node.children}
      doc={doc}
    />
  ) : null;
  const view = isCore(node.name)
    ? coreView(node.name)
    : extra && own(extra, node.name)?.render;
  const from = view ? undefined : imported(s, node.name);
  if (staging === 'still' && (from || node.name === 'Embed')) {
    const of = from ?? (str(own(props, 'of')) || node.label || '');
    const file = of ? s.docs.locate(s.path, of, 'embed')?.file : undefined;
    if (file && viewFor(s.docs, file)?.live)
      return (
        <div className="embed st-still">
          {body ?? <span>{titleOf(file)}</span>}
        </div>
      );
  }
  if (from)
    return seat(
      s,
      node,
      node.id,
      context,
      <Imported
        of={from}
        block={node}
        props={props}
        scope={s}
        doc={doc}
        update={update}
      >
        {body}
      </Imported>,
    );
  if (!view)
    return body && defOf(node.name, extra)?.body !== 'none' ? (
      body
    ) : (
      <Problem>
        <span>There's no block called {node.name}.</span>
        <pre>{sourceOf(doc, node).trim()}</pre>
      </Problem>
    );
  const inner = createElement(view as (p: Inner) => ReactNode, {
    block: node,
    props,
    children: body,
    scope: s,
    doc,
    update,
  });
  const drawn =
    node.name === 'Embed' ? seat(s, node, node.id, context, inner) : inner;
  const o = over && node.id !== undefined && own(over, node.id);
  return o ? (
    <Marked
      o={o}
      id={node.id}
    >
      <Overlaid.Provider value={null}>{drawn}</Overlaid.Provider>
    </Marked>
  ) : (
    drawn
  );
}

/** Draws one block that stands outside a document, as on a whiteboard. */
export function BlockContent({
  block,
  update,
  id,
}: {
  block: Block;
  update?: Update;
  /** Marks a placement in a file, which resolves imports and bound refs. */
  id?: string;
}): ReactNode {
  const s = useScope();
  const context = useWidgetContext();
  const extra = s.docs.views.blocks;
  const doc = useMemo(
    () => (block.body ? s.docs.read(block.body) : s.doc),
    [block.body, s.docs, s.doc],
  );
  const node: BlockNode = {
    ...block,
    type: 'block',
    form: block.body === undefined ? 'leaf' : 'container',
    children: block.body ? doc.children : [],
    start: 0,
    end: 0,
  };
  const view = isCore(block.name)
    ? coreView(block.name)
    : extra && own(extra, block.name)?.render;
  const body = node.children.length ? (
    <Nodes
      nodes={node.children}
      doc={doc}
    />
  ) : null;
  const placed = id !== undefined;
  const from = view || !placed ? undefined : imported(s, block.name);
  if (!view && !from)
    return body ?? <Problem>There's no block called {block.name}.</Problem>;
  const given = {
    block: node,
    props: propsOf(block, s.values, extra, placed ? s.data?.refs : undefined),
    children: body,
    scope: s,
    doc,
    update,
  };
  const drawn = from
    ? createElement(Imported, { ...given, of: from })
    : createElement(view as (p: Inner) => ReactNode, given);
  return (
    <Guard fallback={<Problem>{block.name} couldn't be shown.</Problem>}>
      {placed && (from || block.name === 'Embed')
        ? seat(s, block, id, context, drawn)
        : drawn}
    </Guard>
  );
}

interface Inner extends BlockProps {
  block: BlockNode;
  doc: Doc;
}

function shown(props: Props, scope: Scope): string {
  const name = namedBy(own(props, 'name')) ?? '';
  return (
    readable(scope, name) ??
    format(lookup(scope.values, name), own(props, 'format') ?? 'text')
  );
}

const filled = (text: string, s: Scope): string =>
  text.includes('{{')
    ? fill(
        text.replace(
          /\{\{\s*\$?(\w+)\s*\}\}/gu,
          (all, name: string) => readable(s, name) ?? all,
        ),
        s.values,
      )
    : text;

function Var({ props, scope }: { props: Props; scope: Scope }): ReactNode {
  const text = shown(props, scope);
  return <span className="doc-var">{text}</span>;
}

export const toneOf = (v: Json | undefined): string =>
  ['good', 'warn', 'bad'].includes(str(v)) ? str(v) : 'info';

export function CalloutHead({ props }: { props: Props }): ReactNode {
  const title = str(own(props, 'title'));
  const badge = str(own(props, 'badge'));
  return title || badge ? (
    <header className="k-callout-head">
      <b>{title}</b>
      {badge && <span className="k-pill">{badge}</span>}
    </header>
  ) : null;
}

const CORE: Record<string, (v: Inner) => ReactNode> = {
  Metrics: ({ props }) => (
    <div className="k-metrics">
      {figuresOf(props).map((x, i) => (
        <div key={i}>
          <span>{str(own(x, 'label'))}</span>
          <b>{str(own(x, 'value'))}</b>
          {own(x, 'note') != null && <small>{str(x['note'])}</small>}
        </div>
      ))}
    </div>
  ),
  Bars: ({ props }) => {
    const list = figuresOf(props);
    const n = (x: Props): number => toNumber(own(x, 'value')) ?? 0;
    const max = Math.max(...list.map(n), 1e-9);
    return (
      <div className="k-card k-bars">
        {list.map((x, i) => (
          <div key={i}>
            <span>{str(own(x, 'label'))}</span>
            <i>
              <i style={{ width: `${Math.max(0, (n(x) / max) * 100)}%` }} />
            </i>
            <b>
              {str(own(x, 'value'))}
              {str(props['unit'])}
            </b>
          </div>
        ))}
      </div>
    );
  },
  Callout: ({ block, props, children }) => (
    <aside className={`k-card k-callout k-${toneOf(props['tone'])}`}>
      <CalloutHead props={props} />
      {children ?? (block.label && <p>{block.label}</p>)}
    </aside>
  ),
  Embed: ({ block, props, children, update, scope }) => {
    const { of, ...inputs } = props;
    const written = own(block.props, 'of');
    if (scope.data && refBinding(written)) {
      const at = grantedPath(scope.data, of);
      if (at === undefined)
        return scope.data.waiting ? null : (
          children ?? (
            <Problem>{`${str(written)} doesn't lead to a file here.`}</Problem>
          )
        );
      return (
        <Embed
          of={str(of)}
          at={at}
          inputs={inputs}
          fallback={children}
        />
      );
    }
    return (
      <Embed
        update={update}
        of={str(of) || block.label || ''}
        inputs={inputs}
        fallback={children}
      />
    );
  },
  Table: ({ props, scope }) => {
    const { columns, rows } = tableOf(props);
    if (!rows.length)
      return <Muted>{scope.data?.waiting ? 'Loading…' : 'No rows.'}</Muted>;
    const data = own(props, 'data');
    const paths =
      scope.data && Array.isArray(data)
        ? data.slice(0, rows.length).map((r) => recordPath(scope.data, r))
        : [];
    const named = paths.length ? columns.indexOf('title') : -1;
    return (
      <div className="doc-table">
        <table>
          {columns.length > 0 && (
            <thead>
              <tr>
                {columns.map((c, i) => (
                  <th key={i}>{c}</th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                {r.map((v, j) => (
                  <td key={j}>
                    {j === named && paths[i] ? (
                      <FileLink path={paths[i]!}>{cell(v)}</FileLink>
                    ) : (
                      cell(v)
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  },
  When: ({ block, props, scope, children }) => {
    if (isShown(block, scope.values))
      return <div className="doc-flow">{children}</div>;
    if (!scope.editing) return null;
    const name = str(own(block.props, 'bind') ?? own(block.props, 'value'));
    return (
      <p className="k-hidden">
        Shown when {name.replace(/^\$/u, '')}
        {props['is'] !== undefined ? ` is ${str(props['is'])}` : ''}
      </p>
    );
  },
  Each: ({ block, scope, doc }) =>
    Object.hasOwn(scope.values, 'item') ? (
      <Problem>Each can't hold another Each.</Problem>
    ) : (
      <div className="doc-flow">
        {eachItems(block, scope.values).map((item, i) => (
          <ScopeContext.Provider
            key={i}
            value={{
              ...scope,
              values: { ...scope.values, item },
              itemBound: isBound(scope, own(block.props, 'items') ?? null),
            }}
          >
            <Nodes
              nodes={block.children ?? []}
              doc={doc}
            />
          </ScopeContext.Provider>
        ))}
      </div>
    ),
  ...CONTROL_VIEWS,
  var: ({ props, scope }) => <p className="doc-var">{shown(props, scope)}</p>,
  notes: ({ scope, children }) =>
    scope.editing ? (
      <aside className="k-notes doc-flow">
        <b>Speaker notes</b>
        {children}
      </aside>
    ) : null,
};

/** Whether this host can draw a block. */
export const knows = (
  name: string,
  extra?: Record<string, BlockView>,
): boolean =>
  Object.hasOwn(CORE, name) ||
  Object.hasOwn(BUILTIN_BLOCKS, name) ||
  Boolean(extra && own(extra, name));

/** One piece of source inside the editor. */
export function Piece({ source }: { source: string }): ReactNode {
  const { views, read } = useDocs();
  const doc = read(source);
  const gone = hiddenIn(doc.children, doc, views.hide);
  if (doc.children.length && gone.size === doc.children.length)
    return <p className="k-hidden">{views.hiddenNote ?? 'Hidden content'}</p>;
  return (
    <div className="doc-flow">
      <Guard fallback={<Problem>This block couldn't be shown.</Problem>}>
        <Nodes
          nodes={doc.children}
          doc={doc}
        />
      </Guard>
    </div>
  );
}

// ---- Documents ----

/** What a host adds around one section or whiteboard element. */
export interface Overlay {
  /** A `#rrggbb` color that marks it. */
  color?: string;
  /** Drawn at its start. */
  mark?: ReactNode;
  /** Drawn after it and everything nested in it. */
  after?: ReactNode;
}
export type Overlays = Record<string, Overlay>;

export const colorOf = (c: string | undefined): string | undefined =>
  c === undefined ? undefined : /^#[0-9a-f]{6}$/iu.test(c) ? c : '#2068a7';

export interface DocumentProps extends ScopeProps {
  /** Leaves out a leading `#` heading with this text. */
  title?: string;
  /** The section to scroll to. */
  section?: string;
  /** Keyed by section id or block id. */
  overlays?: Overlays;
  /** Cover top-level content by its place in the source. */
  marks?: Mark[];
  /** Drawn before the content. */
  before?: ReactNode;
  className?: string;
}

/** A whole document, read-only. */
export function Document(props: DocumentProps): ReactNode {
  const { doc, path, within, editing, values, onValue, writer } =
    props as DocumentProps & ScopeProps;
  return (
    <Scoped {...{ doc, path, within, editing, values, onValue, writer }}>
      {(d) => (
        <DocumentBody
          {...props}
          doc={d}
        />
      )}
    </Scoped>
  );
}

function DocumentBody({
  title,
  section,
  overlays = {},
  marks,
  before,
  className = '',
  ...rest
}: DocumentProps & { doc: Doc }): ReactNode {
  const docs = useDocs();
  const { data } = useScope();
  const { doc } = rest;
  const { hide, footer } = docs.views;
  const groups = useMemo(() => {
    const { at } = outlineOf(doc);
    const out: { id: string; depth: number; nodes: Node[] }[] = [
      { id: '', depth: 0, nodes: [] },
    ];
    for (const n of partOf(doc, { title }, hide)) {
      if (isNote(n)) continue;
      const s = at.get(n);
      if (s && s.depth > 1) out.push({ id: s.id, depth: s.depth, nodes: [n] });
      else out.at(-1)!.nodes.push(n);
    }
    return out;
  }, [doc, title, hide]);
  const ends = new Map<number, string[]>();
  groups.forEach((g, from) => {
    if (!g.id || !own(overlays, g.id)?.after) return;
    let to = from;
    while (groups[to + 1] && groups[to + 1]!.depth > g.depth) to++;
    ends.set(to, [...(ends.get(to) ?? []), g.id]);
  });
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!section) return;
    const find = (id: string): Element | null | undefined =>
      box.current?.querySelector(
        `[data-section="${CSS.escape(id)}"], [data-block="${CSS.escape(id)}"]`,
      );
    const home = groups.find((g) =>
      blocksOf(g.nodes).some((b) => b.id === section),
    );
    (find(section) ?? (home?.id ? find(home.id) : null))?.scrollIntoView({
      block: 'start',
    });
  }, [section]);
  return (
    <div
      className={`docs prose doc-view ${className}`.trim()}
      ref={box}
    >
      <Overlaid.Provider value={overlays}>
        {before}
        <DataProblems data={data} />
        {groups.map((g, i) => {
          const inner = marks?.length ? (
            <Passages
              nodes={g.nodes}
              marks={marks}
              until={groups[i + 1]?.nodes[0]?.start ?? Infinity}
              from={i ? g.nodes[0]!.start : 0}
            />
          ) : (
            <Nodes nodes={g.nodes} />
          );
          if (!g.id) return <Fragment key={i}>{inner}</Fragment>;
          const o = own(overlays, g.id);
          const color = colorOf(o?.color);
          return (
            <Fragment key={i}>
              <section
                data-section={g.id}
                className={`doc-flow${color ? ' doc-live' : ''}`}
                style={color ? ({ '--c': color } as CSSProperties) : undefined}
              >
                {o?.mark && <div className="live-mark">{o.mark}</div>}
                {inner}
              </section>
              {ends.get(i)?.map((id) => (
                <div
                  key={id}
                  className="doc-slot"
                >
                  {overlays[id]!.after}
                </div>
              ))}
            </Fragment>
          );
        })}
        {footer?.(doc, rest.path ?? '')}
      </Overlaid.Provider>
    </div>
  );
}

function Marked({
  o,
  id,
  children,
}: {
  o: Overlay & Partial<Mark>;
  id?: string;
  children?: ReactNode;
}): ReactNode {
  const color = colorOf(o.color);
  return (
    <>
      {o.before && <div className="doc-slot">{o.before}</div>}
      {children && (
        <div
          data-block={id}
          className={`doc-flow doc-mark${color ? ' doc-live' : ''}${o.className ? ` ${o.className}` : ''}`}
          style={color ? ({ '--c': color } as CSSProperties) : undefined}
        >
          {o.mark && <div className="live-mark">{o.mark}</div>}
          {children}
        </div>
      )}
      {o.after && <div className="doc-slot">{o.after}</div>}
    </>
  );
}

/** Draws nodes with the marks that cover them. */
function Passages({
  nodes,
  marks,
  from,
  until,
}: {
  nodes: Node[];
  marks: Mark[];
  from: number;
  until: number;
}): ReactNode {
  const out: ReactNode[] = [];
  const here = marks
    .filter((m) => m.start >= from && m.start < until)
    .sort((a, b) => a.start - b.start);
  let plain: Node[] = [];
  const flush = (): void => {
    if (plain.length)
      out.push(
        <Nodes
          key={out.length}
          nodes={plain}
        />,
      );
    plain = [];
  };
  const put = (m: Mark, covered: Node[]): void => {
    flush();
    out.push(
      <Marked
        key={out.length}
        o={m}
      >
        {covered.length ? <Nodes nodes={covered} /> : undefined}
      </Marked>,
    );
  };
  let i = 0;
  for (const m of here) {
    while (i < nodes.length && nodes[i]!.end <= m.start)
      plain.push(nodes[i++]!);
    const covered: Node[] = [];
    while (i < nodes.length && m.end > m.start && nodes[i]!.start < m.end)
      covered.push(nodes[i++]!);
    put(m, covered);
  }
  plain.push(...nodes.slice(i));
  flush();
  return out;
}
