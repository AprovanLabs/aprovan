import {
  lazy,
  useContext,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { frameIn } from '../board/frames.js';
import { live, readBoard } from '../board/model.js';
import { kindIn, type FileProps, type FileView } from '../view/context.js';
import { Layer, Staging, type WidgetContext } from '../view/placed.js';
import { Guard } from '../view/parts.js';
import type { BoardProps } from './types.js';

// Replaced by `boardAssets` in the app's build.
declare const __DOCS_BOARD_ASSETS__: string;
let assets: string | undefined;
try {
  assets = __DOCS_BOARD_ASSETS__;
} catch {
  // Not built with `boardAssets`.
}

/** Where Excalidraw's fonts are served, ending in `/`. Call before a board loads. */
export function setBoardAssets(url: string): void {
  assets = url;
}

function load<T>(get: () => Promise<T>): Promise<T> {
  // Set before Excalidraw runs, since it reads this as it starts.
  if (assets)
    (window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH =
      assets;
  return get();
}

/** Excalidraw loads only when a whiteboard is shown. */
const LazyCanvas = lazy(() =>
  load(() => import('./canvas.js')).then((m) => ({ default: m.Canvas })),
);
const LazyPreview = lazy(() =>
  load(() => import('./preview.js')).then((m) => ({ default: m.Preview })),
);

const LazyFrame = lazy(() =>
  load(() => import('./frame.js')).then((m) => ({ default: m.Frame })),
);

/** A still picture of a whiteboard, or of one of its frames, drawn once it nears the screen. */
export function BoardPreview({
  frame,
  context,
  ...props
}: {
  path: string;
  text: string;
  frame?: string;
  context?: Partial<WidgetContext>;
}): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const still = useContext(Staging) === 'still';
  const [near, setNear] = useState(still);
  useEffect(() => {
    if (near || !box.current) return;
    const io = new IntersectionObserver(
      (es) => es.some((e) => e.isIntersecting) && setNear(true),
      { rootMargin: '300px' },
    );
    io.observe(box.current);
    return () => io.disconnect();
  }, [near]);
  const wait = (
    <div className="whiteboard-preview docs-sm docs-mut">Loading…</div>
  );
  return (
    <div ref={box}>
      {near ? (
        <Guard
          fallback={
            <div className="whiteboard-preview docs-sm docs-mut">
              This whiteboard couldn't load.
            </div>
          }
        >
          <Suspense fallback={wait}>
            {frame ? (
              <LazyFrame
                {...props}
                frame={frame}
                context={context}
              />
            ) : (
              <LazyPreview {...props} />
            )}
          </Suspense>
        </Guard>
      ) : (
        wait
      )}
    </div>
  );
}

/** A whiteboard to draw on. It saves through the host. */
export function Board(props: BoardProps): ReactNode {
  return (
    <Guard
      fallback={
        <p
          className="docs docs-notice whiteboard-note"
          role="alert"
        >
          The whiteboard couldn't load. Reload the page to try again.
        </p>
      }
    >
      <Suspense
        fallback={
          <div
            className="whiteboard-wait docs-mut"
            role="status"
          >
            Loading…
          </div>
        }
      >
        <LazyCanvas {...props} />
      </Suspense>
    </Guard>
  );
}

function Embedded({ file, text, hash, context, layer }: FileProps): ReactNode {
  let frame = hash;
  // Outside a slide, a fragment naming something else shows the whole board.
  if (hash && !context) {
    const d = readBoard(text);
    if (d && !frameIn(live(d) as { id: string; type: string }[], hash)) frame = undefined;
  }
  return (
    <Layer.Provider value={layer}>
      <BoardPreview
        path={file.path}
        text={text}
        frame={frame}
        context={context}
      />
    </Layer.Provider>
  );
}

/** Shows embedded whiteboards. Add it to `views.files`. */
export const boards: FileView = {
  shows: (f) => kindIn(f) === 'whiteboard',
  render: Embedded,
};
