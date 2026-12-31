import { CARD, embedFields, embedIn } from '../board/model.js';
import {
  exportToCanvas,
  normalizeLink,
  restoreElements,
  serializeAsJSON,
} from '@excalidraw/excalidraw';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { AppState, BinaryFiles } from '@excalidraw/excalidraw/types';

export type Look = Pick<
  AppState,
  'gridSize' | 'gridStep' | 'gridModeEnabled' | 'viewBackgroundColor'
>;

export interface Scene {
  elements: ExcalidrawElement[];
  appState: Partial<Look>;
  files: BinaryFiles;
}

const LOOK = {
  gridSize: 20,
  gridStep: 5,
  gridModeEnabled: false,
  viewBackgroundColor: '#ffffff',
};

export const lookOf = (s: Partial<AppState>): Look => ({
  gridSize: s.gridSize ?? LOOK.gridSize,
  gridStep: s.gridStep ?? LOOK.gridStep,
  gridModeEnabled: s.gridModeEnabled ?? LOOK.gridModeEnabled,
  viewBackgroundColor: s.viewBackgroundColor ?? LOOK.viewBackgroundColor,
});

/** HTML carried inside a drawing never runs here. */
export const allowed = (e: { type?: string } | null): boolean =>
  Boolean(e) && e!.type !== 'iframe';

export function safeFiles(files: unknown): BinaryFiles {
  if (!files || typeof files !== 'object') return {};
  return Object.fromEntries(
    Object.entries(files as BinaryFiles).filter(
      ([, f]) =>
        typeof f?.dataURL === 'string' && /^data:image\//iu.test(f.dataURL),
    ),
  );
}

/** A card keeps the link Excalidraw expects and stays upright. */
const upright = (e: ExcalidrawElement): ExcalidrawElement => {
  const shown = embedIn(e);
  return shown ? { ...e, link: normalizeLink(shown.of), angle: 0 as never } : e;
};

/** A new card showing `of`. */
export function newCard(
  of: string,
  box: { x: number; y: number; width: number; height: number },
  frameId: string | null,
): ExcalidrawElement {
  const [e] = restoreElements(
    [
      {
        ...CARD,
        ...box,
        ...embedFields(of),
        id: crypto.randomUUID().replace(/-/gu, '').slice(0, 20),
        type: 'embeddable',
        frameId,
        seed: Math.floor(Math.random() * 2 ** 31),
        versionNonce: Math.floor(Math.random() * 2 ** 31),
        updated: Date.now(),
      },
    ] as never,
    null,
  );
  return upright(e);
}

/** Reads a drawing. Throws when the text is not one. */
export function parse(text: string): Scene {
  const data = JSON.parse(text) as Partial<Scene> | null;
  if (!data || !Array.isArray(data.elements))
    throw new Error('This file is not an Excalidraw drawing.');
  return {
    elements: data.elements.filter(allowed).map(upright),
    appState: lookOf(data.appState ?? {}),
    files: safeFiles(data.files),
  };
}

/** Reads a drawing and measures the text the server could only estimate. */
export async function prepare(text: string): Promise<Scene> {
  const scene = parse(text);
  const guessed = new Set(
    scene.elements
      .filter((e) => e.type === 'text' && e.index == null)
      .map((e) => e.id),
  );
  if (!guessed.size) return scene;
  const elements = scene.elements.map((e) =>
    e.type === 'text' && guessed.has(e.id)
      ? { ...e, text: e.originalText || e.text }
      : e,
  );
  // Exporting is the public way to load the fonts a scene uses.
  await exportToCanvas({
    elements: restoreElements(elements, null),
    files: null,
    maxWidthOrHeight: 16,
  }).catch(() => undefined);
  const measured = new Map(
    restoreElements(elements, null, {
      repairBindings: true,
      refreshDimensions: true,
    }).map((e) => [e.id, e]),
  );
  return {
    ...scene,
    elements: scene.elements.map((e) =>
      guessed.has(e.id) ? (measured.get(e.id) ?? e) : e,
    ),
  };
}

export const serialize = (
  elements: readonly ExcalidrawElement[],
  state: Partial<AppState>,
  files: BinaryFiles,
): string => serializeAsJSON(elements, lookOf(state), files, 'local');

/** Changes whenever something worth saving changes. */
export function signature(
  elements: readonly ExcalidrawElement[],
  state: Partial<AppState>,
  files: BinaryFiles,
): string {
  let out = JSON.stringify(lookOf(state));
  for (const e of elements) {
    if (e.isDeleted) continue;
    out += `|${e.id}:${e.version}:${e.versionNonce}`;
    if (e.type === 'image' && e.fileId && files[e.fileId]) out += '+';
  }
  return out;
}
