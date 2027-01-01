// Core blocks the slides slice adds.
import type { BlockDefs } from '../blocks.js';
import type { Block } from '../parse.js';
import type { Props } from '../types.js';

export const DECK_BLOCKS: BlockDefs = {};
export const DECK_PLAIN: Record<
  string,
  (block: Block, props: Props, body: string) => string | undefined
> = {};
