import { embedIn } from '../board/model.js';
import { convertToExcalidrawElements } from '@excalidraw/excalidraw';
import type { FileEntry } from '../host.js';
import { kindIn } from '../view/context.js';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { BinaryFiles } from '@excalidraw/excalidraw/types';

const MOST = 24;

/** An image cut to fill a box, as cards show it. */
async function picture(
  src: string,
  width: number,
  height: number,
): Promise<string | undefined> {
  try {
    const r = await fetch(src);
    if (!r.ok) return undefined;
    const img = await createImageBitmap(await r.blob());
    const fill = Math.max(width / img.width, height / img.height);
    const w = width / fill;
    const h = height / fill;
    const shrink = Math.min(1, 800 / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * shrink));
    c.height = Math.max(1, Math.round(h * shrink));
    c.getContext('2d')!.drawImage(
      img,
      (img.width - w) / 2,
      (img.height - h) / 2,
      w,
      h,
      0,
      0,
      c.width,
      c.height,
    );
    img.close();
    return c.toDataURL('image/webp', 0.85);
  } catch {
    return undefined;
  }
}

/** Breaks a name into lines that fit a tile. */
function wrap(name: string, per: number, most: number): string {
  const lines: string[] = [];
  let line = '';
  for (const word of name.split(/\s+/u)) {
    const w = word.length > per ? `${word.slice(0, per - 1)}…` : word;
    if (line && line.length + 1 + w.length > per) {
      lines.push(line);
      line = w;
    } else line = line ? `${line} ${w}` : w;
  }
  lines.push(line);
  if (lines.length > most) {
    lines.length = most;
    lines[most - 1] = `${lines[most - 1]!.slice(0, per - 1)}…`;
  }
  return lines.join('\n');
}

/** Stands in for cards in a still picture: images, or labeled tiles. */
export async function tiles(
  elements: readonly ExcalidrawElement[],
  files: BinaryFiles,
  find: (of: string) => { file?: FileEntry; name: string; src?: string },
): Promise<{ elements: ExcalidrawElement[]; files: BinaryFiles }> {
  const out: BinaryFiles = { ...files };
  let left = MOST;
  const list = await Promise.all(
    elements.map(async (e): Promise<ExcalidrawElement[]> => {
      const shown = embedIn(e);
      if (!shown) return [e];
      const { file, name, src } = find(shown.of);
      const box = {
        x: e.x,
        y: e.y,
        width: e.width,
        height: e.height,
        frameId: e.frameId,
      };
      if (file && src && kindIn(file) === 'image' && left-- > 0) {
        const dataURL = await picture(src, e.width, e.height);
        if (dataURL) {
          const id = `card-${e.id}`;
          (out as Record<string, unknown>)[id] = {
            id,
            dataURL,
            mimeType: dataURL.slice(5, dataURL.indexOf(';')),
            created: 0,
          };
          return [
            {
              ...e,
              type: 'image',
              fileId: id,
              status: 'saved',
              scale: [1, 1],
              crop: null,
              link: null,
              strokeColor: 'transparent',
            } as unknown as ExcalidrawElement,
          ];
        }
      }
      const size = Math.max(12, Math.min(28, e.width / 16, e.height / 4));
      const text = wrap(
        name,
        Math.max(4, Math.floor((e.width - 40) / (size * 0.58))),
        Math.max(1, Math.floor((e.height - 20) / (size * 1.35))),
      );
      return convertToExcalidrawElements(
        [
          {
            ...box,
            type: 'rectangle',
            strokeColor: '#d4d4d8',
            backgroundColor: '#f4f4f5',
            fillStyle: 'solid',
            strokeWidth: 1,
            roughness: 0,
            roundness: { type: 3 },
            label: {
              text,
              fontSize: size,
              fontFamily: 6,
              strokeColor: '#52525b',
            },
          },
        ] as never,
        { regenerateIds: true },
      ).map((t) => ({ ...t, frameId: e.frameId, index: e.index }));
    }),
  );
  return { elements: list.flat(), files: out };
}
