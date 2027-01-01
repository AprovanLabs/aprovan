// Prepares what a defined widget receives where it is placed.
import { useContext, useEffect, useMemo, useState, type ReactNode, type RefObject } from 'react';
import { writableOf, type Editable } from '../editable.js';
import type { Props } from '../json.js';
import { useDocs, type FileProps } from '../view/context.js';
import { LIGHT, type WidgetContext } from '../view/placed.js';
import { BlockContent, Nodes } from '../view/render.js';
import { DocScope, ScopeContext } from '../view/scope.js';
import { editableOf, fallbackOf, prepareInputs, type Fallback, type WidgetDef } from '../widgetdef/index.js';

export interface Seat {
  /** Inputs for the frame: prepared, with outputs and `__widget`. */
  inputs: Props;
  /** Prepared inputs and outputs, without context. */
  values: Props;
  problems: string[];
  /** True while data or outputs are on their way. */
  waiting: boolean;
  editable?: Editable;
  context: WidgetContext;
  /** What stands in for the widget when it can't run. */
  fallback: ReactNode;
}

const NONE: Props = {};

/** Draws a fallback, inside the surrounding document when there is one. */
export function WidgetFallback({ fallback, padded }: { fallback: Fallback | undefined; padded?: boolean }): ReactNode {
  const s = useContext(ScopeContext);
  const docs = useDocs();
  if (!fallback) return null;
  const drawn = (
    <div className={`docs doc-flow docs-widget-fallback${padded ? ' padded' : ''}`}>
      {'body' in fallback ? <Nodes nodes={docs.read(fallback.body).children} /> : <BlockContent block={fallback.block} />}
    </div>
  );
  return s ? drawn : <DocScope doc="">{drawn}</DocScope>;
}

/**
 * Everything a host needs to show a defined widget in one placement.
 * Without a definition, inputs pass through unchanged.
 */
export function useSeat(
  p: Pick<FileProps, 'inputs' | 'update' | 'place' | 'context' | 'outputs' | 'fallback' | 'block' | 'wantOutputs' | 'bound'>,
  def: WidgetDef | undefined,
  o: { box?: RefObject<HTMLElement | null>; connected?: boolean; maxHeight?: number } = {},
): Seat {
  const s = useContext(ScopeContext);
  const given = p.inputs ?? NONE;
  const computes = Boolean(def && Object.keys(def.outputs).length);
  const { wantOutputs } = p;
  useEffect(() => {
    if (computes) wantOutputs?.();
  }, [computes, wantOutputs]);

  const [size, setSize] = useState({ w: 0, h: 0 });
  const on = Boolean(def);
  useEffect(() => {
    const el = o.box?.current;
    if (!on || !el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const w = Math.round(el.clientWidth);
      const h = Math.round(el.clientHeight);
      if (w) setSize((z) => (z.w === w && z.h === h ? z : { w, h }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [on, o.box]);

  const layout = p.context?.layout ?? (p.place === 'card' ? 'box' : 'flow');
  const prepared = useMemo(() => (def ? prepareInputs(def, given) : { inputs: given, problems: [] }), [def, given]);
  const editable = useMemo(() => (def ? editableOf(def) : undefined), [def]);
  const values = useMemo(
    () => (computes && p.outputs ? { ...prepared.inputs, ...p.outputs } : prepared.inputs),
    [computes, prepared, p.outputs],
  );
  const c = p.context ?? {};
  const mode = c.mode ?? (s?.editing ? 'edit' : 'view');
  const writable = writableOf(p.block ?? { props: {} }, Object.keys(editable ?? {}), {
    state: s?.doc.state ?? {},
    fixed: Object.keys(s?.data?.values ?? {}),
    can: Boolean(p.update) && !o.connected,
    present: mode === 'present',
  });
  const ctx: WidgetContext = {
    layout,
    width: c.width ?? (size.w || def?.size?.width || 640),
    ...(layout === 'box'
      ? { height: c.height ?? (size.h || def?.size?.height || 360) }
      : { maxHeight: c.maxHeight ?? o.maxHeight ?? 4000 }),
    mode,
    writable: c.writable ?? writable,
    theme: c.theme ?? LIGHT,
  };
  const key = JSON.stringify(ctx);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const context = useMemo(() => ctx, [key]);
  const inputs = useMemo(
    () =>
      def
        ? { ...values, __widget: { ...(context as unknown as Props), ...(o.connected ? { connected: true } : {}) } }
        : given,
    [def, values, context, given, o.connected],
  );
  const made = useMemo(
    () => (p.fallback || !def ? undefined : fallbackOf(p.block ?? {}, def, values)),
    [p.fallback, def, p.block, values],
  );
  const waiting =
    on &&
    ((Boolean(p.bound) && Boolean(s?.data?.waiting)) ||
      (computes && Boolean(wantOutputs) && Boolean(s?.path) && (!s?.data || s.data.waiting)));
  return {
    inputs,
    values,
    problems: prepared.problems,
    waiting,
    ...(editable ? { editable } : {}),
    context,
    fallback: p.fallback ?? (made ? <WidgetFallback fallback={made} padded={layout === 'flow'} /> : null),
  };
}
