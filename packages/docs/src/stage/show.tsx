// A staged deck to read, present, and print.
import { ChevronLeft, ChevronRight, MonitorSpeaker, Pause, Play, Printer, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { slideAt, type DeckModel, type DeckSlide } from '../deck/model.js';
import type { Theme } from '../deck/theme.js';
import type { Doc } from '../parse.js';
import type { Json, Props } from '../types.js';
import type { Writer } from '../writer.js';
import { useDocs } from '../view/context.js';
import { DataProblems } from '../view/data.js';
import type { DeckProps } from '../view/deck.js';
import { holdFullscreen } from '../view/fullscreen.js';
import { Nodes } from '../view/render.js';
import { Scoped, ScopeContext, useScope, type Scope } from '../view/scope.js';
import { Fit, shownDeck, Stage, Thumb, useTheme } from './stage.js';

const NOWHERE: Writer = { write: async () => undefined, flush: () => undefined };

/** The next slide shown in that direction, or `from` when there is none. */
export function step(deck: DeckModel, from: number, by: number): number {
  for (let i = from + by; i >= 0 && i < deck.slides.length; i += by) if (!deck.slides[i]!.hidden) return i;
  return from;
}
const firstShown = (deck: DeckModel): number => Math.max(0, deck.slides.findIndex((s) => !s.hidden));
const lastShown = (deck: DeckModel): number => {
  const i = deck.slides.map((s) => s.hidden).lastIndexOf(false);
  return i < 0 ? deck.slides.length - 1 : i;
};

function target(e: KeyboardEvent, deck: DeckModel, at: number, live: boolean): number | undefined {
  if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return undefined;
  const el = e.target as HTMLElement;
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName) || el.isContentEditable) return undefined;
  const next = step(deck, at, 1);
  const back = step(deck, at, -1);
  const to: Record<string, number> = { ArrowRight: next, PageDown: next, ArrowLeft: back, PageUp: back };
  if (live) {
    Object.assign(to, { ArrowDown: next, ArrowUp: back, Home: firstShown(deck), End: lastShown(deck) });
    if (!el.closest?.('button, a')) to[' '] = e.shiftKey ? back : next;
  }
  return Object.hasOwn(to, e.key) ? to[e.key] : undefined;
}

export function StagedDeck(props: DeckProps): ReactNode {
  const { doc, path, within, values, onValue, writer, outputs, presenting } = props;
  const [own, setOwn] = useState(false);
  const live = presenting ?? own;
  const [visit, setVisit] = useState<Props>({});
  useEffect(() => {
    if (!live) setVisit({});
  }, [live]);
  const held = useMemo(() => (live ? { ...values, ...visit } : values), [live, values, visit]);
  const keep = useCallback((name: string, v: Json) => {
    setVisit((c) => ({ ...c, [name]: v }));
    return true;
  }, []);
  const setLive = (on: boolean): void => {
    setOwn(on);
    props.onPresenting?.(on);
  };
  return (
    <Scoped
      {...{ doc, path, within, outputs }}
      values={held}
      onValue={live ? keep : onValue}
      writer={live ? NOWHERE : writer}
    >
      {(d) => (
        <Show
          {...props}
          doc={d}
          live={live}
          setLive={setLive}
        />
      )}
    </Scoped>
  );
}

function Show({
  doc,
  path = '',
  title: given,
  section,
  index: heldIndex,
  onIndex,
  live,
  setLive,
}: DeckProps & { doc: Doc; live: boolean; setLive: (on: boolean) => void }): ReactNode {
  const docs = useDocs();
  const s = useScope();
  const hide = docs.views.hide;
  const deck = useMemo(() => shownDeck(doc, hide), [doc, hide]);
  const { theme } = useTheme(deck, path);
  const title = given ?? deck.title;
  const [ownIndex, setOwnIndex] = useState(() => firstShown(deck));
  const index = Math.max(0, Math.min(heldIndex ?? ownIndex, deck.slides.length - 1));
  const slide = deck.slides[index]!;
  const go = (to: number): void => {
    setOwnIndex(to);
    onIndex?.(to);
  };
  const stop = (): void => setLive(false);
  const latest = useRef({ deck, index, live, go, stop });
  latest.current = { deck, index, live, go, stop };

  useEffect(() => {
    const at = section ? slideAt(latest.current.deck, section) : undefined;
    if (at) latest.current.go(at.index);
  }, [path, section]);

  // Presenting never starts on a hidden slide.
  useEffect(() => {
    const { deck, index, go } = latest.current;
    if (!live || !deck.slides[index]?.hidden) return;
    const n = step(deck, index, 1);
    go(n !== index ? n : firstShown(deck));
  }, [live]);

  const [panel, setPanel] = useState<Window | 'here' | null>(null);
  const panelNow = useRef(panel);
  panelNow.current = panel;
  const closePanel = useCallback((): void => {
    const p = panelNow.current;
    if (p && p !== 'here') p.close();
    setPanel(null);
  }, []);
  const openPanel = (): void => {
    if (panelNow.current) return closePanel();
    const w = openWindow(`Presenter view: ${title}`) ?? 'here';
    panelNow.current = w;
    setPanel(w);
    if (!live) setLive(true);
  };
  useEffect(() => {
    if (!live) closePanel();
  }, [live, closePanel]);
  useEffect(() => closePanel, [closePanel]);

  const box = useRef<HTMLDivElement>(null);
  const onKey = useCallback((e: KeyboardEvent, inside: boolean): void => {
    const { deck, index, live, go, stop } = latest.current;
    if (e.key === 'Escape' && live) return stop();
    if (!inside) {
      if (document.querySelector('dialog[open]')) return;
      if (!live && e.target !== document.body && !box.current?.contains(e.target as Node)) return;
    }
    const to = target(e, deck, index, live);
    if (to === undefined) return;
    e.preventDefault();
    go(to);
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent): void => onKey(e, false);
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onKey]);

  useEffect(() => {
    const el = box.current;
    if (!live || !el) return;
    const before = document.activeElement as HTMLElement | null;
    // A second window would end fullscreen, so the deck only covers this one.
    const release = panelNow.current ? () => undefined : holdFullscreen(el, () => !panelNow.current && latest.current.stop());
    el.focus();
    return () => {
      release();
      before?.focus();
    };
  }, [live]);

  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const strip = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const el = strip.current;
    const on = el?.children[index] as HTMLElement | undefined;
    if (el && on) el.scrollLeft = on.offsetLeft - el.offsetLeft - el.clientWidth / 3;
  }, [index, live]);

  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    if (!printing) return;
    const done = (): void => setPrinting(false);
    window.addEventListener('afterprint', done);
    let gone = false;
    void settled(document.querySelector('.st-print')).then(() => {
      if (!gone) window.print();
    });
    return () => {
      gone = true;
      window.removeEventListener('afterprint', done);
    };
  }, [printing]);

  const back = step(deck, index, -1);
  const next = step(deck, index, 1);
  const total = deck.slides.filter((x) => !x.hidden).length;
  // Neighbors stay mounted so their widgets keep running.
  const warm = [back, index, next].filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => a - b);
  const presenter = panel && (
    <Presenter
      deck={deck}
      slide={slide}
      theme={theme}
      title={title}
      go={go}
      stop={stop}
      close={closePanel}
    />
  );
  const here = panel === 'here' && live;

  return (
    <div
      ref={box}
      tabIndex={-1}
      className={`docs deck st-deck${live ? ' live' : ''}${here ? ' st-beside' : ''}`}
      role={live ? 'dialog' : undefined}
      aria-modal={live || undefined}
      aria-label={live ? `Presenting ${title}` : undefined}
      style={live ? { background: here ? undefined : theme.background } : undefined}
    >
      {!live && <DataProblems data={s.data} />}
      <div
        className="st-screen"
        onClick={(e) => {
          const el = e.target as Element;
          if (!live) return;
          if (el.closest('a[data-file]')) return stop();
          if (!el.closest('a, button, input, select, textarea, label, summary, .embed, .st-card') && !getSelection()?.toString()) go(next);
        }}
      >
        <Fit
          deck={deck}
          fill={live}
        >
          {warm.map((i) => (
            <div
              key={deck.slides[i]!.id + i}
              className={`st-slot${i === index ? ' on' : ''}`}
              aria-hidden={i !== index || undefined}
              inert={i !== index || undefined}
            >
              <Stage
                deck={deck}
                slide={deck.slides[i]!}
                theme={theme}
                title={title}
                mode={live ? 'present' : 'view'}
                layer={layer ?? undefined}
              />
            </div>
          ))}
        </Fit>
      </div>
      <div
        className="st-layer"
        ref={setLayer}
      />
      {here ? (
        presenter
      ) : (
        <nav
          className="k-deck-nav"
          aria-label="Slides"
        >
          <button
            type="button"
            aria-label="Previous slide"
            title="Previous slide"
            disabled={back === index}
            onClick={() => go(back)}
          >
            <ChevronLeft size={16} />
          </button>
          <span
            className="k-count"
            aria-live="polite"
          >
            {slide.hidden ? 'Hidden' : `${slide.number} / ${total}`}
          </span>
          <button
            type="button"
            aria-label="Next slide"
            title="Next slide"
            disabled={next === index}
            onClick={() => go(next)}
          >
            <ChevronRight size={16} />
          </button>
          {live ? (
            <>
              <button
                type="button"
                aria-label="Presenter view"
                title="Presenter view"
                onClick={openPanel}
              >
                <MonitorSpeaker size={15} />
              </button>
              <button
                type="button"
                className="k-exit"
                onClick={stop}
              >
                Exit
              </button>
            </>
          ) : (
            <>
              <ol
                className="k-strip"
                ref={strip}
              >
                {deck.slides.map((x) => (
                  <li key={x.index}>
                    <button
                      type="button"
                      className={x.hidden ? 'st-off' : undefined}
                      aria-current={x.index === index ? 'step' : undefined}
                      title={x.hidden ? `${x.title} (hidden)` : x.title}
                      onClick={() => go(x.index)}
                    >
                      <span>{x.hidden ? '–' : x.number}</span>
                      {x.title || title}
                    </button>
                  </li>
                ))}
              </ol>
              <span className="docs-grow" />
              <button
                type="button"
                className="st-tool"
                title="Presenter view"
                aria-label="Presenter view"
                onClick={openPanel}
              >
                <MonitorSpeaker size={15} />
                <span>Presenter view</span>
              </button>
              <button
                type="button"
                className="st-tool"
                title="Print or save as PDF"
                aria-label="Print or save as PDF"
                disabled={printing}
                onClick={() => setPrinting(true)}
              >
                <Printer size={15} />
                <span>{printing ? 'Preparing…' : 'PDF'}</span>
              </button>
            </>
          )}
        </nav>
      )}
      {!live && slide.notes.length > 0 && (
        <aside
          className="doc-flow k-notes"
          aria-label="Speaker notes"
        >
          <b>Speaker notes</b>
          <Nodes nodes={slide.notes} />
        </aside>
      )}
      {panel && panel !== 'here' && (
        <Popup
          win={panel}
          scope={s}
          onKey={(e) => onKey(e, true)}
          onClose={() => setPanel(null)}
        >
          {presenter}
        </Popup>
      )}
      {printing &&
        createPortal(
          <div className="docs st-print">
            <style>{`@page { size: ${deck.width}px ${deck.height}px; margin: 0; }`}</style>
            {deck.slides
              .filter((x) => !x.hidden)
              .map((x) => (
                <div
                  key={x.index}
                  className="st-page"
                >
                  <Stage
                    deck={deck}
                    slide={x}
                    theme={theme}
                    title={title}
                    still
                  />
                </div>
              ))}
          </div>,
          document.body,
        )}
    </div>
  );
}

/** Waits briefly for images and embedded files before printing. */
async function settled(root: Element | null): Promise<void> {
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  if (!root) return;
  const until = Date.now() + 5000;
  await wait(150);
  while (Date.now() < until) {
    const imgs = Array.from(root.querySelectorAll('img'));
    for (const i of imgs) i.loading = 'eager';
    const busy =
      imgs.some((i) => !i.complete) ||
      Array.from(root.querySelectorAll('.doc-muted, .whiteboard-preview')).some((e) => e.textContent === 'Loading…');
    if (!busy) break;
    await wait(150);
  }
  await wait(100);
}

function openWindow(title: string): Window | null {
  let w: Window | null = null;
  try {
    w = window.open('', '_blank', 'popup,width=1180,height=760');
  } catch {
    return null;
  }
  if (!w) return null;
  try {
    const d = w.document;
    d.title = title;
    for (const n of Array.from(document.querySelectorAll('style, link[rel="stylesheet"]'))) d.head.appendChild(d.importNode(n, true));
    d.documentElement.className = document.documentElement.className;
    d.body.className = 'st-window';
    return w;
  } catch {
    w.close();
    return null;
  }
}

function Popup({
  win,
  scope,
  onKey,
  onClose,
  children,
}: {
  win: Window;
  scope: Scope;
  onKey: (e: KeyboardEvent) => void;
  onClose: () => void;
  children: ReactNode;
}): ReactNode {
  const latest = useRef({ onKey, onClose });
  latest.current = { onKey, onClose };
  useEffect(() => {
    const key = (e: KeyboardEvent): void => latest.current.onKey(e);
    const gone = (): void => latest.current.onClose();
    const leave = (): void => win.close();
    win.addEventListener('keydown', key);
    win.addEventListener('pagehide', gone);
    window.addEventListener('pagehide', leave);
    return () => {
      win.removeEventListener('keydown', key);
      win.removeEventListener('pagehide', gone);
      window.removeEventListener('pagehide', leave);
    };
  }, [win]);
  return createPortal(<ScopeContext.Provider value={scope}>{children}</ScopeContext.Provider>, win.document.body);
}

export const clock = (ms: number): string => {
  const t = Math.floor(ms / 1000);
  const two = (n: number): string => String(n).padStart(2, '0');
  const h = Math.floor(t / 3600);
  return `${h ? `${h}:` : ''}${two(Math.floor(t / 60) % 60)}:${two(t % 60)}`;
};

function Timer(): ReactNode {
  const [spent, setSpent] = useState(0);
  const [since, setSince] = useState<number | null>(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  const total = spent + (since === null ? 0 : Math.max(0, now - since));
  return (
    <div className="st-timer">
      <output aria-label="Elapsed time">{clock(total)}</output>
      <button
        type="button"
        className="docs-icon"
        aria-label={since === null ? 'Resume timer' : 'Pause timer'}
        title={since === null ? 'Resume' : 'Pause'}
        onClick={() => {
          const t = Date.now();
          setNow(t);
          if (since === null) setSince(t);
          else {
            setSpent(spent + t - since);
            setSince(null);
          }
        }}
      >
        {since === null ? <Play size={15} /> : <Pause size={15} />}
      </button>
      <button
        type="button"
        className="docs-icon"
        aria-label="Reset timer"
        title="Reset"
        onClick={() => {
          const t = Date.now();
          setSpent(0);
          setNow(t);
          if (since !== null) setSince(t);
        }}
      >
        <RotateCcw size={15} />
      </button>
      <span className="docs-mut st-now">{new Date(now).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
    </div>
  );
}

function Presenter({
  deck,
  slide,
  theme,
  title,
  go,
  stop,
  close,
}: {
  deck: DeckModel;
  slide: DeckSlide;
  theme: Theme;
  title: string;
  go: (i: number) => void;
  stop: () => void;
  close: () => void;
}): ReactNode {
  const back = step(deck, slide.index, -1);
  const next = step(deck, slide.index, 1);
  const total = deck.slides.filter((x) => !x.hidden).length;
  const [size, setSize] = useState(22);
  return (
    <div
      className="docs st-presenter"
      role="region"
      aria-label="Presenter view"
    >
      <header className="st-pbar">
        <Timer />
        <span className="docs-grow" />
        <button
          type="button"
          className="docs-btn"
          aria-label="Previous slide"
          disabled={back === slide.index}
          onClick={() => go(back)}
        >
          <ChevronLeft size={16} />
        </button>
        <span className="k-count">
          {slide.number} / {total}
        </span>
        <button
          type="button"
          className="docs-btn"
          aria-label="Next slide"
          disabled={next === slide.index}
          onClick={() => go(next)}
        >
          <ChevronRight size={16} />
        </button>
        <button
          type="button"
          className="docs-btn"
          onClick={close}
        >
          Close view
        </button>
        <button
          type="button"
          className="docs-btn primary"
          onClick={stop}
        >
          End show
        </button>
      </header>
      <div className="st-pgrid">
        <div className="st-pnow">
          <h3>Now</h3>
          <Thumb
            key={slide.index}
            deck={deck}
            slide={slide}
            theme={theme}
            title={title}
          />
        </div>
        <div className="st-pnext">
          <h3>Next</h3>
          {next !== slide.index ? (
            <Thumb
              key={next}
              deck={deck}
              slide={deck.slides[next]!}
              theme={theme}
              title={title}
            />
          ) : (
            <p
              className="st-end"
              style={{ aspectRatio: `${deck.width} / ${deck.height}` }}
            >
              End of deck
            </p>
          )}
        </div>
        <div className="st-pnotes">
          <div className="docs-row">
            <h3 className="docs-grow">Notes</h3>
            <button
              type="button"
              className="docs-icon"
              aria-label="Smaller notes"
              onClick={() => setSize(Math.max(14, size - 2))}
            >
              A−
            </button>
            <button
              type="button"
              className="docs-icon"
              aria-label="Larger notes"
              onClick={() => setSize(Math.min(44, size + 2))}
            >
              A+
            </button>
          </div>
          <div
            className="doc-flow"
            style={{ fontSize: size }}
          >
            {slide.notes.length ? <Nodes nodes={slide.notes} /> : <p className="docs-faint">No notes for this slide.</p>}
          </div>
        </div>
      </div>
    </div>
  );
}
