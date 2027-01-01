import { deckAdapter } from '../deck/index.js';
import { sheetAdapter } from '../sheet/index.js';
import { boardAdapter, markdownAdapter } from './native.js';
import type { TypeAdapter } from './types.js';

export const builtins = (): TypeAdapter[] =>
  [markdownAdapter(), deckAdapter, boardAdapter(), sheetAdapter].filter(
    (a): a is TypeAdapter => Boolean(a),
  );
