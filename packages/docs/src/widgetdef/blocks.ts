// Core blocks the widgets slice adds.
import type { BlockDefs } from '../blocks.js';
import type { Block } from '../parse.js';
import type { Props } from '../types.js';

export const WIDGET_BLOCKS: BlockDefs = {};
export const WIDGET_PLAIN: Record<
  string,
  (block: Block, props: Props, body: string) => string | undefined
> = {};
