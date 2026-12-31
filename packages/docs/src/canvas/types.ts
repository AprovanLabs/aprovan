import type { ReactNode } from 'react';
import type { FileEntry } from '../host.js';
import type { Located } from '../tree.js';
import type { Overlays } from '../view/render.js';
import type { SavingProps } from '../view/saving.js';

/** The drag data type that carries the path of a file to drop on a board. */
export const FILE_DRAG = 'application/x-docs-path';

export interface Selected {
  id: string;
  type: string;
  /** What it is, in a few words. */
  name: string;
  /** The file a card shows. */
  file?: FileEntry;
  hash?: string;
}

export interface BoardProps extends SavingProps {
  /** The id of an element to zoom to. */
  focus?: string;
  /** Where the tools and save status go. Without it they sit above the canvas. */
  toolbar?: HTMLElement | null;
  /** Host actions for the selected elements. */
  actions?: (selected: Selected[]) => ReactNode;
  /**
   * Keyed by element id. `color` outlines the element, `mark` shows in a
   * card's title strip or above a shape, and `after` sits below it.
   */
  overlays?: Overlays;
  /** How many widgets may run at once. */
  limit?: number;
  /** Another drag data type that carries a path. */
  dragType?: string;
  /** The file an address of the host's own app leads to. */
  follow?: (url: string) => Located | undefined;
  /** Takes Mod+K when it isn't adding a link to a shape. */
  onSearch?: () => void;
  /** Where the shape library is kept in localStorage. */
  libraryKey?: string;
}
