// Widget definitions. The widgets slice fills this in.
import type { Placement } from '../typed/types.js';

/** Whether a widget's source computes outputs for `data`. */
export function computes(_source: string, _placement: Placement): boolean {
  return false;
}
