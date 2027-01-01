import { Settings2, X } from 'lucide-react';
import { memo, useMemo, useState, type ReactNode } from 'react';
import { addr, parseAddr, type SheetWidget, type Spot } from '../sheet/index.js';
import { Titled, type WidgetContext } from '../view/placed.js';
import { Placed } from '../view/placement.js';
import { GUTTER, ROW, type Layout } from './grid.js';

const BAR = 26;

export function nameOfWidget(w: SheetWidget): string {
  const p = w.block.props;
  if (typeof p['title'] === 'string' && p['title']) return p['title'];
  if (w.block.label) return w.block.label;
  if (w.block.name === 'Embed' && typeof p['of'] === 'string') return p['of'].split('/').pop()!.replace(/\.[^.]*$/u, '');
  return w.block.name === 'Callout' ? 'Note' : w.block.name;
}

export const Float = memo(function Float({ w, layout, editable, onMove, onEdit, onRemove }: { w: SheetWidget; layout: Layout; editable: boolean; onMove(id: string, at: Spot): void; onEdit(id: string): void; onRemove(id: string): void }): ReactNode {
  const at = parseAddr(w.at.anchor) ?? { r: 0, c: 0 };
  const base = { x: layout.x(at.c), y: at.r * ROW, w: layout.x(at.c + w.at.cols) - layout.x(at.c), h: w.at.rows * ROW };
  const [now, setNow] = useState<typeof base>();
  const b = now ?? base;
  const context = useMemo<Partial<WidgetContext>>(() => ({ layout: 'box', width: base.w - 2, height: base.h - BAR - 2, mode: editable ? 'edit' : 'view' }), [base.w, base.h, editable]);

  const drag = (e: React.PointerEvent, size: boolean): void => {
    if (!editable || e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    const [x0, y0] = [e.clientX, e.clientY];
    let cur = base;
    const move = (m: PointerEvent): void => {
      const [dx, dy] = [m.clientX - x0, m.clientY - y0];
      cur = size ? { ...base, w: Math.max(120, base.w + dx), h: Math.max(ROW * 3, base.h + dy) } : { ...base, x: Math.max(0, base.x + dx), y: Math.max(0, base.y + dy) };
      setNow(cur);
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setNow(undefined);
      if (cur === base) return;
      const near = (x: number): number => {
        const c = layout.col(x);
        return x - layout.x(c) > (layout.x(c + 1) - layout.x(c)) / 2 ? c + 1 : c;
      };
      onMove(
        w.id,
        size
          ? { ...w.at, cols: Math.max(1, Math.min(200, near(cur.x + cur.w) - at.c)), rows: Math.max(2, Math.min(500, Math.round(cur.h / ROW))) }
          : { ...w.at, anchor: addr(Math.round(cur.y / ROW), near(cur.x)) },
      );
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const name = nameOfWidget(w);
  return (
    <section className={`sheet-float${now ? ' moving' : ''}${editable ? ' movable' : ''}`} aria-label={name} data-widget={w.id} style={{ left: GUTTER + b.x, top: b.y, width: b.w, height: b.h }}>
      <header onPointerDown={(e) => drag(e, false)} onDoubleClick={() => editable && onEdit(w.id)}>
        <span className="docs-trunc docs-grow">{w.block.name === 'Callout' && w.block.props['title'] ? '' : name}</span>
        {editable && (
          <>
            <button type="button" aria-label={`Edit ${name}`} title="Edit" onClick={() => onEdit(w.id)}>
              <Settings2 size={13} />
            </button>
            <button type="button" aria-label={`Remove ${name}`} title="Remove" onClick={() => onRemove(w.id)}>
              <X size={13} />
            </button>
          </>
        )}
      </header>
      <div className="sheet-float-body doc-flow">
        <Titled.Provider value={w.block.name === 'Chart'}>
          <Placed block={w.block} id={w.id} context={context} />
        </Titled.Provider>
      </div>
      {editable && <div className="sheet-float-size" onPointerDown={(e) => drag(e, true)} />}
    </section>
  );
});
