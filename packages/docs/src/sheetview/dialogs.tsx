import { Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { isProps, type Json, type Props } from '../json.js';
import type { Block } from '../parse.js';
import { nameProblem, parseTarget, sameTab, targetText, type Sheet } from '../sheet/index.js';
import { isGlob, isSource } from '../sources.js';
import type { Port, WidgetDef } from '../widgetdef/index.js';
import { Dialog, Field } from './ui.js';

export function Ask({ title, label, value, hint, close, done }: { title: string; label: string; value: string; hint?: string; close(): void; done(v: string): string | void }): ReactNode {
  const [v, setV] = useState(value);
  return (
    <Dialog title={title} close={close} submit={() => done(v.trim())}>
      <Field label={label}>
        <input className="docs-field" autoFocus value={v} placeholder={hint} onChange={(e) => setV(e.target.value)} onFocus={(e) => e.target.select()} />
      </Field>
    </Dialog>
  );
}

export function Names({ sheet, here, editable, close, go, save }: { sheet: Sheet; here: string; editable: boolean; close(): void; go(ref: string): void; save(names: Record<string, string>): void }): ReactNode {
  const [names, setNames] = useState(sheet.names ?? {});
  const [name, setName] = useState('');
  const [ref, setRef] = useState(here);
  const add = (): string | void => {
    const n = name.trim();
    if (!n) return save(names);
    const why = nameProblem(n);
    if (why) return why;
    const to = parseTarget(ref.includes('!') ? ref : `${here.slice(0, here.lastIndexOf('!'))}!${ref}`);
    const tab = to && sheet.tabs.find((t) => sameTab(t.title, to.tab ?? ''));
    if (!to || !tab) return 'Point the name at a cell or range such as Sheet1!B2';
    save({ ...names, [n]: targetText(tab.title, to.range) });
  };
  return (
    <Dialog title="Named cells" close={close} submit={editable ? add : undefined}>
      <p className="docs-sm docs-mut">Use a name in formulas, or read it from other files as <code>#name</code>.</p>
      {Object.keys(names).length > 0 && (
        <ul className="sheet-names">
          {Object.entries(names).map(([n, r]) => (
            <li key={n}>
              <button type="button" className="docs-grow" onClick={() => (close(), go(r))}>
                <b>{n}</b> <span className="docs-mut">{r.replace(/\$/gu, '')}</span>
              </button>
              {editable && (
                <button type="button" className="docs-icon" aria-label={`Remove ${n}`} onClick={() => setNames(({ [n]: _, ...rest }) => rest)}>
                  <Trash2 size={14} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {editable && (
        <div className="docs-row">
          <Field label="Name">
            <input className="docs-field" autoFocus value={name} placeholder="total" onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Cells">
            <input className="docs-field" value={ref} onChange={(e) => setRef(e.target.value)} />
          </Field>
        </div>
      )}
    </Dialog>
  );
}

export function FromData({ close, done }: { close(): void; done(source: Json, fields: string[], title: string): string | void }): ReactNode {
  const [src, setSrc] = useState('');
  const [fields, setFields] = useState('');
  return (
    <Dialog
      title="Tab from data"
      action="Add tab"
      close={close}
      submit={() => {
        const s = src.trim();
        const source: Json = isGlob(s) || s.endsWith('/') ? { files: s } : s;
        if (!s || !isSource(source)) return 'Give a pattern such as tasks/*.md, or a file such as costs.yaml';
        const title = (s.startsWith('#') ? s.slice(1).split('.')[0]! : s.split('#')[0]!).replace(/[*]/gu, '').replace(/\.[^./]*$/u, '').split('/').filter(Boolean).pop() ?? 'Data';
        return done(source, fields.split(',').map((f) => f.trim()).filter(Boolean), title);
      }}
    >
      <p className="docs-sm docs-mut">The tab shows matching files or data and stays up to date. Its cells are read-only.</p>
      <Field label="Files or data">
        <input className="docs-field" autoFocus value={src} placeholder="tasks/*.md or costs.yaml" onChange={(e) => setSrc(e.target.value)} />
      </Field>
      <Field label="Fields (optional)">
        <input className="docs-field" value={fields} placeholder="title, meta.status" onChange={(e) => setFields(e.target.value)} />
      </Field>
    </Dialog>
  );
}

export type Kind = 'Chart' | 'Bars' | 'Metrics' | 'Table';

/** The block that shows a binding's records. */
export function blockFor(kind: Kind, bind: string, x: string, y: string, chart = 'bar', title = ''): Block {
  const items = `$${bind}`;
  if (kind === 'Table') return { name: 'Table', props: { data: items } };
  if (kind === 'Chart') return { name: 'Chart', props: { kind: chart, items, x, y, ...(title ? { title } : {}) } };
  return { name: kind, props: { items, label: x, value: y } };
}

export function Insert({ kind, fields, numeric, scope, close, done }: { kind: Kind; fields: string[]; numeric: string[]; scope: string; close(): void; done(x: string, y: string, chart: string, title: string): void }): ReactNode {
  const [y, setY] = useState(numeric[0] ?? fields[1] ?? fields[0] ?? '');
  const [x, setX] = useState(fields.find((f) => f !== y) ?? fields[0] ?? '');
  const [chart, setChart] = useState('bar');
  const [title, setTitle] = useState('');
  const pick = (v: string, set: (v: string) => void, all: string[]): ReactNode => (
    <select className="docs-field" value={v} onChange={(e) => set(e.target.value)}>
      {all.map((f) => (
        <option key={f}>{f}</option>
      ))}
    </select>
  );
  return (
    <Dialog title={`Add ${kind === 'Chart' ? 'a chart' : kind.toLowerCase()}`} action="Add" close={close} submit={() => done(x, y, chart, title.trim())}>
      <p className="docs-sm docs-mut">Shows {scope} and follows changes.</p>
      {kind === 'Chart' && (
        <>
          <Field label="Title">
            <input className="docs-field" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Kind">{pick(chart, setChart, ['bar', 'line', 'area'])}</Field>
        </>
      )}
      <Field label="Labels">{pick(x, setX, fields)}</Field>
      <Field label="Values">{pick(y, setY, fields)}</Field>
    </Dialog>
  );
}

/** Starting inputs for a widget: what it requires, bound to cells where that fits. */
export function startInputs(def: WidgetDef, cells: { table?: string; cell?: string }): Props {
  const out: Props = {};
  const example = def.examples[0] ?? {};
  for (const [k, port] of Object.entries(def.inputs)) {
    if (port.required !== true || port.default !== undefined) continue;
    const type: Port['type'] = Array.isArray(port.type) ? port.type[0] : port.type;
    const guess = Object.hasOwn(example, k) ? example[k] : port.enum?.[0];
    if (type === 'table' && cells.table) out[k] = `$${cells.table}`;
    else if ((type === 'number' || type === 'integer') && cells.cell) out[k] = `$${cells.cell}`;
    else out[k] = guess ?? (type === 'table' || type === 'array' ? [] : type === 'object' ? {} : type === 'boolean' ? false : type === 'number' || type === 'integer' ? (port.minimum ?? 0) : '');
  }
  return out;
}

export function EditWidget({ block, close, done, adding }: { block: Block; close(): void; done(b: Block): void; adding?: string }): ReactNode {
  const note = block.name === 'Callout';
  const [body, setBody] = useState(block.body ?? '');
  const [props, setProps] = useState(JSON.stringify(block.props, null, 2));
  return (
    <Dialog
      title={adding ? `Add ${adding}` : note ? 'Edit note' : 'Edit widget'}
      {...(adding ? { action: 'Add' } : {})}
      close={close}
      submit={() => {
        if (note) return done({ ...block, body });
        let p: unknown;
        try {
          p = JSON.parse(props || '{}');
        } catch {
          return "That isn't valid JSON";
        }
        if (!isProps(p)) return 'Inputs are a JSON object';
        done({ ...block, props: p as Props });
      }}
    >
      {note ? (
        <Field label="Text">
          <textarea className="docs-field" autoFocus rows={6} value={body} placeholder="Markdown. {{total}} shows a named cell." onChange={(e) => setBody(e.target.value)} />
        </Field>
      ) : (
        <Field label={`${block.name} inputs`}>
          <textarea className="docs-field mono" autoFocus rows={10} spellCheck={false} value={props} onChange={(e) => setProps(e.target.value)} />
          <small className="docs-mut">Write "$name" to pass a tab or named cell.</small>
        </Field>
      )}
    </Dialog>
  );
}
