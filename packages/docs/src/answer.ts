// The shape of an answer, shared by documents and whiteboards. Imports
// nothing, so the whiteboard entry stays small.

/** What a variable holds. A `list` holds several of its choices. */
export type Value = string | number | boolean | string[];
export type VariableType = 'string' | 'number' | 'boolean' | 'enum' | 'list';

/** The longest text a saved variable holds. */
export const MAX_TEXT = 4000;

/** One question a file asks and the answer saved in it. */
export interface Answer {
  /** The variable's name, or the choice group on a whiteboard. */
  name: string;
  /** The variable's label, else its control's label, else the name. */
  label: string;
  type: VariableType;
  /** `null` while unanswered. */
  value: Value | null;
  recommended?: Value;
  options?: { value: string; label: string }[];
  /**
   * The section or block id where it is first asked. On a whiteboard, the
   * first element id.
   */
  at?: string;
}

export interface AnswerOptions {
  /** The file's path. Without one the source is read as a document. */
  path?: string;
}

/** An answer as people read it, with labels applied. */
export function showValue(a: Answer, v: Value | null = a.value): string {
  if (v === null || v === undefined) return 'Unanswered';
  const one = (x: string | number | boolean): string => {
    const s = String(x);
    const o = a.options?.find((o) => o.value === s);
    if (o) return o.label;
    if (typeof x === 'boolean') return x ? 'Yes' : 'No';
    return s;
  };
  if (Array.isArray(v)) return v.length ? v.map(one).join(', ') : 'None';
  return v === '' ? 'None' : one(v);
}
