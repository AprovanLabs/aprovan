// Plain text, compared line by line.
import { lines } from '../align.js';
import { eolOf } from '../markdown.js';
import {
  MAX_HUNKS,
  sequence,
  spanOf,
  textIn,
  walkGaps,
  type Slot,
} from './sequence.js';
import type { Draft, Plan, Say } from './types.js';
import { labelOf, words } from './words.js';

export const draft = (say: Say, d: Omit<Draft, 'label' | 'say'>): Draft => ({
  ...d,
  label: labelOf(say),
  say,
});

const bare = (s: string): string => s.replace(/(?:\r\n|\r|\n)$/u, '');

function cut(source: string) {
  let at = 0;
  const parts = lines(source);
  return {
    parts,
    seq: sequence(
      source,
      parts.map((l) => ({ start: at, end: (at += l.length) })),
    ),
  };
}

export function textPlan(before: string, after: string): Plan {
  const [x, y] = [cut(before), cut(after)];
  let slots: Slot[] = [];
  walkGaps(
    x.parts.map(bare),
    y.parts.map(bare),
    (a, b) => slots.push({ a, b }),
    (a, b) => slots.push({ a, b, owner: {} as Draft }),
  );
  let changed = slots.filter((s) => s.owner);
  if (changed.length > MAX_HUNKS) {
    // Too many to review one by one: fold neighbors together.
    const per = Math.ceil(changed.length / MAX_HUNKS);
    const folded: Slot[] = [];
    let open: Slot | undefined;
    let n = 0;
    for (const s of slots) {
      if (!s.owner) {
        if (!open) folded.push(s);
        continue;
      }
      if (open) {
        open.a = [open.a[0], s.a[1]];
        open.b = [open.b[0], s.b[1]];
      } else folded.push((open = { ...s }));
      if (++n % per === 0) open = undefined;
    }
    slots = folded;
    changed = slots.filter((s) => s.owner);
  }
  const drafts = changed.map((s) => {
    const [del, add] = [s.a[1] - s.a[0], s.b[1] - s.b[0]];
    const was = bare(textIn(x.seq, s.a));
    const now = bare(textIn(y.seq, s.b));
    const pieces = del && add && del + add <= 6 ? words(was, now) : undefined;
    s.owner = draft(
      {
        verb: !del ? 'Added' : !add ? 'Removed' : 'Edited',
        noun: 'line',
        count: Math.max(del, add),
      },
      {
        kind: !del ? 'add' : !add ? 'del' : 'edit',
        scope: 'text',
        before: was,
        after: now,
        ...(pieces ? { words: pieces } : {}),
        span: {
          start: spanOf(y.seq, s.b).start,
          end: spanOf(y.seq, s.b).start + now.length,
        },
        ...(del
          ? {
              was: {
                start: spanOf(x.seq, s.a).start,
                end: spanOf(x.seq, s.a).start + was.length,
              },
            }
          : {}),
      },
    );
    return s.owner;
  });
  const eol = eolOf(after || before);
  return {
    drafts,
    undo: (chosen) => {
      const out: string[] = [];
      let from = after;
      for (const s of slots) {
        const back = s.owner !== undefined && chosen.has(s.owner);
        const [f, t] = back ? s.a : s.b;
        for (let i = f; i < t; i++) {
          const prev = out.at(-1);
          if (prev !== undefined && bare(prev) === prev)
            out[out.length - 1] = prev + eol;
          out.push((back ? x : y).parts[i]!);
        }
        if (t > f) from = back ? before : after;
      }
      const text = out.join('');
      return bare(from) === from ? bare(text) : text;
    },
  };
}
