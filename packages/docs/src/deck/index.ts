// The deck model. The slides slice replaces this adapter.
import { markdownAdapter } from '../typed/native.js';
import type { TypeAdapter } from '../typed/types.js';

export const deckAdapter: TypeAdapter = markdownAdapter('deck', 'Deck');
