import { isMarkdown } from '../files.js';
import type { FileEntry } from '../host.js';
import { kindIn, labelOf, type Index } from '../view/context.js';
import { viewFor } from '../view/embed.js';
import { outlineOf } from '../view/outline.js';

export interface Target {
  file?: FileEntry;
  hash?: string;
}

export const targetOf = (docs: Index, board: string, of: string): Target => {
  const hit = docs.locate(board, of, 'embed');
  return hit && hit.path !== board ? { file: hit.file, hash: hit.hash } : {};
};

export const isLive = (docs: Index, file?: FileEntry): boolean =>
  Boolean(file && viewFor(docs, file)?.live);

export const canShow = (
  docs: Index,
  board: string,
  file?: FileEntry,
): file is FileEntry =>
  Boolean(file) &&
  file!.path !== board &&
  (docs.views.embeddable?.(file!) ?? true);

/** What a card is called. A section's title is known once it is read. */
export function nameOf(
  docs: Index,
  file: FileEntry,
  hash?: string,
  text?: string,
): string {
  if (hash && text !== undefined && isMarkdown(kindIn(file))) {
    const s = outlineOf(docs.read(text)).sections.find((x) => x.id === hash);
    if (s) return s.title;
  }
  return labelOf(file);
}
