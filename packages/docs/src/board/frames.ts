import { slug } from '../outline.js';
import { boxOf, live, readBoard, type BoardElement, type Box } from './model.js';

export interface BoardFrame extends Box {
  id: string;
  name: string;
}

const isFrame = (e: { type?: unknown }): boolean => e.type === 'frame' || e.type === 'magicframe';

/** The frames on a whiteboard, in reading order. */
export function boardFrames(text: string): BoardFrame[] {
  const d = readBoard(text);
  if (!d) return [];
  return live(d)
    .filter(isFrame)
    .map((e: BoardElement) => ({ id: String(e.id), name: typeof e.name === 'string' ? e.name : '', ...boxOf(e) }))
    .sort((a, b) => (Math.abs(a.y - b.y) > 80 ? a.y - b.y : a.x - b.x));
}

/** The frame a fragment names: by id, then by name, then by its slug. */
export function frameIn<E extends { id: string; type: string; name?: string | null }>(
  elements: readonly E[],
  part: string,
): E | undefined {
  const frames = elements.filter(isFrame);
  const low = part.toLowerCase();
  return (
    frames.find((f) => f.id === part) ??
    frames.find((f) => (f.name ?? '').toLowerCase() === low) ??
    frames.find((f) => f.name && slug(f.name) === slug(part))
  );
}
