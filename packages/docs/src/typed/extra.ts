// Core blocks added by later slices.
import { DECK_BLOCKS, DECK_PLAIN } from '../deck/blocks.js';
import { WIDGET_BLOCKS, WIDGET_PLAIN } from '../widgetdef/blocks.js';

export const EXTRA_BLOCKS = { ...DECK_BLOCKS, ...WIDGET_BLOCKS };
export const EXTRA_PLAIN = { ...DECK_PLAIN, ...WIDGET_PLAIN };
