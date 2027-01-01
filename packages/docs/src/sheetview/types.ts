import type { SavingProps } from '../view/saving.js';

export interface SheetEditorProps extends SavingProps {
  /** A tab, cell, range, name, or widget to open at. */
  focus?: string;
  /** Where the save status goes. Without it, it sits in the toolbar. */
  status?: HTMLElement | null;
}
