import {
  CaptureUpdateAction,
  Excalidraw,
  getCommonBounds,
  getVisibleSceneBounds,
  MainMenu,
  restoreElements,
  viewportCoordsToSceneCoords,
} from '@excalidraw/excalidraw';
import type {
  ExcalidrawElement,
  ExcalidrawEmbeddableElement,
  NonDeleted,
} from '@excalidraw/excalidraw/element/types';
import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
  LibraryItems,
  UIOptions,
} from '@excalidraw/excalidraw/types';
import '@excalidraw/excalidraw/index.css';
import { Pause, Play, Plus } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { colorOf } from '../view/render.js';
import {
  cardSize,
  embedIn,
  freeSpot,
  isFileRef,
  MAX_EMBEDS,
} from '../board/model.js';
import { nameOf as base, stemOf } from '../files.js';
import type { FileEntry, Version } from '../host.js';
import { own } from '../json.js';
import type { Located } from '../tree.js';
import { kindIn, useDocs, type Index } from '../view/context.js';
import { goTo } from '../view/parts.js';
import { usePicker } from '../view/picker.js';
import { Opening, SaveNotice, SaveStatus, useSaver } from '../view/saving.js';
import { limitFor, Scheduler } from '../widgets/schedule.js';
import { Card, usePaused } from './card.js';
import { BoardChoices } from './choose.js';
import { Choices, unchosen } from './edits.js';
import {
  allowed,
  lookOf,
  newCard,
  parse,
  prepare,
  serialize,
  signature,
} from './scene.js';
import { canShow, isLive, nameOf, targetOf } from './targets.js';
import { FILE_DRAG, type BoardProps, type Selected } from './types.js';

const UI: Partial<UIOptions> = {
  canvasActions: { saveToActiveFile: false, toggleTheme: false },
};

const MENU = (
  <MainMenu>
    <MainMenu.DefaultItems.LoadScene />
    <MainMenu.DefaultItems.Export />
    <MainMenu.DefaultItems.SaveAsImage />
    <MainMenu.DefaultItems.SearchMenu />
    <MainMenu.DefaultItems.Help />
    <MainMenu.DefaultItems.ClearCanvas />
    <MainMenu.Separator />
    <MainMenu.DefaultItems.ChangeCanvasBackground />
  </MainMenu>
);

// Clear of the toolbar and the zoom controls.
const OFFSETS = { top: 90, bottom: 70, left: 30, right: 30 };

/** Shows elements whole. Excalidraw alone rounds zoom down to tenths. */
function frameOn(
  a: ExcalidrawImperativeAPI,
  list: readonly ExcalidrawElement[],
  most: number,
  animate = false,
): void {
  if (!list.length) return;
  const [x1, y1, x2, y2] = getCommonBounds(list);
  const { width, height } = a.getAppState();
  const zoom = Math.max(
    0.1,
    Math.min(
      most,
      (width - OFFSETS.left - OFFSETS.right) / Math.max(1, x2 - x1),
      (height - OFFSETS.top - OFFSETS.bottom) / Math.max(1, y2 - y1),
    ),
  );
  a.scrollToContent(list, {
    fitToViewport: true,
    minZoom: zoom,
    maxZoom: zoom,
    animate,
    canvasOffsets: OFFSETS,
  });
}
const fit = (a: ExcalidrawImperativeAPI): void =>
  frameOn(a, a.getSceneElements(), 1);

/** The file a pasted link or path names. */
function pasted(
  docs: Index,
  board: string,
  text: string,
  follow?: BoardProps['follow'],
): { file: FileEntry; hash?: string } | undefined {
  let t = text.trim();
  if (!t || t.length > 1000 || /\s/u.test(t.replace(/^!?\[[^\]]*\]/u, '')))
    return undefined;
  t =
    /^!?\[[^\]]*\]\(([^)\s]+)\)$/u.exec(t)?.[1] ??
    /^::Embed\{of="([^"]+)"\}$/u.exec(t)?.[1] ??
    t;
  const hit: Located | undefined =
    follow?.(t) ??
    (isFileRef(t) && /\.[a-z0-9]+(#.*)?$/iu.test(t)
      ? docs.locate(board, t, 'embed')
      : undefined);
  const file = hit && docs.get(hit.path);
  return canShow(docs, board, file) ? { file, hash: hit!.hash } : undefined;
}

function select(
  docs: Index,
  board: string,
  e: ExcalidrawElement,
  all: readonly ExcalidrawElement[],
): Selected {
  const shown = embedIn(e);
  const tidy = (t: string): string => t.replace(/\s+/gu, ' ').slice(0, 60);
  if (shown) {
    const { file, hash } = targetOf(docs, board, shown.of);
    return {
      id: e.id,
      type: 'embed',
      name: tidy(file ? nameOf(docs, file) : shown.of),
      ...(file ? { file, hash } : {}),
    };
  }
  const label = all.find((x) => x.type === 'text' && x.containerId === e.id);
  const name =
    e.type === 'text'
      ? e.originalText || e.text
      : e.type === 'frame'
        ? e.name || 'Frame'
        : label?.type === 'text'
          ? label.originalText || label.text
          : e.type;
  return { id: e.id, type: e.type, name: tidy(name) };
}

const touch = (): boolean => matchMedia('(pointer: coarse)').matches;

function stored(key: string): LibraryItems {
  try {
    return (
      (JSON.parse(localStorage.getItem(key) ?? '[]') as LibraryItems) ?? []
    );
  } catch {
    return [];
  }
}
function store(key: string, items: LibraryItems): void {
  try {
    localStorage.setItem(key, JSON.stringify(items));
  } catch {
    // Storage may be unavailable.
  }
}

export function Canvas(props: BoardProps): ReactNode {
  return (
    <Opening
      path={props.path}
      version={props.version}
      wait={<div className="whiteboard-wait" />}
    >
      {(id, opened, stale) => (
        <Drawing
          {...props}
          id={id}
          opened={opened}
          stale={stale}
        />
      )}
    </Opening>
  );
}

function Drawing(
  props: BoardProps & { id: string; opened: Version; stale: string },
): ReactNode {
  const {
    id,
    opened,
    stale,
    path,
    focus,
    toolbar,
    overlays,
    libraryKey = 'docs.whiteboard-library',
  } = props;
  const m = useDocs();
  const writable = !props.readOnly && Boolean(m.host.files.write);
  const { saver, state } = useSaver(id, opened, stale, props);
  const [pick, picker] = usePicker();
  const [touched, setTouched] = useState(false);
  const [problem] = useState(() => {
    try {
      parse(saver.text);
      return '';
    } catch (e) {
      return (e as Error).message;
    }
  });
  const board = useRef<ExcalidrawImperativeAPI | null>(null);
  const seen = useRef<string | null>(null);
  const latest = useRef<{
    elements: readonly ExcalidrawElement[];
    state: AppState;
    files: BinaryFiles;
  } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const model = useRef(m);
  model.current = m;
  const self = useRef(path);
  self.current = path;
  const opts = useRef(props);
  opts.current = props;
  const toast = (text: string): void => model.current.views.notify?.(text);
  const [live] = useState(() => new Scheduler());
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [widgets, setWidgets] = useState(false);
  const [paused, setPaused] = usePaused();
  const [coarse] = useState(touch);
  /** Links of the cards on this board. Only these embeddables render. */
  const links = useRef(new Set<string>());
  const note = (list: readonly ExcalidrawElement[]): void => {
    for (const e of list) if (e.link && embedIn(e)) links.current.add(e.link);
  };
  const planning = useRef<ReturnType<typeof setTimeout>>(undefined);
  const plan = useCallback(() => {
    clearTimeout(planning.current);
    planning.current = undefined;
    const a = board.current;
    if (!a) return;
    const s = a.getAppState();
    const [left, top, right, bottom] = getVisibleSceneBounds(s);
    const spots = a.getSceneElements().filter((e) => {
      const shown = embedIn(e);
      return (
        shown &&
        isLive(
          model.current,
          targetOf(model.current, self.current, shown.of).file,
        )
      );
    });
    setWidgets(spots.length > 0);
    const busy =
      (document.activeElement?.tagName === 'IFRAME' &&
        document.activeElement
          .closest('[data-card]')
          ?.getAttribute('data-card')) ||
      '';
    live.plan(
      spots,
      { left, top, right, bottom, zoom: s.zoom.value },
      opts.current.limit ?? limitFor(s.width),
      busy,
    );
  }, [live]);
  const soon = useCallback(() => {
    planning.current ??= setTimeout(plan, 200);
  }, [plan]);
  useEffect(() => {
    soon();
    return () => {
      clearTimeout(planning.current);
      planning.current = undefined;
    };
  }, [m, soon]);

  const collect = useCallback(() => {
    clearTimeout(timer.current);
    const now = latest.current;
    if (!now) return;
    latest.current = null;
    saver.edit(serialize(now.elements, now.state, now.files));
  }, [saver]);
  saver.collect = collect;
  const [choices] = useState(() => new Choices(writable));
  choices.writable = writable;
  const [camera, setCamera] = useState({ x: 0, y: 0, zoom: 1, sig: '' });
  const pinned = useRef(false);
  pinned.current = Boolean(overlays);

  const initial = useCallback(async () => {
    const scene = await prepare(saver.text);
    note(scene.elements);
    return {
      ...scene,
      scrollToContent: true,
      libraryItems: stored(libraryKey),
    };
  }, [saver, libraryKey]);

  const onChange = useCallback(
    (
      elements: readonly ExcalidrawElement[],
      s: AppState,
      files: BinaryFiles,
    ) => {
      if (s.isLoading) return;
      note(elements);
      if (pinned.current) {
        const sig = elements
          .filter(
            (e) =>
              (opts.current.overlays && own(opts.current.overlays, e.id)),
          )
          .map((e) => e.versionNonce)
          .join();
        setCamera((c) =>
          c.x === s.scrollX &&
          c.y === s.scrollY &&
          c.zoom === s.zoom.value &&
          c.sig === sig
            ? c
            : { x: s.scrollX, y: s.scrollY, zoom: s.zoom.value, sig },
        );
      }
      soon();
      const ids = Object.keys(s.selectedElementIds).filter(
        (k) => s.selectedElementIds[k],
      );
      setPicked((was) => (was.join() === ids.join() ? was : ids));
      if (!elements.every(allowed)) {
        // From a file opened or dropped onto the canvas.
        board.current?.updateScene({
          elements: elements.filter(allowed),
          captureUpdate: CaptureUpdateAction.NEVER,
        });
        return;
      }
      const sig = signature(elements, s, files);
      if (seen.current === null) {
        seen.current = sig;
        if (board.current) {
          const at = wanted.current;
          const hit = at && elements.find((e) => e.id === at);
          if (hit) zoomTo(hit.id, false);
          else fit(board.current);
        }
        return;
      }
      if (sig === seen.current) return;
      seen.current = sig;
      latest.current = { elements, state: s, files };
      setTouched(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(collect, 300);
    },

    [collect, soon],
  );

  useEffect(() => {
    const s = board.current?.getAppState();
    if (overlays && s)
      setCamera({ x: s.scrollX, y: s.scrollY, zoom: s.zoom.value, sig: '' });
  }, [overlays]);

  const wanted = useRef(focus);
  wanted.current = focus;
  const zoomTo = (id: string, animate = true): void => {
    const a = board.current;
    const e = a?.getSceneElements().find((x) => x.id === id);
    if (a && e) frameOn(a, [e], 1.25, animate);
  };
  useEffect(() => {
    if (focus && seen.current !== null) zoomTo(focus);
  }, [focus]);

  /** Puts a card on the board, at a point or in free space in view. */
  const place = (
    f: FileEntry,
    section = '',
    at?: { x: number; y: number },
  ): void => {
    const a = board.current;
    if (!a) return;
    const all = a.getSceneElementsIncludingDeleted();
    const shown = a.getSceneElements();
    if (shown.filter((e) => embedIn(e)).length >= MAX_EMBEDS)
      return toast(`A whiteboard can show at most ${MAX_EMBEDS} files.`);
    const near = model.current.refTo(self.current, f.path, 'embed');
    const of =
      section && kindIn(f) === 'document' ? `${near}#${section}` : near;
    const [width, height] = cardSize(
      f.path + (section ? `#${section}` : ''),
      f.width && f.height ? { width: f.width, height: f.height } : undefined,
    );
    const s = a.getAppState();
    const [left, top, right, bottom] = getVisibleSceneBounds(s);
    const mid = at
      ? viewportCoordsToSceneCoords({ clientX: at.x, clientY: at.y }, s)
      : { x: (left + right) / 2, y: (top + bottom) / 2 };
    let x = Math.round(mid.x - width / 2);
    let y = Math.round(mid.y - height / 2);
    const inside = (e: ExcalidrawElement): boolean =>
      mid.x >= e.x &&
      mid.x <= e.x + e.width &&
      mid.y >= e.y &&
      mid.y <= e.y + e.height;
    const frame = shown.find((e) => e.type === 'frame' && inside(e));
    if (!at) {
      const others = shown.filter(
        (e) => e.type !== 'frame' && e.type !== 'magicframe',
      );
      const clear = others.every(
        (e) =>
          x + width < e.x ||
          e.x + e.width < x ||
          y + height < e.y ||
          e.y + e.height < y,
      );
      if (!clear) {
        const inView = others.filter(
          (e) =>
            e.x < right &&
            e.x + e.width > left &&
            e.y < bottom &&
            e.y + e.height > top,
        );
        [x, y] = freeSpot(
          inView.length ? [...inView] : [...others],
          width,
          height,
        );
      }
    }
    const holds =
      frame &&
      x >= frame.x &&
      y >= frame.y &&
      x + width <= frame.x + frame.width &&
      y + height <= frame.y + frame.height;
    const card = newCard(of, { x, y, width, height }, holds ? frame.id : null);
    note([card]);
    live.choose(card.id);
    const next: ExcalidrawElement[] = [...all];
    // Excalidraw keeps a frame after what it holds.
    const i = holds ? next.findIndex((e) => e.id === frame.id) : -1;
    next.splice(i < 0 ? next.length : i, 0, card);
    a.setActiveTool({ type: 'selection' });
    a.updateScene({
      elements: next,
      appState: { selectedElementIds: { [card.id]: true } },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    if (x < left || y < top || x + width > right || y + height > bottom)
      a.scrollToContent(card, { animate: true });
  };
  const placing = useRef(place);
  placing.current = place;
  // Heard here because Excalidraw ignores pastes while the pointer is over a card.
  useEffect(() => {
    if (!writable) return;
    const paste = (e: ClipboardEvent): void => {
      const t = e.target instanceof Element ? e.target : document.body;
      if (t.closest('input, textarea, select, [contenteditable], dialog'))
        return;
      if (t !== document.body && !t.closest('.whiteboard, .board-tools'))
        return;
      if (e.clipboardData?.files.length) return;
      const hit = pasted(
        model.current,
        self.current,
        e.clipboardData?.getData('text/plain') ?? '',
        opts.current.follow,
      );
      if (!hit) return;
      e.preventDefault();
      e.stopPropagation();
      placing.current(hit.file, hit.hash);
    };
    window.addEventListener('paste', paste, true);
    return () => window.removeEventListener('paste', paste, true);
  }, [writable]);

  const showing = useRef(0);
  const show = useCallback(async (text: string, keep: boolean) => {
    const turn = ++showing.current;
    const scene = await prepare(text).catch(() => null);
    const a = board.current;
    if (!scene || !a || turn !== showing.current) return;
    const { elements, files } = scene;
    const look = lookOf(scene.appState);
    const before = a.getSceneElementsIncludingDeleted();
    const empty = !a.getSceneElements().length;
    note(elements);
    a.addFiles(Object.values(files));
    const restored = restoreElements(elements, before, {
      repairBindings: true,
    });
    const ids = new Set(restored.map((e) => e.id));
    const chosen = keep
      ? Object.fromEntries(
          Object.entries(a.getAppState().selectedElementIds).filter(([k]) =>
            ids.has(k),
          ),
        )
      : {};
    a.updateScene({
      elements: restored,
      appState: { ...look, selectedElementIds: chosen },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    if (!keep) a.history.clear();
    seen.current = signature(a.getSceneElements(), look, a.getFiles());
    if (empty) fit(a);
  }, []);
  saver.onShow = (text, merged) => {
    if (!merged) {
      clearTimeout(timer.current);
      latest.current = null;
    }
    void show(text, merged);
  };

  const handlers = useMemo(
    () => ({
      excalidrawAPI: (a: ExcalidrawImperativeAPI) => {
        board.current = a;
        choices.attach(a);
      },
      onLibraryChange: (items: LibraryItems) => store(libraryKey, items),
      onDuplicate: (
        next: readonly ExcalidrawElement[],
        prev: readonly ExcalidrawElement[],
      ) => {
        note(next);
        const old = new Set(prev.map((e) => e.id));
        const kept = next
          .filter(allowed)
          .map((e) => (old.has(e.id) ? e : unchosen(e)));
        return kept.length === next.length &&
          kept.every((e, i) => e === next[i])
          ? undefined
          : kept;
      },
      onScrollChange: () => soon(),
      // Always a plain answer: anything else lets Excalidraw's own list in.
      validateEmbeddable: (link: string) => links.current.has(link),
      onLinkOpen: (e: ExcalidrawElement, event: CustomEvent) => {
        if (embedIn(e)) return event.preventDefault();
        const link = e.link ?? '';
        const to =
          opts.current.follow?.(link) ??
          (isFileRef(link)
            ? model.current.locate(self.current, link, 'link')
            : undefined);
        if (!to) return;
        event.preventDefault();
        goTo(model.current, to.path, to.hash);
      },
    }),
    [soon, libraryKey, choices],
  );

  const acts = useRef({
    focus: (id: string) => {
      live.choose(id);
      zoomTo(id);
    },
    start: (id: string) => {
      live.choose(id);
      plan();
    },
  });

  const render = useCallback(
    (e: NonDeleted<ExcalidrawEmbeddableElement>, s: AppState) => {
      const embed = embedIn(e);
      // Never null, which would make Excalidraw load the link itself.
      if (!embed || !layer) return <div className="board-card" />;
      const chosen = Object.keys(s.selectedElementIds).filter(
        (k) => s.selectedElementIds[k],
      );
      const tool = s.activeTool.type;
      return (
        <div
          className="board-card-slot"
          data-card={e.id}
        >
          <Card
            id={e.id}
            board={self.current}
            embed={embed}
            live={live}
            layer={layer}
            direct={
              !coarse &&
              (tool === 'selection' || s.viewModeEnabled) &&
              s.cursorButton !== 'down' &&
              !s.selectedElementsAreBeingDragged &&
              !s.isResizing &&
              chosen.length <= 1
            }
            selected={Boolean(s.selectedElementIds[e.id])}
            far={Math.min(e.width, e.height) * s.zoom.value < 110}
            mark={overlays && own(overlays, e.id)?.mark}
            choices={choices}
            focus={acts.current.focus}
            start={acts.current.start}
          />
        </div>
      );
    },
    [layer, live, coarse, overlays, choices],
  );

  const all = picked.length ? (board.current?.getSceneElements() ?? []) : [];
  const chosen = all.filter((e) => picked.includes(e.id));
  const carded = chosen.length === 1 && Boolean(embedIn(chosen[0]));
  const tools = (
    <>
      <span className="docs board-tools">
        {chosen.length > 0 &&
          props.actions?.(chosen.map((e) => select(m, path, e, all)))}
        {widgets && setPaused && (
          <button
            type="button"
            className="docs-quiet docs-sm"
            aria-label={paused ? 'Run widgets' : 'Pause widgets'}
            title={paused ? 'Run widgets' : 'Pause widgets'}
            onClick={() => setPaused(!paused)}
          >
            {paused ? <Play size={14} /> : <Pause size={14} />}
          </button>
        )}
        {writable && (
          <button
            type="button"
            className="docs-btn"
            aria-label="Add to whiteboard"
            title="Add a page, widget, or image"
            onClick={() =>
              pick(path, (f) => setTimeout(() => placing.current(f), 0))
            }
          >
            <Plus size={14} />
            <span>Add</span>
          </button>
        )}
      </span>
      <SaveStatus
        state={state}
        touched={touched}
      />
    </>
  );

  if (problem)
    return (
      <p
        className="docs docs-notice whiteboard-note"
        role="alert"
      >
        This whiteboard can't be opened. {problem}
      </p>
    );

  const dragType = (d: DataTransfer): string | undefined =>
    [FILE_DRAG, props.dragType].find((t) => t && d.types.includes(t));

  return (
    <div className="docs docs-col whiteboard">
      {toolbar === undefined ? (
        <div className="board-bar">{tools}</div>
      ) : (
        toolbar && createPortal(tools, toolbar)
      )}
      <SaveNotice
        saver={saver}
        state={state}
        what="whiteboard"
      />
      <div
        className={`whiteboard-canvas${carded ? ' carded' : ''}`}
        role="region"
        aria-label="Whiteboard"
        onDragOverCapture={(e) => {
          if (writable && dragType(e.dataTransfer)) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
          }
        }}
        onDropCapture={(e) => {
          const type = dragType(e.dataTransfer);
          const dropped = type && e.dataTransfer.getData(type);
          if (!dropped) return;
          e.preventDefault();
          e.stopPropagation();
          if (!writable) return;
          const f =
            m.get(dropped) ?? m.locate('', `/${dropped}`, 'embed')?.file;
          if (canShow(m, path, f)) place(f, '', { x: e.clientX, y: e.clientY });
          else toast(`${base(dropped)} can't be shown on this whiteboard.`);
        }}
        onKeyDownCapture={(e) => {
          if (!e.metaKey && !e.ctrlKey) return;
          if (
            (e.target as Element).closest?.(
              '.board-card input, .board-card textarea',
            )
          )
            return;
          const key = e.key.toLowerCase();
          if (key === 's') {
            e.preventDefault();
            e.stopPropagation();
            void saver.flush();
          } else if (key === 'k' && props.onSearch) {
            // One selected shape takes a link. Otherwise the host searches.
            e.stopPropagation();
            if (carded || chosen.length !== 1) {
              e.preventDefault();
              props.onSearch();
            }
          }
        }}
      >
        <Excalidraw
          {...handlers}
          initialData={initial}
          onChange={onChange}
          UIOptions={UI}
          theme="light"
          name={base(stemOf(path))}
          viewModeEnabled={!writable}
          renderEmbeddable={render}
          aiEnabled={false}
          autoFocus
        >
          {MENU}
          <BoardChoices choices={choices} />
        </Excalidraw>
        {overlays && (
          <div className="board-pins">
            {(board.current?.getSceneElements() ?? []).map((e) => {
              const card = Boolean(embedIn(e));
              const o = overlays && own(overlays, e.id);
              const color = colorOf(o?.color);
              const mark = card ? null : o?.mark;
              if (!color && !mark && !o?.after) return null;
              const [x1, y1, x2, y2] = getCommonBounds([e]);
              const z = camera.zoom;
              return (
                <div
                  key={e.id}
                  className={`board-pin${color ? ' on' : ''}`}
                  data-pin={e.id}
                  style={{
                    left: (x1 + camera.x) * z,
                    top: (y1 + camera.y) * z,
                    width: (x2 - x1) * z,
                    height: (y2 - y1) * z,
                    ...(color ? { outlineColor: color } : {}),
                  }}
                >
                  {mark && (
                    <div className="board-pin-top">
                      {mark}
                    </div>
                  )}
                  {o?.after && <div className="board-pin-after">{o.after}</div>}
                </div>
              );
            })}
          </div>
        )}
        <div
          className="docs-col board-asks"
          ref={setLayer}
        />
      </div>
      {picker}
    </div>
  );
}
