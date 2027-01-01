// The fixed stage and where each layout puts its heading and content.

export type DeckSize = '16:9' | '4:3';
export type LayoutName = 'title' | 'section' | 'content' | 'split' | 'full' | 'blank';
export type SlotName = 'main' | 'right';

/** A rectangle in stage pixels. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const LAYOUTS: LayoutName[] = ['title', 'section', 'content', 'split', 'full', 'blank'];
export const SLOTS: SlotName[] = ['main', 'right'];

export const STAGES: Record<DeckSize, { width: number; height: number }> = {
  '16:9': { width: 1280, height: 720 },
  '4:3': { width: 960, height: 720 },
};

export interface SlideLayout {
  name: LayoutName;
  label: string;
  /** Where the heading goes. Absent when the layout hides it. */
  heading?: Rect;
  /** Type sizes in stage pixels. */
  headingSize: number;
  bodySize: number;
  align: 'left' | 'center';
  /** Whether the heading sits at the bottom of its rectangle. */
  headingAt: 'top' | 'bottom';
  slots: { main: Rect; right?: Rect };
}

export const isLayout = (v: unknown): v is LayoutName => LAYOUTS.includes(v as LayoutName);
export const isSize = (v: unknown): v is DeckSize => v === '16:9' || v === '4:3';

const rect = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });

/** The rectangles of one layout on a stage of this size. */
export function layoutOf(name: LayoutName, size: DeckSize = '16:9'): SlideLayout {
  const { width: W, height: H } = STAGES[size];
  const wide = size === '16:9';
  const m = wide ? 88 : 64;
  const inner = W - 2 * m;
  const top = 176;
  const bottom = H - 72;
  const body = wide ? 28 : 26;
  const heading = rect(m, 64, inner, 84);
  const base = { name, headingSize: wide ? 48 : 42, bodySize: body, align: 'left' as const, headingAt: 'top' as const };
  switch (name) {
    case 'title':
      return {
        ...base,
        label: 'Title',
        heading: rect(m, 96, inner, 280),
        headingAt: 'bottom',
        headingSize: wide ? 76 : 62,
        bodySize: 30,
        slots: { main: rect(m, 408, inner, 232) },
      };
    case 'section':
      return {
        ...base,
        label: 'Section',
        heading: rect(m, 120, inner, 250),
        headingAt: 'bottom',
        headingSize: wide ? 64 : 54,
        align: 'center',
        slots: { main: rect(m, 400, inner, 220) },
      };
    case 'split': {
      const gap = wide ? 56 : 40;
      const half = (inner - gap) / 2;
      return {
        ...base,
        label: 'Two columns',
        heading,
        bodySize: wide ? 26 : 23,
        slots: { main: rect(m, top, half, bottom - top), right: rect(m + half + gap, top, half, bottom - top) },
      };
    }
    case 'full':
      return { ...base, label: 'Full bleed', slots: { main: rect(0, 0, W, H) } };
    case 'blank':
      return { ...base, label: 'Blank', slots: { main: rect(m, 64, inner, bottom - 64) } };
    default:
      return { ...base, name: 'content', label: 'Content', heading, slots: { main: rect(m, top, inner, bottom - top) } };
  }
}

/** Where the page number and the logo sit. */
export function footerOf(size: DeckSize = '16:9'): { number: Rect; logo: Rect } {
  const { width: W, height: H } = STAGES[size];
  const m = size === '16:9' ? 88 : 64;
  return { number: rect(W - m - 120, H - 52, 120, 28), logo: rect(m, H - 56, 160, 36) };
}
