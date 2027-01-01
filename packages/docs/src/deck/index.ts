// The deck model and its adapter.
import { applyEdits } from '../edit.js';
import { blocksOf, toBlock } from '../parse.js';
import { toPlain } from '../plain.js';
import { fresh, writable } from '../typed/model.js';
import { markdownAdapter } from '../typed/native.js';
import type { TypeAdapter, TypedFile } from '../typed/types.js';
import { patchDeck } from './edit.js';
import { readDeck, DECK_VERSION } from './model.js';

export {
  footerOf,
  isLayout,
  LAYOUTS,
  layoutOf,
  SLOTS,
  STAGES,
  type DeckSize,
  type LayoutName,
  type Rect,
  type SlideLayout,
  type SlotName,
} from './layouts.js';
export { isColor } from './blocks.js';
export {
  isStaged,
  readDeck,
  slideAt,
  type DeckArea,
  type DeckModel,
  type DeckSettings,
  type DeckSlide,
} from './model.js';
export {
  addArea,
  addSlide,
  areaBody,
  duplicateSlide,
  freshId,
  moveSlide,
  removeSlide,
  setAreaBody,
  setDeck,
  setLayout,
  setSlide,
  setSlot,
  slideBody,
  slideNotes,
  writeArea,
  type NewSlide,
  type SlideChange,
  type SlideKey,
} from './edit.js';
export { designTheme, designTokens, themeOf, THEMES, type DesignTokens, type Theme } from './theme.js';

const TEMPLATE = { version: DECK_VERSION, size: '16:9', theme: 'light', numbers: true };

/** The source of a new staged deck. */
export const newDeck = (title: string): string =>
  `${fresh({ doc: 1, title, deck: TEMPLATE }, 'md')}\n# ${title.replace(/\s+/gu, ' ').trim()}\n\nA short subtitle.\n\n## First slide\n\n::Slide{#first}\n\n- Keep each slide to one idea.\n- Add, move, and lay out slides from the editor.\n`;

const base = markdownAdapter('deck', 'Deck');
const staged = (f: TypedFile) => readDeck(f.doc!);

export const deckAdapter: TypeAdapter = {
  ...base,
  def: {
    ...base.def,
    description: 'Slides on a fixed stage.',
    version: DECK_VERSION,
    schema: {
      type: 'object',
      properties: {
        version: { type: 'integer', minimum: 1 },
        size: { enum: ['16:9', '4:3'], default: '16:9' },
        theme: { type: 'string', default: 'light' },
        numbers: { type: 'boolean', default: false },
        logo: { type: 'string', format: 'ref' },
      },
    },
    template: TEMPLATE,
  },
  describe(f) {
    const d = base.describe(f);
    const deck = staged(f);
    if (!deck) return d;
    const ids = new Map(deck.slides.flatMap((s) => (s.heading && s.stable ? [[s.heading.start, s] as const] : [])));
    const heads = f.doc!.children.filter((n) => n.type === 'heading');
    return { ...d, sections: d.sections.map((s, i) => ({ ...s, id: ids.get(heads[i]!.start)?.id ?? s.id })) };
  },
  blocks(f) {
    const deck = staged(f);
    if (!deck) return base.blocks(f);
    return blocksOf(f.doc!.children)
      .filter((b) => !b.broken && b.form !== 'inline' && b.name !== 'Slide' && b.name !== 'Area')
      .map((b) => {
        const s = deck.slides.find((x) => b.start >= x.start && b.end <= x.end);
        return { id: b.id ?? '', block: toBlock(b), ...(s ? { at: s.id } : {}) };
      });
  },
  patch(f, p) {
    if (!staged(f)) return base.patch(f, p);
    writable(f);
    return patchDeck(f.doc!, p, (source, one) => base.patch({ ...f, source }, one));
  },
  read(f, fragment) {
    const deck = fragment ? staged(f) : undefined;
    const s = deck?.slides.find((x) => x.id === fragment);
    return s ? f.source.slice(s.start, s.end).trim() : base.read(f, fragment);
  },
  plain(f, fragment = '') {
    const deck = staged(f);
    if (!deck) return base.plain(f, fragment);
    if (fragment) {
      const s = deck.slides.find((x) => x.id === fragment);
      return s ? toPlain(f.source.slice(s.start, s.end)) : base.plain(f, fragment);
    }
    const gone = deck.slides.filter((s) => s.hidden).map((s) => ({ start: s.start, end: s.end, text: '' }));
    return toPlain(gone.length ? applyEdits(f.source, gone) : f.doc!);
  },
  create: (_path, title) => newDeck(title),
};
