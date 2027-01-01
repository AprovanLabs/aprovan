// One frame of a whiteboard, without its outline.
import { exportToCanvas, restoreElements } from '@excalidraw/excalidraw';
import type { ExcalidrawElement, ExcalidrawFrameLikeElement } from '@excalidraw/excalidraw/element/types';
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { frameIn } from '../board/frames.js';
import { embedIn, ends, type BoardEmbed } from '../board/model.js';
import { isMarkdown, isMedia } from '../files.js';
import { kindIn, useDocs } from '../view/context.js';
import { FileContent, viewFor } from '../view/embed.js';
import { FileLink } from '../view/parts.js';
import { Layer, type WidgetContext } from '../view/placed.js';
import { limitFor } from '../widgets/schedule.js';
import { prepare } from './scene.js';
import { isLive, nameOf, targetOf } from './targets.js';
import { tiles } from './tiles.js';

interface Held {
  id: string;
  embed: BoardEmbed;
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Drawn {
  w: number;
  h: number;
  back?: string;
  cards: Held[];
}

/** What a frame holds, with arrows between its contents. */
function inside(all: ExcalidrawElement[], frame: ExcalidrawElement): ExcalidrawElement[] {
  const ids = new Set(all.filter((e) => e.frameId === frame.id).map((e) => e.id));
  for (const e of all) {
    const to = ends(e);
    if (to.length === 2 && to.every((t) => ids.has(t))) ids.add(e.id);
  }
  return all.filter(
    (e) => e === frame || ids.has(e.id) || (e.type === 'text' && e.containerId !== null && ids.has(e.containerId)),
  );
}

export function Frame({
  path,
  text,
  frame,
  context,
}: {
  path: string;
  text: string;
  frame: string;
  context?: Partial<WidgetContext>;
}): ReactNode {
  const docs = useDocs();
  const latest = useRef(docs);
  latest.current = docs;
  const layer = useContext(Layer);
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<Drawn | 'loading' | 'missing' | 'failed'>('loading');
  const live = context?.mode === 'present';
  useEffect(() => {
    let on = true;
    void (async () => {
      try {
        const scene = await prepare(text);
        const all = restoreElements(scene.elements, null, { repairBindings: true }).filter((e) => !e.isDeleted) as ExcalidrawElement[];
        const f = frameIn(all as (ExcalidrawElement & { name?: string | null })[], frame);
        if (!f) {
          if (on) setState('missing');
          return;
        }
        const held = inside(all, f);
        const cards: Held[] = [];
        let left = limitFor(window.innerWidth);
        if (live)
          for (const e of held) {
            const embed = embedIn(e);
            const file = embed && targetOf(latest.current, path, embed.of).file;
            if (!embed || !file || kindIn(file) === 'image' || kindIn(file) === 'whiteboard') continue;
            if (isLive(latest.current, file) && left-- <= 0) continue;
            cards.push({ id: e.id, embed, x: e.x - f.x, y: e.y - f.y, w: e.width, h: e.height });
          }
        const drawn = await tiles(held, scene.files, (of) => {
          const docs = latest.current;
          const hit = targetOf(docs, path, of);
          return {
            file: hit.file,
            name: hit.file ? nameOf(docs, hit.file) : of,
            src: hit.file && docs.host.files.url?.(hit.file.path),
          };
        });
        const canvas = await exportToCanvas({
          elements: drawn.elements,
          files: drawn.files,
          exportingFrame: f as unknown as ExcalidrawFrameLikeElement,
          appState: { ...scene.appState, exportBackground: true },
          getDimensions: (w: number, h: number) => {
            const scale = Math.min(2, 2560 / Math.max(w, h));
            return { width: w * scale, height: h * scale, scale };
          },
        });
        if (!on || !box.current) return;
        box.current.replaceChildren(canvas);
        setState({ w: f.width, h: f.height, back: scene.appState.viewBackgroundColor, cards });
      } catch {
        if (on) setState('failed');
      }
    })();
    return () => {
      on = false;
    };
  }, [text, path, frame, live]);

  const d = typeof state === 'object' ? state : undefined;
  // On a stage the frame fills its box. Elsewhere it takes the width.
  const fit = context?.layout === 'box' && context.width && context.height && d ? Math.min(context.width / d.w, context.height / d.h) : 0;
  const picture = (
    <div
      ref={box}
      className="board-frame-art"
    />
  );
  // The art keeps its place in the tree, so the canvas survives a mode change.
  return (
    <div
      className="board-frame"
      data-preview={d ? 'ready' : (state as string)}
      style={{ background: d?.back }}
    >
      {!d && (
        <span className="docs-sm docs-mut">
          {state === 'loading' ? 'Loading…' : state === 'missing' ? `There's no frame ${frame} on this whiteboard.` : "This whiteboard can't be shown."}
        </span>
      )}
      <div
        className="board-frame-in"
        hidden={!d}
        style={d ? (fit ? { width: d.w * fit, height: d.h * fit } : { width: d.w, aspectRatio: `${d.w} / ${d.h}` }) : undefined}
      >
        {picture}
        {!live && (
          <FileLink
            className="board-frame-open"
            path={path}
            hash={frame}
            aria-label={`Open ${frame}`}
          >
            {null}
          </FileLink>
        )}
        {d &&
          fit > 0 &&
          d.cards.map((c) => {
            const { file, hash } = targetOf(docs, path, c.embed.of);
            if (!file) return null;
            const kind = kindIn(file);
            const view = viewFor(docs, file);
            const fills = view?.live || view?.framed || isMedia(kind);
            return (
              <section
                key={c.id}
                className="board-card st-card"
                aria-label={`Embedded ${file.path}`}
                style={{ left: c.x * fit, top: c.y * fit, width: c.w, height: c.h, transform: `scale(${fit})` }}
              >
                <div className={fills ? 'board-card-body' : `board-card-scroll${isMarkdown(kind) ? ' board-card-doc' : ''}`}>
                  <FileContent
                    file={file}
                    hash={hash}
                    inputs={c.embed.props}
                    place="card"
                    within={[path]}
                    layer={layer}
                    context={{ layout: 'box', width: c.w, height: c.h, mode: 'present' }}
                    placement={{ from: path, id: c.id }}
                  />
                </div>
              </section>
            );
          })}
      </div>
    </div>
  );
}
