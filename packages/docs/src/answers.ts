// Answers kept in a file: saved variables in a document and choices on a
// whiteboard.
import { type Answer, type AnswerOptions, type Value } from './answer.js';
import { CONTROLS, holds, propsOf } from './blocks.js';
import { boardAnswers, chooseOnBoard } from './board/choice.js';
import { editable, headOf } from './edit.js';
import { isMarkdown, kindOf, type FileKind } from './files.js';
import {
  DocError,
  equal,
  own,
  put,
  readProps,
  type Json,
  type Props,
} from './json.js';
import { eolOf } from './markdown.js';
import { patchNested } from './nested.js';
import { sections } from './outline.js';
import { adapterFor, typedData } from './typed/index.js';
import { shellOf, viaShell } from './typed/model.js';
import {
  isBlock,
  parse,
  type Block,
  type BlockNode,
  type Doc,
  type Node,
} from './parse.js';
import {
  defaults,
  fit,
  lookup,
  namedBy,
  toList,
  toText,
  type Variable,
} from './values.js';

export { MAX_TEXT, showValue } from './answer.js';
export type { Answer, AnswerOptions } from './answer.js';

export const kindFor = (o?: AnswerOptions): FileKind | undefined =>
  o?.path === undefined ? 'document' : kindOf(o.path);

/** The variable a control changes. */
export const boundBy = (b: Block): string | undefined =>
  own(CONTROLS, b.name) ? namedBy(own(b.props, 'bind')) : undefined;

const labelOf = (b: Block): string =>
  toText(own(b.props, 'label')).trim() || (b.label ?? '').trim();

/** The value an `Option` picks, as text. */
export const optionOf = (b: Block): string => toText(own(b.props, 'value'));

interface Asked {
  block: BlockNode;
  at?: string;
}

function asked(doc: Doc): Map<string, Asked[]> {
  const out = new Map<string, Asked[]>();
  const all = sections(doc);
  const visit = (nodes: Node[], outer?: string): void => {
    for (const n of nodes) {
      if (!isBlock(n)) {
        if (n.children) visit(n.children, outer);
        continue;
      }
      const name = n.broken ? undefined : boundBy(n);
      if (name !== undefined && own(doc.state, name)?.saved) {
        const at =
          n.id ?? outer ?? all.filter((s) => s.start <= n.start).at(-1)?.id;
        const list = out.get(name) ?? [];
        list.push({ block: n, ...(at !== undefined ? { at } : {}) });
        out.set(name, list);
      }
      visit(n.children, n.id ?? outer);
    }
  };
  visit(doc.children);
  return out;
}

function answerOf(
  name: string,
  v: Variable,
  where: Asked[],
  values: Props,
): Answer {
  const controls = where.map((w) => w.block);
  const compact = controls.filter((b) => b.name !== 'Option');
  const offered = new Map<string, string>();
  for (const b of controls) {
    if (b.name === 'Option') {
      const o = optionOf(b);
      if (!offered.get(o)) offered.set(o, labelOf(b));
    } else if (b.name === 'Choice' && !v.values)
      for (const o of toList(own(propsOf(b, values), 'options')).map(toText))
        if (!offered.has(o)) offered.set(o, '');
  }
  const choices = v.values ? [...new Set(v.values)] : [...offered.keys()];
  const at = where[0]?.at;
  return {
    name,
    label: v.label || compact.map(labelOf).find(Boolean) || name,
    type: v.type,
    value: v.value ?? null,
    ...(v.recommended !== undefined ? { recommended: v.recommended } : {}),
    ...(choices.length
      ? {
          options: choices.map((c) => ({
            value: c,
            label: (v.labels && own(v.labels, c)) || offered.get(c) || c,
          })),
        }
      : {}),
    ...(at !== undefined ? { at } : {}),
  };
}

/** Saved variables in the order the document asks them, then the rest. */
export function docAnswers(doc: Doc): Answer[] {
  const names = Object.keys(doc.state).filter((k) => doc.state[k]!.saved);
  if (!names.length) return [];
  const where = asked(doc);
  const values = defaults(doc.state);
  return [...where.keys(), ...names.filter((k) => !where.has(k))].map((k) =>
    answerOf(k, doc.state[k]!, where.get(k) ?? [], values),
  );
}

/** The questions a file asks and their saved answers. */
export function answers(source: string | Doc, o?: AnswerOptions): Answer[] {
  const kind = kindFor(o);
  if (kind === 'whiteboard')
    return boardAnswers(typeof source === 'string' ? source : source.source);
  if (kind === 'data' && typeof source === 'string') {
    const f = typedData(o?.path, source);
    return f ? docAnswers(shellOf(f)) : [];
  }
  if (!isMarkdown(kind)) return [];
  return docAnswers(typeof source === 'string' ? parse(source) : source);
}

/** The current value of every variable in a file. */
export function valuesOf(source: string, o?: AnswerOptions): Props {
  const kind = kindFor(o);
  if (isMarkdown(kind)) return defaults(parse(source).state);
  if (kind === 'data') {
    const f = typedData(o?.path, source);
    return f ? defaults(f.state) : {};
  }
  const out: Props = {};
  if (kind === 'whiteboard')
    for (const a of boardAnswers(source)) put(out, a.name, a.value);
  return out;
}

/** Saves several answers. `null` clears one. Other text stays as written. */
export function setValues(
  source: string,
  values: Record<string, Value | null>,
  o?: AnswerOptions,
): string {
  const kind = kindFor(o);
  if (kind === 'whiteboard') return chooseOnBoard(source, values);
  const typed = kind === 'data' ? typedData(o?.path, source) : undefined;
  if (typed)
    return viaShell(
      typed,
      (s) => setValues(s, values),
      (f, c) => adapterFor(f).setMeta(f, c),
    );
  if (!isMarkdown(kind))
    throw new DocError('invalid', `${o?.path} can't hold answers`);
  const doc = editable(source);
  const head = headOf(doc);
  try {
    if (head) readProps(head.inner);
  } catch {
    throw new DocError(
      'invalid',
      "The frontmatter can't be read, so it can't be changed",
    );
  }
  const eol = eolOf(source);
  let inner = head?.inner ?? '';
  const state = own(doc.meta, 'state') as Props | undefined;
  for (const [name, value] of Object.entries(values)) {
    const v = own(doc.state, name);
    if (!v) throw new DocError('not-found', `There is no variable ${name}`);
    if (!v.saved)
      throw new DocError('invalid', `${name} isn't saved in the document`);
    let next: Json | undefined;
    if (value !== null) {
      const f = fit(v, value);
      if ('why' in f) throw new DocError('invalid', `${name} ${f.why}`);
      next = f.value;
    }
    const was = own(own(state!, name) as Props, 'value');
    if (was === undefined && next === undefined) continue;
    if (next !== undefined && equal(was, next)) continue;
    const out = patchNested(inner, ['state', name], 'value', next, eol);
    if (out === undefined)
      throw new DocError(
        'invalid',
        `${name} can't be saved in this frontmatter`,
      );
    inner = out;
  }
  if (!head || inner === head.inner) return source;
  return head.open + inner + head.close + source.slice(doc.head!.end);
}

/** Saves one answer. `null` clears it. */
export const setValue = (
  source: string,
  name: string,
  value: Value | null,
  o?: AnswerOptions,
): string => setValues(source, { [name]: value }, o);

/** A test on one value, read the way `When` reads it. */
export interface Condition {
  bind: string;
  is?: string | number | boolean;
}

/** Whether a condition holds. A list matches when it contains `is`. */
export function matches(c: Condition, values: Props): boolean {
  const value = Object.hasOwn(values, c.bind)
    ? own(values, c.bind)
    : lookup(values, namedBy(c.bind) ?? '');
  // `null` from JSON means no `is`.
  return holds(value, c.is ?? undefined);
}
