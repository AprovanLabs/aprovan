// The blocks that change a variable, for the visit or in the file.
import { useId, type ReactNode } from 'react';
import { showValue, type Answer, type Value } from '../answer.js';
import { docAnswers } from '../answers.js';
import { own, type Json } from '../json.js';
import type { Block, Doc } from '../parse.js';
import {
  isVariableName,
  namedBy,
  toList,
  toNumber,
  toText as str,
  type Variable,
} from '../values.js';
import { AnswerControl, LongInput, type Question } from './answers.js';
import type { BlockProps } from './context.js';
import { Problem } from './parts.js';
import type { Scope } from './scope.js';

const asked = new WeakMap<Doc, Map<string, Answer>>();
export function answerIn(doc: Doc, name: string): Answer | undefined {
  let all = asked.get(doc);
  if (!all)
    asked.set(doc, (all = new Map(docAnswers(doc).map((a) => [a.name, a]))));
  return all.get(name);
}

/** A saved variable, or a list, as people read it. */
export function readable(scope: Scope, name: string): string | undefined {
  const spec = own(scope.doc.state, name);
  const v = own(scope.values, name);
  if (!spec || v === null || v === undefined) return undefined;
  if (!spec.saved && spec.type !== 'list') return undefined;
  if (spec.type === 'number' || spec.type === 'string') return undefined;
  return showValue(question(scope, name, spec).answer);
}

function question(scope: Scope, name: string, spec: Variable): Question {
  const saved = Boolean(spec.saved);
  const value = (own(scope.values, name) ?? null) as Value | null;
  const a = saved ? answerIn(scope.doc, name) : undefined;
  return {
    name,
    spec,
    saved,
    answer: {
      ...(a ?? {
        name,
        label: name,
        type: spec.type,
        options: (spec.values ?? []).map((o) => ({
          value: o,
          label: (spec.labels && own(spec.labels, o)) || o,
        })),
      }),
      value,
    },
    open: !saved || Boolean(scope.writer),
    set: (v, soon) => {
      if (saved) scope.set(name, v, { soon });
      else if (v !== null) scope.set(name, v);
      else if (spec.type === 'list') scope.set(name, []);
    },
    done: () => saved && scope.writer?.flush(),
  };
}

/** The variable a control changes. Undeclared ones last for the visit. */
function bound({ block, props, scope }: BlockProps, fallback: Json) {
  const name = namedBy(own(props, 'bind')) ?? '';
  if (!isVariableName(name)) return null;
  const spec: Partial<Variable> = own(scope.doc.state, name) ?? {};
  return {
    name,
    spec,
    label: str(own(props, 'label')) || block.label || '',
    value: own(scope.values, name) ?? fallback,
    set: (v: Json) => scope.set(name, v),
  };
}
const unbound = (b: Block): ReactNode => (
  <Problem>{`${b.name} needs bind="name".`}</Problem>
);

function Control({
  label,
  children,
}: {
  label: string;
  children: (id: string) => ReactNode;
}): ReactNode {
  const id = useId();
  return (
    <div className="doc-control">
      {label && <label htmlFor={id}>{label}</label>}
      {children(id)}
    </div>
  );
}

const PLAIN: Record<string, (v: BlockProps) => ReactNode> = {
  Choice: (v) => {
    const c = bound(v, '');
    if (!c) return unbound(v.block);
    const options = (
      c.spec.values?.length
        ? c.spec.values
        : toList(v.props['options'] ?? v.props['values'] ?? v.props['choices'])
    ).map(str);
    const label = (o: string): string =>
      (c.spec.labels && own(c.spec.labels, o)) ?? o;
    if (!options.length)
      return <Problem>Choice needs options to choose from.</Problem>;
    if (options.length > 5)
      return (
        <Control label={c.label}>
          {(id) => (
            <select
              id={id}
              aria-label={c.label || c.name}
              value={str(c.value)}
              onChange={(e) => c.set(e.target.value)}
            >
              {options.map((o) => (
                <option
                  key={o}
                  value={o}
                >
                  {label(o)}
                </option>
              ))}
            </select>
          )}
        </Control>
      );
    return (
      <div
        className="doc-control"
        role="group"
        aria-label={c.label || 'Choice'}
      >
        {c.label && <span className="doc-control-label">{c.label}</span>}
        <div className="doc-choices">
          {options.map((o) => (
            <button
              key={o}
              type="button"
              aria-pressed={o === str(c.value)}
              onClick={() => c.set(o)}
            >
              {label(o)}
            </button>
          ))}
        </div>
      </div>
    );
  },
  Toggle: (v) => {
    const c = bound(v, false);
    if (!c) return unbound(v.block);
    return (
      <label className="doc-control doc-toggle">
        <input
          type="checkbox"
          checked={c.value === true || c.value === 'true'}
          onChange={(e) => c.set(e.target.checked)}
        />
        {c.label || c.name}
      </label>
    );
  },
  Slider: (v) => {
    const c = bound(v, toNumber(v.props['min']) ?? 0);
    if (!c) return unbound(v.block);
    const value = toNumber(c.value) ?? 0;
    return (
      <Control label={c.label}>
        {(id) => (
          <>
            <input
              id={id}
              type="range"
              aria-label={c.label || c.name}
              min={toNumber(v.props['min']) ?? c.spec.min ?? 0}
              max={toNumber(v.props['max']) ?? c.spec.max ?? 100}
              step={toNumber(v.props['step']) ?? c.spec.step ?? 1}
              value={value}
              onChange={(e) => c.set(Number(e.target.value))}
            />
            <output htmlFor={id}>{value}</output>
          </>
        )}
      </Control>
    );
  },
  Input: (v) => {
    const c = bound(v, '');
    if (!c) return unbound(v.block);
    const numeric = c.spec.type === 'number';
    if (!numeric && v.props['multiline'] === true)
      return (
        <LongInput
          label={c.label}
          name={c.name}
          placeholder={str(v.props['placeholder'])}
          value={str(c.value)}
          set={c.set}
        />
      );
    return (
      <Control label={c.label}>
        {(id) => (
          <input
            id={id}
            type={numeric ? 'number' : 'text'}
            aria-label={c.label || c.name}
            placeholder={str(v.props['placeholder']) || undefined}
            value={str(c.value)}
            onChange={(e) =>
              c.set(numeric ? Number(e.target.value) : e.target.value)
            }
          />
        )}
      </Control>
    );
  },
};

function Any(v: BlockProps): ReactNode {
  const { block, props, scope } = v;
  const name = namedBy(own(props, 'bind')) ?? '';
  const spec = own(scope.doc.state, name);
  if (
    isVariableName(name) &&
    (spec?.saved || spec?.type === 'list' || block.name === 'Option')
  )
    return (
      <AnswerControl
        kind={block.name}
        q={question(scope, name, spec ?? { type: 'string', default: '' })}
        props={props}
        label={str(own(props, 'label')) || block.label || ''}
      />
    );
  const plain = own(PLAIN, block.name);
  return plain ? plain(v) : unbound(block);
}

export const CONTROL_VIEWS: Record<string, (v: BlockProps) => ReactNode> = {
  Choice: Any,
  Option: Any,
  Toggle: Any,
  Slider: Any,
  Input: Any,
};
