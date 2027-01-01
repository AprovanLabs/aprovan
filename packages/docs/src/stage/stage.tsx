// Draws one slide on the fixed stage, scaled to fit.
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { isCore } from '../blocks.js';
import { isColor } from '../deck/blocks.js';
import { footerOf, type Rect } from '../deck/layouts.js';
import { readDeck, type DeckArea, type DeckModel, type DeckSlide } from '../deck/model.js';
import { mix, over, themeOf, THEMES, type Theme } from '../deck/theme.js';
import { own } from '../json.js';
import { isBlock, type Doc, type Node } from '../parse.js';
import { kindIn, useDocs, useFile } from '../view/context.js';
import { hiddenIn, isQuiet, type Hide } from '../view/outline.js';
import { ContextScope, Layer, Staging, type WidgetContext } from '../view/placed.js';
import { Nodes } from '../view/render.js';
import { useScope, type Scope } from '../view/scope.js';

const useLayout = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** The deck as shown, without nodes the host hides. */
export function shownDeck(doc: Doc, hide?: Hide): DeckModel {
  const gone = hiddenIn(doc.children, doc, hide);
  return readDeck(gone.size ? { ...doc, children: doc.children.filter((n) => !gone.has(n)) } : doc)!;
}

export function useTheme(deck: DeckModel, path: string): { theme: Theme; missing: boolean } {
  const docs = useDocs();
  const custom = deck.theme !== 'light' && deck.theme !== 'dark';
  const file = custom ? docs.locate(path, deck.theme, 'embed')?.file : undefined;
  const { version, error } = useFile(file && kindIn(file) === 'document' ? file : undefined);
  const text = version?.text;
  const theme = useMemo(() => themeOf(deck.theme, text === undefined ? undefined : docs.read(text)), [deck.theme, text, docs]);
  return { theme, missing: custom && (!file || kindIn(file) !== 'document' || Boolean(error)) };
}

/** The address of an image a deck names. */
export function imageUrl(s: Scope, ref: string | undefined): string | undefined {
  if (!ref) return undefined;
  const file = s.docs.locate(s.path, ref, 'embed')?.file;
  return file && kindIn(file) === 'image' ? s.docs.host.files.url?.(file.path) : undefined;
}

export function themeVars(t: Theme): CSSProperties {
  const m = (x: number): string => mix(t.background, t.text, x);
  return {
    '--docs-bg': t.background,
    '--docs-fg': t.text,
    '--docs-fg2': m(0.82),
    '--docs-text': m(0.92),
    '--docs-mut': t.muted,
    '--docs-faint': mix(t.muted, t.background, 0.35),
    '--docs-line': m(0.12),
    '--docs-soft': m(0.05),
    '--docs-side': m(0.025),
    '--docs-font': t.font,
    '--docs-accent': t.accent,
    '--docs-heading': t.headingFont,
    colorScheme: t.scheme,
  } as CSSProperties;
}

export const box = (r: Rect): CSSProperties => ({ left: r.x, top: r.y, width: r.w, height: r.h });

/** Scales the stage to the width available, and to the height when `fill`. */
export function Fit({
  deck,
  fill = false,
  className = '',
  children,
}: {
  deck: DeckModel;
  fill?: boolean;
  className?: string;
  children: ReactNode;
}): ReactNode {
  const outer = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  const { width, height } = deck;
  useLayout(() => {
    const el = outer.current;
    if (!el) return;
    const measure = (): void => {
      const w = el.clientWidth / width;
      const k = fill ? Math.min(w, el.clientHeight / height) : w;
      if (k > 0) setScale(k);
    };
    measure();
    const View = el.ownerDocument.defaultView ?? window;
    const ro = new View.ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [width, height, fill]);
  return (
    <div
      ref={outer}
      className={`st-fit${fill ? ' fill' : ''} ${className}`.trim()}
      style={fill ? undefined : { aspectRatio: `${width} / ${height}` }}
    >
      <div
        className="st-scaled"
        style={{ width, height, transform: `scale(${scale || 0.5})`, '--st-unscale': 1 / (scale || 0.5), ...(scale ? {} : { visibility: 'hidden' }) } as CSSProperties}
      >
        {children}
      </div>
    </div>
  );
}

const seen = (nodes: Node[]): Node[] => nodes.filter((n) => !isQuiet(n));

/** Whether an area holds one embed or image and nothing else. */
export function solo(s: Scope, nodes: Node[]): 'embed' | 'image' | undefined {
  const all = seen(nodes);
  if (all.length !== 1) return undefined;
  const n = all[0]!;
  if (isBlock(n)) {
    if (n.broken) return undefined;
    if (n.name === 'Embed') return 'embed';
    const host = s.docs.views.blocks && own(s.docs.views.blocks, n.name);
    return !isCore(n.name) && !host && s.imports && own(s.imports, n.name) ? 'embed' : undefined;
  }
  const kids = n.type === 'paragraph' ? (n.children ?? []) : [];
  return kids.length === 1 && (kids[0]!.type === 'image' || kids[0]!.type === 'imageReference') ? 'image' : undefined;
}

/** Long headings step down so they fit. */
export function headingSize(slide: DeckSlide, title: string): number {
  const { heading, headingSize: size } = slide.shape;
  if (!heading) return size;
  let px = size;
  while (px > 26) {
    const per = Math.max(1, Math.floor(heading.w / (px * 0.54)));
    if (Math.ceil(title.length / per) * px * 1.15 <= heading.h) break;
    px -= 2;
  }
  return px;
}

export interface Editing {
  heading?: ReactNode;
  /** Draws an area's content in place of the rendered one. */
  area?: (a: DeckArea, i: number, drawn: ReactNode) => ReactNode;
  /** Empty slots to offer. */
  extra?: DeckArea[];
  onOverflow?: (over: boolean) => void;
}

function Area({
  area,
  context,
  layer,
  watch,
  children,
}: {
  area: DeckArea;
  context: Partial<WidgetContext>;
  layer?: HTMLElement;
  watch?: (over: boolean) => void;
  children: ReactNode;
}): ReactNode {
  const s = useScope();
  const kind = solo(s, area.nodes);
  const el = useRef<HTMLDivElement>(null);
  const tell = useRef(watch);
  tell.current = watch;
  const on = Boolean(watch) && !kind;
  useEffect(() => {
    const box = el.current;
    if (!on || !box) return;
    const check = (): void => {
      const inner = (box.querySelector(':scope > .st-part .prose') as HTMLElement | null) ?? box;
      const kids = (Array.from(inner.children) as HTMLElement[]).filter((c) => c.textContent || c.querySelector('img, video, canvas, iframe, hr'));
      const last = kids.at(-1);
      if (!last) return tell.current?.(false);
      const r = box.getBoundingClientRect();
      const k = box.clientHeight ? r.height / box.clientHeight : 1;
      tell.current?.((last.getBoundingClientRect().bottom - r.bottom) / (k || 1) > 4);
    };
    check();
    const ro = new ResizeObserver(check);
    const mo = new MutationObserver(check);
    ro.observe(box);
    for (const c of Array.from(box.querySelectorAll(':scope > *, .prose'))) ro.observe(c);
    mo.observe(box, { childList: true, subtree: true, characterData: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
      tell.current?.(false);
    };
  }, [on]);
  return (
    <div
      ref={el}
      className={`st-area doc-flow${kind ? ` st-${kind}` : ''}${area.slot ? '' : ' st-free'}`}
      data-slot={area.slot}
      style={box(area.rect)}
    >
      <ContextScope value={context}>
        <Layer.Provider value={kind === 'embed' ? layer : undefined}>{children}</Layer.Provider>
      </ContextScope>
    </div>
  );
}

/** One slide at full stage size. */
export function Stage({
  deck,
  slide,
  theme,
  title,
  mode = 'view',
  still = false,
  layer,
  edit,
}: {
  deck: DeckModel;
  slide: DeckSlide;
  theme: Theme;
  /** Shown on a cover without a heading. */
  title?: string;
  mode?: WidgetContext['mode'];
  still?: boolean;
  layer?: HTMLElement;
  edit?: Editing;
}): ReactNode {
  const s = useScope();
  const outer = useContext(Staging);
  const bg = slide.background;
  const image = bg && !isColor(bg) ? imageUrl(s, bg) : undefined;
  const t = useMemo(() => (bg && isColor(bg) ? over(theme, bg) : theme), [theme, bg]);
  const { shape } = slide;
  const foot = footerOf(deck.size);
  const logo = imageUrl(s, deck.logo);
  const name = slide.heading || !slide.cover ? slide.title : (title ?? slide.title);
  const areas = edit?.extra ? [...slide.areas, ...edit.extra] : slide.areas;
  const over_ = useRef(new Set<number>());
  const report = edit?.onOverflow;
  const watch = (i: number) =>
    report &&
    ((o: boolean): void => {
      if (o) over_.current.add(i);
      else over_.current.delete(i);
      report(over_.current.size > 0);
    });
  return (
    <section
      className={`st-stage st-${slide.layout}${image ? ' st-pictured' : ''}${edit ? ' st-editing' : ''}`}
      data-scheme={t.scheme}
      aria-label={still ? undefined : `Slide ${slide.index + 1}: ${name}`}
      aria-hidden={still || undefined}
      inert={still || undefined}
      style={{
        ...themeVars(t),
        width: deck.width,
        height: deck.height,
        fontSize: shape.bodySize,
        textAlign: shape.align,
        ...(image ? { backgroundImage: `url(${JSON.stringify(image)})` } : {}),
      }}
    >
      <Staging.Provider value={still ? 'still' : mode === 'present' ? 'present' : outer}>
        {shape.heading && (slide.heading || name || edit?.heading) && (
          <div
            className={`st-head st-at-${shape.headingAt}`}
            style={{ ...box(shape.heading), fontSize: headingSize(slide, name) }}
          >
            {edit?.heading ?? (slide.heading ? <Nodes nodes={[slide.heading]} /> : <h1>{name}</h1>)}
          </div>
        )}
        {areas.map((a, i) => {
          if (!a.nodes.length && !edit) return null;
          const drawn = <Nodes nodes={a.nodes} />;
          const size = { width: a.rect.w, height: a.rect.h };
          const context: Partial<WidgetContext> =
            a.node || a.slot === 'right' || solo(s, a.nodes) === 'embed'
              ? { layout: 'box', ...size, mode, theme: t }
              : { layout: 'flow', width: a.rect.w, maxHeight: a.rect.h, mode, theme: t };
          return (
            <Area
              key={a.id ?? `${a.slot ?? 'free'}${i}`}
              area={a}
              context={context}
              layer={layer}
              watch={watch(i)}
            >
              {edit?.area ? edit.area(a, i, drawn) : drawn}
            </Area>
          );
        })}
        {logo && (
          <img
            className="st-logo"
            src={logo}
            alt=""
            style={box(foot.logo)}
          />
        )}
        {deck.numbers && slide.number > 0 && !slide.cover && (
          <span
            className="st-number"
            style={box(foot.number)}
          >
            {slide.number}
          </span>
        )}
      </Staging.Provider>
    </section>
  );
}

/** A small, still picture of a slide, drawn once it nears the screen. */
export function Thumb(props: { deck: DeckModel; slide: DeckSlide; theme?: Theme; title?: string }): ReactNode {
  const el = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const box = el.current;
    if (near || !box) return;
    const View = box.ownerDocument.defaultView ?? window;
    const io = new View.IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setNear(true), { rootMargin: '200px' });
    io.observe(box);
    return () => io.disconnect();
  }, [near]);
  return (
    <div
      ref={el}
      className="st-thumb"
      style={{ aspectRatio: `${props.deck.width} / ${props.deck.height}` }}
    >
      {near && (
        <Fit deck={props.deck}>
          <Stage
            {...props}
            theme={props.theme ?? THEMES.light}
            still
          />
        </Fit>
      )}
    </div>
  );
}
