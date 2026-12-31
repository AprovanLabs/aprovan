import type { Author } from './types.js';

export interface Entry<T> {
  by: Author;
  group: string;
  /** Milliseconds since the epoch. */
  at: number;
  item: T;
}

export interface Session<T> {
  by: Author;
  group: string;
  start: number;
  end: number;
  items: T[];
}

const GAP = 10 * 60_000;

/**
 * Groups consecutive entries by one author in one group. A pause longer
 * than `gap` milliseconds (ten minutes unless given) starts a new session.
 * Entries keep their order, oldest or newest first.
 */
export function sessions<T>(
  entries: Entry<T>[],
  o: { gap?: number } = {},
): Session<T>[] {
  const gap = o.gap ?? GAP;
  const out: Session<T>[] = [];
  for (const e of entries) {
    const s = out.at(-1);
    if (
      s &&
      s.group === e.group &&
      s.by.kind === e.by.kind &&
      s.by.id === e.by.id &&
      Math.max(e.at - s.end, s.start - e.at) <= gap
    ) {
      s.items.push(e.item);
      s.start = Math.min(s.start, e.at);
      s.end = Math.max(s.end, e.at);
    } else
      out.push({
        by: e.by,
        group: e.group,
        start: e.at,
        end: e.at,
        items: [e.item],
      });
  }
  return out;
}
