import type { ReactNode } from 'react';
import type { FileEntry } from '../host.js';
import type { Mark, Overlays } from '../view/render.js';
import type { SavingProps } from '../view/saving.js';
import type { ScopeProps } from '../view/scope.js';
import type { Span } from '../types.js';

/** Text selected in the editor. */
export interface Selection {
  text: string;
  /** The section it starts in. */
  section?: string;
  /** The whole source as it stands. */
  source: string;
  /** The top-level blocks it touches, in `source`. */
  span?: Span;
}

/** Hands over a file once the person has chosen or made one. */
export type Ask = (from: string, done: (file: FileEntry) => void) => void;

export interface EditorProps
  extends SavingProps, Pick<ScopeProps, 'values' | 'onValue' | 'writer'> {
  /** Puts the caret at the end on opening, unless the person placed it. */
  autoFocus?: boolean;
  /** The section or block to scroll to. */
  section?: string;
  /** Keyed by section id or block id. */
  overlays?: Overlays;
  /** Cover top-level content by its place in the source. */
  marks?: Mark[];
  /** Host actions for selected text, shown beside the formatting tools. */
  actions?: (selected: Selection) => ReactNode;
  /** Drawn above the content. */
  before?: ReactNode;
  /** Where the save status goes. Without it, it sits above the content. */
  toolbar?: HTMLElement | null;
  /**
   * Holds a leading `#` heading out of the body and edits it here.
   * Without this the heading stays in the body.
   */
  titleSlot?: HTMLElement | null;
  /** Offers to make a new file to embed. */
  create?: Ask;
  /**
   * Stores images and videos. Without `files`, asks the person for them.
   * `done` may be called once per file.
   */
  upload?: (
    from: string,
    done: (file: FileEntry) => void,
    files?: File[],
  ) => void;
  /** False leaves embedding out of the insert menu. */
  embeds?: boolean;
  /** The Markdown that shows a file. Defaults to an image or an embed. */
  embedSource?: (file: FileEntry) => string;
}
