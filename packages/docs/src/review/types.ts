import type { Span } from '../types.js';

export interface ReviewOptions {
  /** The file's path, which decides how it is read. Without one it is a document. */
  path?: string;
}

/** A run of words in an edit. */
export interface Piece {
  kind: 'same' | 'add' | 'del';
  text: string;
}

/** One change between two versions of a file. */
export interface Hunk {
  /** Stable for the same pair of versions. */
  id: string;
  kind: 'add' | 'del' | 'edit' | 'move';
  scope: 'text' | 'block' | 'meta' | 'answer' | 'element' | 'key' | 'file';
  /** A short description for people, such as "Edited Storage". */
  label: string;
  /** The section, block, element, variable, or key it touches. */
  at?: string;
  /** The title of the section or frame it is in. */
  section?: string;
  /** The source before, '' when added. For answers, the text shown. */
  before: string;
  after: string;
  /** Word by word changes to the plain text of edited prose. */
  words?: Piece[];
  /** Where it is in the later version. Empty for a deletion. */
  span?: Span;
  /** Where it was in the earlier version. */
  was?: Span;
}

export interface Diff {
  hunks: Hunk[];
  /** All changes in one phrase, such as "Edited Storage and added Sync". */
  summary: string;
}

/** One change to a file's content. `null` means the file didn't exist. */
export interface Step {
  before: string | null;
  after: string | null;
}

export interface Author {
  kind: 'person' | 'agent' | 'remote' | 'system';
  id: string;
  name?: string;
}

/** How a change reads, kept beside its hunk to build summaries. */
export interface Say {
  verb: string;
  /** A named thing, such as a section title. */
  name?: string;
  /** What kind of thing, when counted: "paragraph". */
  noun?: string;
  count?: number;
  /** What to call a mix of such things. */
  many?: string;
  /** Where counted things are. */
  place?: string;
  /** Something larger this belongs to, such as the section it edits. */
  whole?: string;
  /** The heading of `whole` itself was added, removed, or moved. */
  opens?: boolean;
}

export type Draft = Omit<Hunk, 'id'> & { say: Say };

/** The changes between two versions and how to take some of them back. */
export interface Plan {
  drafts: Draft[];
  undo(chosen: Set<Draft>): string;
}
