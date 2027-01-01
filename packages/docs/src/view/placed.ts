// What a placed block knows about its surroundings.
import { createContext, createElement, useContext, useMemo, type ReactNode } from 'react';
import type { Theme } from '../deck/theme.js';
import { isProps, type Json, type Props } from '../json.js';
import type { Block } from '../parse.js';
import { bindingOf, placeholders, rootOf } from '../values.js';

export type { Theme };

export const LIGHT: Theme = {
  scheme: 'light',
  background: '#ffffff',
  text: '#18181b',
  muted: '#71717a',
  accent: '#18181b',
  font: 'system-ui, sans-serif',
  headingFont: 'system-ui, sans-serif',
};

/** What a widget is told about where it sits. */
export interface WidgetContext {
  layout: 'flow' | 'box';
  width: number;
  height?: number;
  maxHeight?: number;
  mode: 'view' | 'edit' | 'present';
  writable: string[];
  theme: Theme;
}

/** Where a block sits in the file that holds it. */
export interface PlacementInfo {
  from: string;
  id?: string;
}

/** Passed through embeds to the view that draws them. */
export interface Seating {
  context?: Partial<WidgetContext>;
  placement?: PlacementInfo;
  bound?: boolean;
  outputs?: Props;
  /** The block as written. */
  block?: Block;
  /** Asks the surrounding file for computed outputs. */
  wantOutputs?: () => void;
}

export const Seated = createContext<Seating | null>(null);
/** Where questions from widgets in this placement appear. */
export const Layer = createContext<HTMLElement | undefined>(undefined);
const Around = createContext<Partial<WidgetContext> | null>(null);

export const useWidgetContext = (): Partial<WidgetContext> | null => useContext(Around);

/** Gives every block inside it this context. */
export function ContextScope({
  value,
  children,
}: {
  value: Partial<WidgetContext>;
  children?: ReactNode;
}): ReactNode {
  const outer = useContext(Around);
  const key = JSON.stringify(value);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const merged = useMemo(() => ({ ...outer, ...value }), [outer, key]);
  return createElement(Around.Provider, { value: merged }, children);
}

/** Whether any prop reads one of these names. */
export function readsAny(v: Json, names: ReadonlySet<string>): boolean {
  if (!names.size) return false;
  if (typeof v === 'string') {
    const p = bindingOf(v);
    if (p) return names.has(rootOf(p));
    return placeholders(v).some((x) => names.has(rootOf(x.path)));
  }
  if (Array.isArray(v)) return v.some((x) => readsAny(x, names));
  return isProps(v) && Object.values(v).some((x) => readsAny(x, names));
}

/**
 * How blocks drawn here behave beyond their context. `present` keeps widget
 * changes for the session. `still` stands in for widgets in thumbnails.
 */
export const Staging = createContext<'present' | 'still' | null>(null);

/** True when the frame around a block already shows its title. */
export const Titled = createContext(false);
