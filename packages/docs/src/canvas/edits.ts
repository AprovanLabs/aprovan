// Applies the docs library's edits to the whiteboard on screen.
import type { Answer, Value } from '../answer.js';
import { boardAnswers, choiceIn, chooseOnBoard } from '../board/choice.js';
import type { BoardElement } from '../board/model.js';
import { readEditable, updateProps, type Editable } from '../editable.js';
import type { Props } from '../types.js';
import { CaptureUpdateAction, newElementWith } from '@excalidraw/excalidraw';
import { useSyncExternalStore } from 'react';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type {
  AppState,
  ExcalidrawImperativeAPI,
} from '@excalidraw/excalidraw/types';

/**
 * Runs an edit over the elements' `customData` and takes the result into
 * the scene as one step that can be undone.
 */
export function editBoard(
  a: ExcalidrawImperativeAPI,
  edit: (source: string) => string,
): void {
  const all = a.getSceneElementsIncludingDeleted();
  const before = JSON.stringify({
    type: 'excalidraw',
    version: 2,
    elements: all.filter((e) => !e.isDeleted),
  });
  const after = edit(before);
  if (after === before) return;
  const next = new Map(
    (JSON.parse(after) as { elements: BoardElement[] }).elements.map((e) => [
      e.id as string,
      e.customData as ExcalidrawElement['customData'],
    ]),
  );
  a.updateScene({
    elements: all.map((e) =>
      !e.isDeleted &&
      JSON.stringify(next.get(e.id)) !== JSON.stringify(e.customData)
        ? newElementWith(e, { customData: next.get(e.id) })
        : e,
    ),
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
}

export interface Pick {
  id: string;
  element: ExcalidrawElement;
  group: string;
  /** The question. */
  title: string;
  /** Whether the author named the question. */
  titled: boolean;
  label: string;
  on: boolean;
  recommended: boolean;
  many: boolean;
}

const has = (v: Value | null | undefined, id: string): boolean =>
  Array.isArray(v) ? v.includes(id) : v === id;

export const answersOn = (elements: readonly ExcalidrawElement[]): Answer[] =>
  elements.some((e) => e.customData?.choice)
    ? boardAnswers({ elements: [...elements] } as never)
    : [];

export function picksOn(elements: readonly ExcalidrawElement[]): Pick[] {
  const list = answersOn(elements);
  if (!list.length) return [];
  const byId = new Map(elements.map((e) => [e.id, e]));
  return list.flatMap((a) => {
    const options = a.options ?? [];
    const titled = options.some((o) => choiceIn(byId.get(o.value))?.title);
    return options.map((o) => ({
      id: o.value,
      element: byId.get(o.value)!,
      group: a.name,
      title: a.label,
      titled,
      label: o.label,
      on: has(a.value, o.value),
      recommended: has(a.recommended, o.value),
      many: a.type === 'list',
    }));
  });
}

/** Chooses an option, or takes the choice back. */
export function choose(a: ExcalidrawImperativeAPI, id: string): void {
  editBoard(a, (source) => {
    const q = boardAnswers(source).find((x) =>
      x.options?.some((o) => o.value === id),
    );
    if (!q) return source;
    let next: Value | null = has(q.value, id) ? null : id;
    if (q.type === 'list') {
      const now = Array.isArray(q.value) ? q.value : [];
      const list = now.includes(id)
        ? now.filter((x) => x !== id)
        : [...now, id];
      next = list.length ? list : null;
    }
    return chooseOnBoard(source, { [q.name]: next });
  });
}

/** A copy of a chosen element starts unchosen. */
export const unchosen = (e: ExcalidrawElement): ExcalidrawElement => {
  const c = choiceIn(e);
  if (!c?.chosen) return e;
  const { chosen: _c, ...rest } = c;
  return { ...e, customData: { ...e.customData, choice: rest } };
};

export interface Seen {
  picks: Pick[];
  x: number;
  y: number;
  zoom: number;
  width: number;
  height: number;
  /** Whether controls should take clicks now. */
  usable: boolean;
}

/** Follows the choices on a whiteboard and where the view is. */
export class Choices {
  board: ExcalidrawImperativeAPI | null = null;
  seen: Seen = {
    picks: [],
    x: 0,
    y: 0,
    zoom: 1,
    width: 0,
    height: 0,
    usable: true,
  };
  private key = '';
  private listeners = new Set<() => void>();
  constructor(public writable: boolean) {}

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  get = (): Seen => this.seen;

  attach(a: ExcalidrawImperativeAPI): void {
    this.board = a;
    a.onChange((elements, s) => this.look(elements, s));
  }

  choose = (id: string): void => {
    if (this.board && this.writable) choose(this.board, id);
  };

  private look(elements: readonly ExcalidrawElement[], s: AppState): void {
    let key = '';
    for (const e of elements)
      if (!e.isDeleted && e.customData?.choice) key += `${e.id}:${e.version},`;
    if (!key && !this.key) return;
    // Labels live in separate elements.
    if (key)
      for (const e of elements)
        if (e.type === 'text' && e.containerId) key += `${e.version}.`;
    const was = this.seen;
    const picks = key === this.key ? was.picks : picksOn(elements);
    this.key = key;
    const usable =
      (s.activeTool.type === 'selection' || s.viewModeEnabled) &&
      !s.selectedElementsAreBeingDragged &&
      !s.isResizing;
    const zoom = s.zoom.value;
    if (
      picks === was.picks &&
      usable === was.usable &&
      zoom === was.zoom &&
      s.scrollX === was.x &&
      s.scrollY === was.y &&
      s.width === was.width &&
      s.height === was.height
    )
      return;
    this.seen = {
      picks,
      x: s.scrollX,
      y: s.scrollY,
      zoom,
      width: s.width,
      height: s.height,
      usable,
    };
    for (const l of this.listeners) l();
  }
}

export const usePick = (c: Choices | undefined, id: string): Pick | undefined =>
  useSyncExternalStore(c?.subscribe ?? never, () =>
    c?.seen.picks.find((p) => p.id === id),
  );
const never = (): (() => void) => () => undefined;

/** Saves a widget's inputs on its card. */
export async function updateCard(
  c: Choices,
  id: string,
  props: Props,
  editable: Editable,
): Promise<void> {
  const allowed = readEditable(editable);
  if (!allowed)
    throw new Error("This widget's editable declaration can't be used");
  if (!c.board || !c.writable)
    throw new Error("This whiteboard can't be changed");
  editBoard(c.board, (s) => updateProps(s, id, props, allowed, { path: 'board.excalidraw' }));
}
