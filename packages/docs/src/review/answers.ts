// Saved answers, compared one question at a time.
import { showValue, type Answer } from '../answer.js';
import { equal } from '../json.js';
import type { Span } from '../types.js';
import { draft } from './text.js';
import type { Draft, Say } from './types.js';
import { clip, quoted, words } from './words.js';

export const askName = (a: Answer): string =>
  /\s/u.test(a.label.trim()) ? quoted(a.label) : clip(a.label);

export interface Answered {
  was: Answer;
  now: Answer;
  draft: Draft;
}

/** Questions asked in both versions whose answers differ. */
export function answered(
  before: Answer[],
  after: Answer[],
  place: (a: Answer) => { section?: string; span?: Span; was?: Span },
): Answered[] {
  const old = new Map(before.map((a) => [a.name, a]));
  const out: Answered[] = [];
  for (const now of after) {
    const was = old.get(now.name);
    if (!was || equal(was.value, now.value)) continue;
    const name = askName(now);
    const say: Say =
      was.value === null
        ? { verb: 'Answered', name, many: 'question' }
        : now.value === null
          ? { verb: 'Cleared', name, many: 'answer' }
          : { verb: 'Changed', name, many: 'answer' };
    const [x, y] = [showValue(was), showValue(now)];
    const w =
      now.type === 'string' && was.value !== null && now.value !== null
        ? words(x, y)
        : undefined;
    out.push({
      was,
      now,
      draft: draft(say, {
        kind: 'edit',
        scope: 'answer',
        at: now.name,
        ...place(now),
        before: x,
        after: y,
        ...(w ? { words: w } : {}),
      }),
    });
  }
  return out;
}
