import { exportToCanvas, restoreElements } from '@excalidraw/excalidraw';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { nameOf as base } from '../files.js';
import { useDocs } from '../view/context.js';
import { FileLink } from '../view/parts.js';
import { BoardAnswers } from './choose.js';
import { prepare } from './scene.js';
import { nameOf, targetOf } from './targets.js';
import { tiles } from './tiles.js';

/** A still picture of a whiteboard that opens it. */
export function Preview({
  path,
  text,
}: {
  path: string;
  text: string;
}): ReactNode {
  const box = useRef<HTMLSpanElement>(null);
  const docs = useDocs();
  const latest = useRef(docs);
  latest.current = docs;
  const summary = docs.get(path)?.summary;
  const [shown, setShown] = useState<{ state: string; back?: string }>({
    state: 'loading',
  });
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const scene = await prepare(text);
        const drawn = await tiles(
          restoreElements(scene.elements, null, {
            repairBindings: true,
          }).filter((e) => !e.isDeleted),
          scene.files,
          (of) => {
            const docs = latest.current;
            const hit = targetOf(docs, path, of);
            return {
              file: hit.file,
              name: hit.file ? nameOf(docs, hit.file) : of,
              src: hit.file && docs.host.files.url?.(hit.file.path),
            };
          },
        );
        const { elements } = drawn;
        if (!elements.length) {
          if (live) setShown({ state: 'empty' });
          return;
        }
        let width = 0;
        const canvas = await exportToCanvas({
          elements,
          files: drawn.files,
          appState: { ...scene.appState, exportBackground: true },
          exportPadding: 24,
          getDimensions: (w: number, h: number) => {
            const scale = Math.min(2, 2400 / Math.max(w, h));
            width = w;
            return { width: w * scale, height: h * scale, scale };
          },
        });
        if (!live || !box.current) return;
        canvas.style.width = `${width}px`;
        box.current.replaceChildren(canvas);
        setShown({ state: 'ready', back: scene.appState.viewBackgroundColor });
      } catch {
        if (live) setShown({ state: 'failed' });
      }
    })();
    return () => {
      live = false;
    };
  }, [text, path]);
  const name = base(path);
  return (
    <>
    <FileLink
      className="whiteboard-preview"
      data-preview={shown.state}
      path={path}
      aria-label={`Open ${name}${summary ? `: ${summary}` : ''}`}
      style={{ background: shown.back }}
    >
      <span
        ref={box}
        hidden={shown.state !== 'ready'}
      />
      {shown.state === 'loading' && (
        <span className="docs-sm docs-mut">Loading…</span>
      )}
      {shown.state === 'empty' && (
        <span className="docs-sm docs-mut">
          This whiteboard is empty. Open it to draw.
        </span>
      )}
      {shown.state === 'failed' && (
        <span className="docs-sm docs-mut">
          This whiteboard can't be shown.
        </span>
      )}
    </FileLink>
    <BoardAnswers path={path} text={text} />
    </>
  );
}
