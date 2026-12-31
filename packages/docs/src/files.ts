// What a file is follows from its extension. Paths inside a tree use `/`,
// have no leading slash, and are relative to the tree's root.

export type FileKind =
  | 'document'
  | 'deck'
  | 'whiteboard'
  | 'widget'
  | 'html'
  | 'data'
  | 'image'
  | 'video';

const MEDIA: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

const KINDS: [string, FileKind][] = [
  ['.slides.md', 'deck'],
  ['.md', 'document'],
  ['.excalidraw', 'whiteboard'],
  ['.tsx', 'widget'],
  ['.html', 'html'],
  ['.json', 'data'],
  ['.yaml', 'data'],
  ['.yml', 'data'],
  ...Object.entries(MEDIA).map(([ext, type]): [string, FileKind] => [
    ext,
    type.startsWith('video/') ? 'video' : 'image',
  ]),
];

export const dirOf = (path: string): string =>
  path.slice(0, Math.max(0, path.lastIndexOf('/')));
export const nameOf = (path: string): string =>
  path.slice(path.lastIndexOf('/') + 1);
export const joinPath = (dir: string, name: string): string =>
  dir && name ? `${dir}/${name}` : dir || name;

function entry(path: string): [string, FileKind] | undefined {
  const name = nameOf(path).toLowerCase();
  return KINDS.find(([ext]) => name.endsWith(ext) && name.length > ext.length);
}

/** The kind a path's extension gives it, or undefined for other files. */
export const kindOf = (path: string): FileKind | undefined => entry(path)?.[1];

/** The recognized extension of a path, such as `.slides.md`, or ''. */
export const extensionOf = (path: string): string => entry(path)?.[0] ?? '';

/** The path without its recognized extension. */
export const stemOf = (path: string): string =>
  path.slice(0, path.length - extensionOf(path).length);

export const isMarkdown = (kind: FileKind | undefined): boolean =>
  kind === 'document' || kind === 'deck';

export const isMedia = (kind: FileKind | undefined): boolean =>
  kind === 'image' || kind === 'video';

/** The media type of an image or video. */
export const mediaType = (path: string): string | undefined =>
  MEDIA[extensionOf(path)];

/** Resolves `.` and `..`. Undefined when the path climbs above the root. */
export function normalizePath(path: string): string | undefined {
  const out: string[] = [];
  for (const p of path.split('/')) {
    if (p === '..') {
      if (!out.length) return undefined;
      out.pop();
    } else if (p && p !== '.') out.push(p);
  }
  return out.join('/');
}

/** The path from the folder of the file `from` to `to`. */
export function relativePath(from: string, to: string): string {
  const a = dirOf(from).split('/').filter(Boolean);
  const b = to.split('/').filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/') || '.';
}
