import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { isStaged } from '../deck/model.js';
import { describe } from '../outline.js';
import { StagedDeck } from '../stage/show.js';
import { useDocs } from './context.js';
import { hasHeading } from './embed.js';
import { holdFullscreen } from './fullscreen.js';
import { slidesOf } from './outline.js';
import { Nodes } from './render.js';
import type { Doc } from '../parse.js';
import { Scoped, type ScopeProps } from './scope.js';

export interface DeckProps extends ScopeProps {
  title?: string;
  /** Opens the slide that holds this section. */
  section?: string;
  /** The slide shown, when the host keeps track of it. */
  index?: number;
  onIndex?: (index: number) => void;
  /** Whether the deck covers the whole screen. */
  presenting?: boolean;
  onPresenting?: (on: boolean) => void;
}

/** A slide deck, shown in the page or across the whole screen. */
export function Deck(props: DeckProps): ReactNode {
  const { doc, path, within, editing, values, onValue, writer } =
    props as DeckProps & ScopeProps;
  const docs = useDocs();
  const read = typeof doc === 'string' ? docs.read(doc) : 'rev' in doc ? docs.read(doc.text) : doc;
  if (isStaged(read)) return <StagedDeck {...props} />;
  return (
    <Scoped {...{ doc, path, within, editing, values, onValue, writer }}>
      {(d) => (
        <DeckBody
          {...props}
          doc={d}
        />
      )}
    </Scoped>
  );
}

function DeckBody({
  title: given,
  section,
  index: heldIndex,
  onIndex,
  presenting,
  onPresenting,
  ...rest
}: DeckProps & { doc: Doc }): ReactNode {
  const docs = useDocs();
  const { doc } = rest;
  const title = given ?? describe(doc).title;
  const hide = docs.views.hide;
  const slides = useMemo(() => slidesOf(doc, title, hide), [doc, title, hide]);
  const [ownIndex, setOwnIndex] = useState(0);
  const [ownLive, setOwnLive] = useState(false);
  const live = presenting ?? ownLive;
  const last = slides.length - 1;
  const index = Math.max(0, Math.min(heldIndex ?? ownIndex, last));
  const go = (to: number): void => {
    const at = Math.max(0, Math.min(to, last));
    setOwnIndex(at);
    onIndex?.(at);
  };
  const stop = (): void => {
    setOwnLive(false);
    onPresenting?.(false);
  };
  const latest = useRef({ index, live, go, stop, slides });
  latest.current = { index, live, go, stop, slides };

  useEffect(() => {
    if (!section) return;
    const at = latest.current.slides.findIndex((s) =>
      s.sections.includes(section),
    );
    if (at >= 0) latest.current.go(at);
  }, [rest.path, section]);

  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      const { index, live, go, stop, slides } = latest.current;
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (e.key === 'Escape' && live) return stop();
      const el = e.target as HTMLElement;
      if (
        ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName) ||
        el.isContentEditable ||
        document.querySelector('dialog[open]')
      )
        return;
      if (!live && el !== document.body && !box.current?.contains(el)) return;
      const onControl = Boolean(el.closest?.('button, a'));
      const to: Record<string, number> = {
        ArrowRight: index + 1,
        PageDown: index + 1,
        ArrowLeft: index - 1,
        PageUp: index - 1,
        ...(live
          ? {
              ArrowDown: index + 1,
              ArrowUp: index - 1,
              Home: 0,
              End: slides.length - 1,
              ...(onControl ? {} : { ' ': index + (e.shiftKey ? -1 : 1) }),
            }
          : {}),
      };
      if (!Object.hasOwn(to, e.key)) return;
      e.preventDefault();
      go(to[e.key]!);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  useEffect(() => {
    const el = box.current;
    if (!live || !el) return;
    const before = document.activeElement as HTMLElement | null;
    // Without fullscreen the deck still covers the window.
    const release = holdFullscreen(el, () => latest.current.stop());
    el.focus();
    return () => {
      release();
      before?.focus();
    };
  }, [live]);

  const strip = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const el = strip.current;
    const on = el?.children[index] as HTMLElement | undefined;
    if (el && on)
      el.scrollLeft = on.offsetLeft - el.offsetLeft - el.clientWidth / 3;
  }, [index, live]);

  const slide = slides[index]!;
  return (
    <div
      ref={box}
      tabIndex={-1}
      className={`docs deck${live ? ' live' : ''}`}
      role={live ? 'dialog' : undefined}
      aria-modal={live || undefined}
      aria-label={live ? `Presenting ${title}` : undefined}
    >
      <>
        <div className={`k-deck${live ? ' k-show' : ''}`}>
          <div
            className="k-stage"
            onClick={(e) => {
              const el = e.target as Element;
              if (!live) return;
              if (el.closest('a[data-file]')) return stop();
              if (
                !el.closest(
                  'a, button, input, select, textarea, label, summary, .embed',
                ) &&
                !getSelection()?.toString()
              )
                go(index + 1);
            }}
          >
            <section
              key={index}
              className={`doc-flow k-slide${slide.cover ? ' k-cover' : ''}`}
              aria-label={`Slide ${index + 1}: ${slide.title}`}
            >
              {slide.cover && !hasHeading(slide.nodes) && <h1>{title}</h1>}
              <Nodes nodes={slide.nodes} />
            </section>
          </div>
          <nav
            className="k-deck-nav"
            aria-label="Slides"
          >
            <button
              type="button"
              aria-label="Previous slide"
              title="Previous slide"
              disabled={index === 0}
              onClick={() => go(index - 1)}
            >
              <ChevronLeft size={16} />
            </button>
            <span
              className="k-count"
              aria-live="polite"
            >
              {index + 1} / {slides.length}
            </span>
            <button
              type="button"
              aria-label="Next slide"
              title="Next slide"
              disabled={index === last}
              onClick={() => go(index + 1)}
            >
              <ChevronRight size={16} />
            </button>
            {live ? (
              <button
                type="button"
                className="k-exit"
                onClick={stop}
              >
                Exit
              </button>
            ) : (
              <ol
                className="k-strip"
                ref={strip}
              >
                {slides.map((s, i) => (
                  <li key={i}>
                    <button
                      type="button"
                      aria-current={i === index ? 'step' : undefined}
                      title={s.title}
                      onClick={() => go(i)}
                    >
                      <span>{i + 1}</span>
                      {s.title}
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </nav>
          {!live && slide.notes.length > 0 && (
            <aside
              className="doc-flow k-notes"
              aria-label="Speaker notes"
            >
              <b>Speaker notes</b>
              <Nodes nodes={slide.notes} />
            </aside>
          )}
        </div>
      </>
    </div>
  );
}
