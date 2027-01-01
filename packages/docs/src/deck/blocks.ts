// Core blocks for staged decks.
import type { BlockDefs, Schema } from '../blocks.js';
import { isProps, own, type Json, type Props } from '../json.js';
import type { Block } from '../parse.js';
import { LAYOUTS, SLOTS } from './layouts.js';

const px: Schema = { type: 'number' };

export const DECK_BLOCKS: BlockDefs = {
  Slide: {
    description: 'Sets the layout, background, and visibility of a slide.',
    body: 'none',
    forms: ['leaf'],
    props: {
      type: 'object',
      properties: {
        layout: { enum: LAYOUTS },
        background: { type: 'string', format: 'ref', description: 'A #rrggbb color or an image.' },
        hidden: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  Area: {
    description: 'Places content in a slot of a slide, or at a rectangle on its stage.',
    body: 'content',
    forms: ['container'],
    props: {
      type: 'object',
      properties: {
        slot: { enum: SLOTS },
        x: px,
        y: px,
        w: { type: 'number', minimum: 1 },
        h: { type: 'number', minimum: 1 },
      },
      additionalProperties: false,
    },
  },
};

export const DECK_PLAIN: Record<string, (block: Block, props: Props, body: string) => string | undefined> = {
  Slide: () => '',
  Area: (_b, _p, body) => body,
};

export const isColor = (v: unknown): boolean => typeof v === 'string' && /^#[0-9a-f]{6}$/iu.test(v);
export const BUILTIN_THEMES = ['light', 'dark'];

/** The files a `deck` mapping names, by key. */
export function deckRefs(deck: Json | undefined): [string, string][] {
  if (!isProps(deck)) return [];
  const out: [string, string][] = [];
  for (const k of ['theme', 'logo']) {
    const v = own(deck, k);
    if (typeof v !== 'string' || !v.trim()) continue;
    if (k === 'theme' && BUILTIN_THEMES.includes(v)) continue;
    out.push([k, v]);
  }
  return out;
}

/** Whether a `ref` prop holds something other than a reference. */
export const notRef = (block: string, key: string, v: string): boolean =>
  block === 'Slide' && key === 'background' && v.trim().startsWith('#');
