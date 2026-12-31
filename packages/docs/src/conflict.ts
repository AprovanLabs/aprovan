import type { Span } from './types.js';

export interface Conflict extends Span {
  /** What the conflict covers. */
  kind: 'meta' | 'block' | 'lines' | 'element' | 'file';
  /**
   * The frontmatter key for `meta` (`state.<name>` for one variable), or
   * the element id for `element`.
   */
  key?: string;
  /**
   * Each version. For `element` these are the element as JSON, or '' when
   * that side doesn't have it.
   */
  base: string;
  mine: string;
  theirs: string;
}

export interface Merged {
  /**
   * The merged text. Conflicts hold `mine` between `start` and `end`,
   * except `element` conflicts, which span the whole whiteboard.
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
