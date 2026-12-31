import type { Span } from './types.js';

export interface Conflict extends Span {
  /** What the conflict covers. */
  kind: 'meta' | 'block' | 'lines' | 'element' | 'key' | 'file';
  /**
   * The frontmatter key for `meta` (`state.<name>` for one variable), the
   * element id for `element`, or the path of keys for `key`.
   */
  key?: string;
  /**
   * Each version. For `element` these are the element as JSON, and for
   * `key` the value as written in that format, or '' when that side
   * doesn't have it.
   */
  base: string;
  mine: string;
  theirs: string;
  /** For a `file` conflict from `revert`, the sides where the file doesn't exist. */
  absent?: ('base' | 'mine' | 'theirs')[];
}

export interface Merged {
  /**
   * The merged text. Conflicts hold `mine` between `start` and `end`,
   * except `element` and `key` conflicts, which span the whole file.
   */
  text: string;
  conflicts: Conflict[];
}

export const wholeFile = (
  base: string,
  mine: string,
  theirs: string,
): Merged => ({
  text: mine,
  conflicts: [{ kind: 'file', start: 0, end: mine.length, base, mine, theirs }],
});
