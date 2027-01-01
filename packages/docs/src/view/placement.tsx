// One way to place a block in any type of file.
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { readEditable, routeIn } from '../editable.js';
import type { Version } from '../host.js';
import { own, type Props } from '../json.js';
import type { Block } from '../parse.js';
import { adapterFor, readFile } from '../typed/index.js';
import type { Update } from './context.js';
import { DataProblems } from './data.js';
import { Muted, Problem } from './parts.js';
import { ContextScope, Layer, useWidgetContext, type WidgetContext } from './placed.js';
import { BlockContent, Nodes } from './render.js';
import { Holding, useScope, type ScopeProps } from './scope.js';

export interface FileScopeProps extends Omit<ScopeProps, 'doc' | 'path'> {
  path: string;
  source: string | Version;
}

/** Holds the variables and data of any typed file. */
export function FileScope({ source, children, ...rest }: FileScopeProps & { children: ReactNode }): ReactNode {
  return (
    <Holding
      {...rest}
      doc={source}
      typed
    >
      {children}
    </Holding>
  );
}

export interface PlacedProps {
  block: Block;
  /** The placement's stable id. Without one its props can't be saved. */
  id?: string;
  context?: Partial<WidgetContext>;
  layer?: HTMLElement;
}

const NONE: Partial<WidgetContext> = {};

/** A block placed in the surrounding file. */
export function Placed({ block, id, context = NONE, layer }: PlacedProps): ReactNode {
  const s = useScope();
  const outer = useWidgetContext();
  const at = id ?? block.id ?? '';
  const present = (context.mode ?? outer?.mode) === 'present';
  const [held, setHeld] = useState<Props>({});
  const latest = useRef(s);
  latest.current = s;
  const can = Boolean(at) && (present || Boolean(s.writer));
  const update = useMemo<Update | undefined>(
    () =>
      can
        ? async (props, editable) => {
            const allowed = readEditable(editable);
            if (!allowed) throw new Error("This widget's editable declaration can't be used");
            const now = latest.current;
            const source = now.file?.source ?? now.doc.source;
            const r = routeIn(now.path, source, at, props, allowed, { present });
            if (Object.keys(r.held).length) setHeld((h) => ({ ...h, ...r.held }));
            for (const [k, v] of Object.entries(r.visit)) now.set(k, v);
            if (r.source !== source && now.writer)
              await now.writer.write((t) => routeIn(now.path, t, at, props, allowed).source);
          }
        : undefined,
    [can, at, present],
  );
  const shown = useMemo(
    () => (present && Object.keys(held).length ? { ...block, props: { ...block.props, ...held } } : block),
    [block, held, present],
  );
  return (
    <ContextScope value={context}>
      <Layer.Provider value={layer}>
        <BlockContent
          block={shown}
          id={at}
          update={update}
        />
      </Layer.Provider>
    </ContextScope>
  );
}

/** Any typed data file as plain tables, with its blocks below. */
export function TypedView({ path, source, hash, within }: { path: string; source: string | Version; hash?: string; within?: string[] }): ReactNode {
  const text = typeof source === 'string' ? source : source.text;
  const f = readFile(path, text);
  if (!f) return <Muted>This file can't be shown.</Muted>;
  return (
    <FileScope
      path={path}
      source={source}
      writer={false}
      within={within}
    >
      <Generic hash={hash} />
    </FileScope>
  );
}

function Generic({ hash }: { hash?: string }): ReactNode {
  const s = useScope();
  const f = s.file!;
  const a = adapterFor(f);
  const doc = useMemo(() => {
    const body = a.plain(f, hash ?? '').replace(hash ? /^$/u : /^# .*\n+/u, '');
    return s.docs.read(body);
  }, [a, f, hash, s.docs]);
  const blocks = useMemo(() => a.blocks(f).filter((b) => !hash || b.id === hash || b.at === hash), [a, f, hash]);
  if (hash && a.read(f, hash) === undefined && own(f.content, hash) === undefined && !a.evaluates?.(f))
    return <Problem>There's nothing called {hash} here.</Problem>;
  return (
    <div className="docs doc-flow docs-typed">
      <DataProblems data={s.data} />
      {doc.children.length ? <Nodes nodes={doc.children} doc={doc} /> : <Muted>Nothing here yet.</Muted>}
      {blocks.map((b, i) => (
        <Placed
          key={b.id || i}
          block={b.block}
          id={b.id}
        />
      ))}
    </div>
  );
}
