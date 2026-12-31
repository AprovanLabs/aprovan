// Controls that answer a question in a document.
import { MAX_TEXT, showValue, type Answer, type Value } from '../answer.js';
import { Check } from 'lucide-react';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { misfit, type Variable } from '../values.js';
import { Problem } from './parts.js';

export interface Question {
  name: string;
  spec: Variable;
  answer: Answer;
  /** Whether the answer is kept in the file. */
  saved: boolean;
  /** Whether this view can change it. */
  open: boolean;
  set: (v: Value | null, soon?: boolean) => void;
  done: () => void;
}

export interface ControlProps {
  kind: string;
  q: Question;
  props: Record<string, unknown>;
  /** The label written on this control. */
  label: string;
}

const str = (v: unknown): string =>
  v === null || v === undefined || typeof v === 'object' ? '' : String(v);
const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};
const flag = (props: Record<string, unknown>, k: string): boolean =>
  k in props && props[k] !== false && props[k] !== 'false' && props[k] != null;

const holds = (v: Value | null | undefined, o: string): boolean =>
  Array.isArray(v)
    ? v.includes(o)
    : v !== null && v !== undefined && String(v) === o;

/** The value after picking `o`, or unpicking it. */
function picked(q: Question, o: string): Value | null {
  const v = q.answer.value;
  if (q.spec.type === 'list') {
    const now = Array.isArray(v) ? v : [];
    const next = now.includes(o) ? now.filter((x) => x !== o) : [...now, o];
    return next.length || !q.saved ? next : null;
  }
  if (holds(v, o)) return null;
  if (q.spec.type === 'number') return Number(o);
  if (q.spec.type === 'boolean') return o === 'true';
  return o;
}

export const Recommended = (): ReactNode => (
  <span className="answer-rec">Recommended</span>
);

/** The round or square mark of an option. */
export const Mark = ({ many }: { many?: boolean }): ReactNode => (
  <span
    className={`answer-mark${many ? ' many' : ''}`}
    aria-hidden
  >
    {many && (
      <Check
        size={10}
        strokeWidth={3}
      />
    )}
  </span>
);

function Frame({
  q,
  label,
  id,
  children,
}: {
  q: Question;
  label: string;
  id?: string;
  children: ReactNode;
}): ReactNode {
  const head = useId();
  const name = label || q.spec.label || '';
  const given = q.answer.value !== null;
  return (
    <div
      className={`answer${q.open ? '' : ' fixed'}`}
      role="group"
      aria-labelledby={name ? head : undefined}
      aria-label={name ? undefined : q.answer.label}
      data-answer={q.name}
      data-state={q.saved ? (given ? 'answered' : 'open') : undefined}
    >
      {(name || q.saved) && (
        <div className="answer-head">
          {name &&
            (id ? (
              <label
                id={head}
                htmlFor={id}
              >
                {name}
              </label>
            ) : (
              <span id={head}>{name}</span>
            ))}
          {q.saved &&
            (!given ? (
              <span className="answer-state">Unanswered</span>
            ) : (
              q.open && (
                <button
                  type="button"
                  className="answer-clear"
                  aria-label={`Clear ${name || q.answer.label}`}
                  onClick={() => q.set(null)}
                >
                  Clear
                </button>
              )
            ))}
        </div>
      )}
      {children}
    </div>
  );
}

/** A recommendation that can be taken as it is. */
function Hint({
  q,
  take,
}: {
  q: Question;
  take?: (v: Value) => void;
}): ReactNode {
  const r = q.answer.recommended;
  if (r === undefined || r === '' || q.answer.value !== null) return null;
  const text = showValue(q.answer, r);
  return (
    <div className="answer-hint">
      Recommended:{' '}
      {q.open ? (
        <button
          type="button"
          title="Use this answer"
          onClick={() => (take ? take(r) : q.set(r))}
        >
          {text}
        </button>
      ) : (
        text
      )}
    </div>
  );
}

function Choice({
  q,
  label,
  options,
}: {
  q: Question;
  label: string;
  options: { value: string; label: string }[];
}): ReactNode {
  if (!options.length)
    return <Problem>Choice needs options to choose from.</Problem>;
  const many = q.spec.type === 'list';
  const rows = many || options.length > 6;
  return (
    <Frame
      q={q}
      label={label}
    >
      <div className={rows ? 'answer-rows' : 'answer-set'}>
        {options.map((o) => {
          const on = holds(q.answer.value, o.value);
          const rec = holds(q.answer.recommended, o.value);
          return rows ? (
            <label
              key={o.value}
              className={`answer-row${on ? ' on' : ''}`}
            >
              <input
                type={many ? 'checkbox' : 'radio'}
                checked={on}
                disabled={!q.open}
                onChange={() => q.set(picked(q, o.value))}
              />
              <span>{o.label}</span>
              {rec && <Recommended />}
            </label>
          ) : (
            <button
              key={o.value}
              type="button"
              aria-pressed={on}
              disabled={!q.open}
              onClick={() => !on && q.set(picked(q, o.value))}
            >
              {o.label}
              {rec && <Recommended />}
            </button>
          );
        })}
      </div>
    </Frame>
  );
}

function Option({ q, props, label }: ControlProps): ReactNode {
  const o = str(props.value);
  if (!('value' in props) || props.value === undefined)
    return <Problem>Option needs value="…".</Problem>;
  const many = q.spec.type === 'list';
  const why = q.spec.values
    ? misfit(q.spec, many ? [o] : o)
    : q.spec.type === 'boolean' && o !== 'true' && o !== 'false'
      ? 'must be true or false'
      : q.spec.type === 'number'
        ? misfit(q.spec, num(o))
        : undefined;
  if (why) return <Problem>{`Option: ${why}.`}</Problem>;
  const on = holds(q.answer.value, o);
  const name = q.answer.options?.find((x) => x.value === o)?.label ?? o;
  return (
    <div
      className={`answer-option${q.open ? '' : ' fixed'}`}
      data-answer={q.name}
    >
      <button
        type="button"
        aria-pressed={on}
        aria-label={label ? undefined : `Choose ${name}`}
        title={on && q.open ? 'Clear this answer' : undefined}
        disabled={!q.open}
        onClick={() => q.set(picked(q, o))}
      >
        <Mark many={many} />
        {label || (on ? 'Chosen' : 'Choose')}
      </button>
      {holds(q.answer.recommended, o) && <Recommended />}
    </div>
  );
}

function Slider({ q, props, label }: ControlProps): ReactNode {
  const id = useId();
  const min = num(props.min) ?? q.spec.min ?? 0;
  const max = num(props.max) ?? q.spec.max ?? 100;
  const step = num(props.step) ?? q.spec.step ?? 1;
  const given = num(q.answer.value);
  const at = given ?? num(q.answer.recommended) ?? min;
  const set = (v: number): void => {
    if (v !== given) q.set(v, true);
  };
  return (
    <Frame
      q={q}
      label={label}
      id={id}
    >
      <div className={`answer-slide${given === undefined ? ' unset' : ''}`}>
        <input
          id={id}
          type="range"
          aria-label={label || q.answer.label}
          aria-valuetext={given === undefined ? 'Unanswered' : String(given)}
          min={min}
          max={max}
          step={step}
          value={at}
          disabled={!q.open}
          onChange={(e) => set(Number(e.target.value))}
          // Pressing where the thumb already rests answers too.
          onPointerUp={(e) => {
            if (given === undefined) set(Number(e.currentTarget.value));
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              set(at);
            }
          }}
          onBlur={q.done}
        />
        <output htmlFor={id}>{given ?? '—'}</output>
      </div>
      <Hint q={q} />
    </Frame>
  );
}

function Input({ q, props, label }: ControlProps): ReactNode {
  const id = useId();
  const numeric = q.spec.type === 'number';
  const long = !numeric && flag(props, 'multiline');
  const stored = str(q.answer.value);
  // What is being typed, which may not be an answer yet.
  const [draft, setDraft] = useState<string | null>(null);
  const [why, setWhy] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);
  const shown = draft ?? stored;
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [shown]);
  const latest = useRef(q);
  latest.current = q;
  useEffect(() => () => latest.current.done(), []);

  const type = (text: string): void => {
    setDraft(text);
    setWhy('');
    if (!text.trim()) return q.set(null, true);
    const v = numeric ? num(text) : text;
    const bad = misfit(q.spec, v);
    if (bad) return setWhy(`This ${bad}.`);
    q.set(v!, true);
  };
  const common = {
    id,
    'aria-label': label || q.answer.label,
    placeholder:
      str(props.placeholder) || (q.open ? 'Write an answer…' : 'Unanswered'),
    value: shown,
    readOnly: !q.open,
    onChange: (e: { target: { value: string } }) => type(e.target.value),
    onBlur: () => {
      setDraft(null);
      setWhy('');
      q.done();
    },
  };
  return (
    <Frame
      q={q}
      label={label}
      id={id}
    >
      {long ? (
        <textarea
          {...common}
          ref={area}
          rows={2}
          maxLength={MAX_TEXT}
        />
      ) : (
        <input
          {...common}
          type={numeric ? 'number' : 'text'}
          min={numeric ? q.spec.min : undefined}
          max={numeric ? q.spec.max : undefined}
          step={numeric ? (q.spec.step ?? 'any') : undefined}
          maxLength={numeric ? undefined : MAX_TEXT}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
      )}
      {why && (
        <div
          className="answer-why"
          role="alert"
        >
          {why}
        </div>
      )}
      <Hint q={q} />
    </Frame>
  );
}

const YES_NO = [
  { value: 'true', label: 'Yes' },
  { value: 'false', label: 'No' },
];

export function AnswerControl(c: ControlProps): ReactNode {
  const { kind, q, label } = c;
  const type = q.spec.type;
  if (kind === 'Option') return <Option {...c} />;
  if (type === 'enum' || type === 'list')
    return (
      <Choice
        q={q}
        label={label}
        options={q.answer.options ?? []}
      />
    );
  if (type === 'boolean')
    return (
      <Choice
        q={q}
        label={label || q.spec.label || q.name}
        options={YES_NO.map((o) => ({
          ...o,
          label: q.spec.labels?.[o.value] || o.label,
        }))}
      />
    );
  if (kind === 'Choice') {
    const options = (q.answer.options ?? []).filter(
      (o) => type !== 'number' || num(o.value) !== undefined,
    );
    return (
      <Choice
        q={q}
        label={label}
        options={options}
      />
    );
  }
  if (kind === 'Slider' && type === 'number') return <Slider {...c} />;
  return <Input {...c} />;
}

/** Several lines of text that last only for the visit. */
export function LongInput({
  label,
  name,
  placeholder,
  value,
  set,
}: {
  label: string;
  name: string;
  placeholder: string;
  value: string;
  set: (v: string) => void;
}): ReactNode {
  const id = useId();
  return (
    <div className="answer">
      {label && (
        <div className="answer-head">
          <label htmlFor={id}>{label}</label>
        </div>
      )}
      <textarea
        id={id}
        rows={3}
        aria-label={label || name}
        placeholder={placeholder || undefined}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </div>
  );
}
