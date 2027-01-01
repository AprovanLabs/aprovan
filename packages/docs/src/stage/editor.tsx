// The slide editor: a rail of slides, the stage, and text edited in place.
import type { JSONContent } from '@tiptap/core';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  Frame as FrameIcon,
  ImagePlus,
  LayoutTemplate,
  PanelTop,
  Plus,
  Redo2,
  Settings2,
  Trash2,
  TriangleAlert,
  Undo2,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { boardFrames } from '../board/frames.js';
import { isColor } from '../deck/blocks.js';
import { addSlide, areaBody, duplicateSlide, freshId, moveSlide, removeSlide, setAreaBody, setDeck, setLayout, setSlide, setSlot, slideNotes } from '../deck/edit.js';
import { LAYOUTS, layoutOf, type LayoutName } from '../deck/layouts.js';
import { readDeck, slideAt, type DeckArea, type DeckModel, type DeckSlide } from '../deck/model.js';
import { writeBlock } from '../edit.js';
import { Rich, type Embedding, type RichHandle } from '../editor/rich.js';
import { check } from '../editor/schema.js';
import { load, write, type Loaded, type Reading } from '../editor/source.js';
import type { EditorProps } from '../editor/types.js';
import { isMedia, nameOf } from '../files.js';
import type { FileEntry, Version } from '../host.js';
import { blocksOf, type BlockNode, type Doc } from '../parse.js';
import { encodePath } from '../refs.js';
import type { Saver } from '../save.js';
import type { Json } from '../types.js';
import { writerOf } from '../writer.js';
import { idOf, kindIn, messageOf, titleOf, useDocs, useFile } from '../view/context.js';
import { DataProblems } from '../view/data.js';
import { goTo } from '../view/parts.js';
import { usePicker } from '../view/picker.js';
import { Opening, SaveNotice, SaveStatus, useSaver } from '../view/saving.js';
import { DocScope, PieceAt, ScopeContext, useScope } from '../view/scope.js';
import { Fit, Stage, Thumb, useTheme } from './stage.js';

export interface DeckEditorProps extends EditorProps {
  title?: string;
  /** The slide shown, when the host keeps track of it. */
  index?: number;
  onIndex?: (index: number) => void;
}

export function DeckEditing(props: DeckEditorProps): ReactNode {
  return (
    <Opening
      path={props.path}
      version={props.version}
      wait={<div className="rich-wait" />}
    >
      {(id, opened, stale) => (
        <Open
          {...props}
          id={id}
          opened={opened}
          stale={stale}
        />
      )}
    </Opening>
  );
}

type Change = (doc: Doc) => string;

function Open(props: DeckEditorProps & { id: string; opened: Version; stale: string }): ReactNode {
  const { id, opened, stale, path, toolbar } = props;
  const docs = useDocs();
  const [how] = useState<Reading>(() => ({ read: docs.read, hide: docs.views.hide }));
  const { saver, state } = useSaver(id, opened, stale, props);
  const [pick, picker] = usePicker();
  const [source, setSource] = useState(saver.text);
  const [touched, setTouched] = useState(false);
  const [problem, setProblem] = useState('');
  // Bumped whenever the text on the stage has to be read again.
  const [epoch, setEpoch] = useState(0);

  const past = useRef<string[]>([]);
  const future = useRef<string[]>([]);
  const typing = useRef('');
  const remember = (group = ''): void => {
    if (group && group === typing.current) return;
    typing.current = group;
    past.current.push(saver.text);
    if (past.current.length > 100) past.current.shift();
    future.current = [];
  };
  saver.onShow = (text) => {
    past.current = [];
    future.current = [];
    typing.current = '';
    setSource(text);
    setEpoch((e) => e + 1);
  };

  const doc = docs.read(source);
  const kept = useRef<DeckModel | undefined>(undefined);
  const deck = readDeck(doc) ?? kept.current!;
  kept.current = deck;
  const writable = !props.readOnly && !deck.readOnly && Boolean(docs.host.files.write) && Boolean(readDeck(doc));
  const title = props.title ?? deck.title;
  const { theme, missing } = useTheme(deck, path);

  const [ownIndex, setOwnIndex] = useState(() => (props.section ? (slideAt(deck, props.section)?.index ?? 0) : 0));
  const index = Math.max(0, Math.min(props.index ?? ownIndex, deck.slides.length - 1));
  const slide = deck.slides[index]!;
  const go = (i: number): void => {
    typing.current = '';
    setOwnIndex(i);
    props.onIndex?.(i);
  };
  useEffect(() => {
    const at = props.section ? slideAt(deck, props.section) : undefined;
    if (at) go(at.index);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.section]);

  const put = (next: string): void => {
    saver.edit(next);
    setSource(next);
    setTouched(true);
    setProblem('');
  };
  const apply = (change: Change, o: { group?: string; keep?: boolean } = {}): boolean => {
    try {
      const next = change(how.read(saver.text));
      if (next === saver.text) return true;
      remember(o.group);
      put(next);
      if (!o.keep) {
        setEpoch((e) => e + 1);
        void saver.flush();
      }
      return true;
    } catch (e) {
      setProblem(messageOf(e));
      return false;
    }
  };
  const travel = (from: string[], to: string[]): void => {
    const next = from.pop();
    if (next === undefined) return;
    to.push(saver.text);
    typing.current = '';
    put(next);
    setEpoch((e) => e + 1);
  };

  const writer = useMemo(() => {
    const w = writerOf(saver);
    return {
      ...w,
      write: (...a: Parameters<typeof w.write>) => {
        setTouched(true);
        return w.write(...a);
      },
    };
  }, [saver]);

  // ---- Embedding ----
  const files = useMemo(
    () => docs.files.filter((f) => f.path !== path).map((f) => ({ id: idOf(f), url: docs.refTo(path, f.path, 'link'), name: f.path, title: f.title ?? '' })),
    [docs, path],
  );
  const sourceFor = (f: FileEntry): string =>
    props.embedSource?.(f) ??
    (isMedia(kindIn(f))
      ? `![${titleOf(f).replace(/[[\]\\]/gu, '')}](${docs.refTo(path, f.path, 'link')})`
      : writeBlock({ name: 'Embed', props: { of: docs.refTo(path, f.path, 'embed') } }).trim());
  const via =
    (ask: (from: string, done: (f: FileEntry) => void) => void) =>
    (insert: (s: string) => void): void =>
      ask(path, (f) => insert(sourceFor(f)));
  const { create, upload } = props;
  const embed: Embedding | undefined =
    props.embeds === false
      ? undefined
      : { pick: via(pick), create: create && via(create), upload: upload && ((insert, given) => upload(path, (f) => insert(sourceFor(f)), given)) };

  const handles = useRef(new Map<number, RichHandle>());
  const lastArea = useRef(0);
  useEffect(() => {
    lastArea.current = 0;
  }, [index]);
  const insert = (label: string) => (s: string): void => {
    const h = handles.current.get(lastArea.current) ?? handles.current.get(0);
    if (h?.insert) h.insert(label, s);
    else apply((d) => setAreaBody(d, index, 0, [areaBody(readDeck(d)!, readDeck(d)!.slides[index]!, 0), s].filter(Boolean).join('\n\n')));
  };

  // ---- Slide actions ----
  const add = (layout: LayoutName): void => {
    const name = layout === 'section' ? 'New section' : layout === 'title' ? 'New title' : 'New slide';
    const at = index + 1;
    if (apply((d) => addSlide(d, { id: freshId(readDeck(d)!, 'slide'), title: name, index: at, ...(layout === 'content' ? {} : { layout }) }))) go(at);
  };
  const move = (from: number, to: number): void => {
    if (from === to) return;
    const floor = deck.slides[0]?.cover ? 1 : 0;
    const dest = Math.max(floor, Math.min(to, deck.slides.length - 1));
    if (apply((d) => moveSlide(d, from, dest))) go(dest);
  };
  const copy = (): void => {
    if (apply((d) => duplicateSlide(d, index))) go(index + 1);
  };
  const drop = (): void => {
    if (apply((d) => removeSlide(d, index))) go(Math.max(0, Math.min(index, deck.slides.length - 2)));
  };
  const hide = (): void => void apply((d) => setSlide(d, index, { hidden: !slide.hidden }), { keep: true });

  const [overflow, setOverflow] = useState(false);
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const extra = useMemo<DeckArea[]>(
    () => (slide.shape.slots.right && !slide.areas.some((a) => a.slot === 'right') ? [{ slot: 'right', rect: slide.shape.slots.right, nodes: [] }] : []),
    [slide],
  );
  const empty = !doc.children.length;

  const status = (
    <SaveStatus
      state={state}
      touched={touched}
    />
  );
  const heading = (
    <TitleField
      key={`${index}:${epoch}`}
      value={slide.heading || !slide.cover ? slide.title : title}
      disabled={!writable}
      onChange={(t) => apply((d) => setSlide(d, index, { title: t }), { group: `title${index}`, keep: true })}
      onDone={() => handles.current.get(0)?.focus()}
      onBlur={() => void saver.flush()}
    />
  );

  return (
    <div
      className="docs docs-col st-editor"
      onKeyDown={(e) => {
        const el = e.target as HTMLElement;
        if (!(e.metaKey || e.ctrlKey) || el.isContentEditable || ['INPUT', 'TEXTAREA'].includes(el.tagName)) return;
        const k = e.key.toLowerCase();
        if (k === 'z' || k === 'y') {
          e.preventDefault();
          if (k === 'y' || e.shiftKey) travel(future.current, past.current);
          else travel(past.current, future.current);
        } else if (k === 's') {
          e.preventDefault();
          void saver.flush();
        }
      }}
    >
      {toolbar === undefined ? <div className="docs-edit-bar">{status}</div> : toolbar && createPortal(status, toolbar)}
      <SaveNotice
        saver={saver}
        state={state}
        what="deck"
        show
      />
      {props.before}
      {deck.readOnly && <p className="docs-notice">This deck uses a newer format and opens read-only.</p>}
      {problem && (
        <p
          className="docs-notice"
          role="alert"
        >
          {problem}
        </p>
      )}
      <DocScope
        doc={deck.doc}
        path={path}
        values={props.values}
        onValue={props.onValue}
        writer={props.writer ?? (writable ? writer : false)}
      >
        <ScopeContext.Consumer>{(s) => <DataProblems data={s?.data} />}</ScopeContext.Consumer>
        <div
          className="st-bar"
          role="toolbar"
          aria-label="Slide tools"
        >
          <Menu
            label="Add slide"
            icon={<Plus size={15} />}
            text="Add slide"
            disabled={!writable}
          >
            {(close) => (
              <Layouts
                deck={deck}
                onPick={(l) => (close(), add(l))}
              />
            )}
          </Menu>
          <Menu
            label="Layout"
            icon={<LayoutTemplate size={15} />}
            text={slide.shape.label}
            disabled={!writable || empty}
          >
            {(close) => (
              <Layouts
                deck={deck}
                on={slide.layout}
                onPick={(l) => (close(), apply((d) => setLayout(d, index, l)))}
              />
            )}
          </Menu>
          <Menu
            label="Background"
            icon={<i className="st-swatch" style={{ background: slide.background && isColor(slide.background) ? slide.background : theme.background }} />}
            text="Background"
            disabled={!writable || empty}
          >
            {(close) => (
              <Background
                value={slide.background}
                path={path}
                set={(v) => apply((d) => setSlide(d, index, { background: v }), { keep: true, group: v && isColor(v) ? `bg${index}` : '' })}
                close={close}
              />
            )}
          </Menu>
          <span className="st-sep" />
          {embed && (
            <Tool
              label="Embed a file"
              disabled={!writable || empty}
              run={() => embed.pick(insert('Embed'))}
            >
              <PanelTop size={15} />
            </Tool>
          )}
          {embed?.upload && (
            <Tool
              label="Add an image or video"
              disabled={!writable || empty}
              run={() => embed.upload!(insert('Image'))}
            >
              <ImagePlus size={15} />
            </Tool>
          )}
          {embed && (
            <Menu
              label="Whiteboard frame"
              icon={<FrameIcon size={15} />}
              disabled={!writable}
            >
              {(close) => (
                <Frames
                  path={path}
                  done={(of, name) => {
                    close();
                    const body = writeBlock({ name: 'Embed', props: { of } }).trim();
                    if (apply((d) => addSlide(d, { id: freshId(readDeck(d)!, name), title: name, layout: 'full', body, index: index + 1 })))
                      go(empty ? 0 : index + 1);
                  }}
                />
              )}
            </Menu>
          )}
          <span className="docs-grow" />
          <Tool
            label="Undo"
            disabled={!past.current.length}
            run={() => travel(past.current, future.current)}
          >
            <Undo2 size={15} />
          </Tool>
          <Tool
            label="Redo"
            disabled={!future.current.length}
            run={() => travel(future.current, past.current)}
          >
            <Redo2 size={15} />
          </Tool>
          <Menu
            label="Deck settings"
            icon={<Settings2 size={15} />}
            right
            disabled={!writable}
          >
            {() => (
              <Settings
                deck={deck}
                path={path}
                set={(c) => apply((d) => setDeck(d, c), { keep: true })}
              />
            )}
          </Menu>
        </div>
        <div className="st-work">
          <Rail
            deck={deck}
            index={index}
            theme={theme}
            title={title}
            writable={writable && !empty}
            go={go}
            move={move}
            copy={copy}
            drop={drop}
            hide={hide}
          />
          <div className="st-main">
            {!slide.shape.heading && (
              <label className="st-hidden-title">
                <span className="docs-mut">Slide name</span>
                {heading}
              </label>
            )}
            <Fit
              deck={deck}
              className="st-canvas"
            >
              <Stage
                key={index}
                deck={deck}
                slide={slide}
                theme={theme}
                title={title}
                mode="edit"
                layer={layer ?? undefined}
                edit={{
                  heading: slide.shape.heading ? heading : undefined,
                  extra,
                  onOverflow: setOverflow,
                  area: (a, i, drawn) => {
                    if (!writable) return drawn;
                    const added = i >= slide.areas.length;
                    const body = added ? '' : areaBody(deck, slide, i);
                    const from = a.node?.start ?? a.nodes[0]?.start ?? slide.end;
                    return (
                      <Part
                        key={`${index}:${i}:${epoch}`}
                        body={body}
                        from={from}
                        label={a.slot === 'right' ? 'Right column' : a.slot ? 'Slide content' : `Area ${a.id ?? i}`}
                        how={how}
                        files={files}
                        embed={embed}
                        path={path}
                        saver={saver}
                        autoFocus={props.autoFocus && i === 0}
                        handle={(h) => (h ? handles.current.set(i, h) : handles.current.delete(i))}
                        onFocus={() => (lastArea.current = i)}
                        onChange={(text) =>
                          apply(
                            (d) => (added ? setSlot(d, index, a.slot!, text) : setAreaBody(d, index, i, text)),
                            { group: `area${index}:${i}`, keep: true },
                          )
                        }
                      />
                    );
                  },
                }}
              />
            </Fit>
            <div
              className="st-layer"
              ref={setLayer}
            />
            {overflow && (
              <p
                className="st-warn"
                role="status"
              >
                <TriangleAlert size={14} /> Some content doesn't fit on this slide and will be cut off when presenting.
              </p>
            )}
            {missing && (
              <p className="st-warn">
                <TriangleAlert size={14} /> The theme {deck.theme} can't be found, so the light theme is shown.
              </p>
            )}
            {deck.problems
              .filter((p) => p.start >= slide.start && p.end <= slide.end && !empty)
              .slice(0, 3)
              .map((p, i) => (
                <p
                  key={i}
                  className="st-warn"
                >
                  <TriangleAlert size={14} /> {p.message}
                </p>
              ))}
            {!empty && (
              <Notes
                key={`${index}:${epoch}`}
                value={slideNotes(slide)}
                disabled={!writable}
                onChange={(t) => apply((d) => setSlide(d, index, { notes: t }), { group: `notes${index}`, keep: true })}
                onBlur={() => void saver.flush()}
              />
            )}
          </div>
        </div>
      </DocScope>
      {picker}
    </div>
  );
}

function Tool({ label, run, disabled, children }: { label: string; run: () => void; disabled?: boolean; children: ReactNode }): ReactNode {
  return (
    <button
      type="button"
      className="docs-icon"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={run}
    >
      {children}
    </button>
  );
}

function Menu({
  label,
  icon,
  text,
  right,
  disabled,
  children,
}: {
  label: string;
  icon: ReactNode;
  text?: string;
  right?: boolean;
  disabled?: boolean;
  children: (close: () => void) => ReactNode;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event): void => {
      if (!el.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  return (
    <div
      className="st-menu"
      ref={el}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
          el.current?.querySelector('button')?.focus();
        }
      }}
    >
      <button
        type="button"
        className={text ? 'st-btn' : 'docs-icon'}
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        {icon}
        {text && (
          <>
            <span>{text}</span>
            <ChevronDown size={13} />
          </>
        )}
      </button>
      {open && (
        <div
          className={`st-pop${right ? ' right' : ''}`}
          role="dialog"
          aria-label={label}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

function Layouts({ deck, on, onPick }: { deck: DeckModel; on?: LayoutName; onPick: (l: LayoutName) => void }): ReactNode {
  return (
    <div className="st-layouts">
      {LAYOUTS.map((l) => {
        const x = layoutOf(l, deck.size);
        return (
          <button
            key={l}
            type="button"
            aria-pressed={on ? on === l : undefined}
            onClick={() => onPick(l)}
          >
            <svg
              viewBox={`0 0 ${deck.width} ${deck.height}`}
              aria-hidden
            >
              {x.heading && (
                <rect
                  className="h"
                  x={x.align === 'center' ? x.heading.x + x.heading.w * 0.2 : x.heading.x}
                  y={x.headingAt === 'bottom' ? x.heading.y + x.heading.h - 90 : x.heading.y}
                  width={x.heading.w * 0.6}
                  height={x.headingAt === 'bottom' ? 90 : 60}
                  rx={12}
                />
              )}
              {Object.values(x.slots).map((r, i) => (
                <rect
                  key={i}
                  x={x.align === 'center' ? r.x + r.w * 0.3 : r.x}
                  y={r.y}
                  width={x.align === 'center' ? r.w * 0.4 : r.w}
                  height={x.headingAt === 'bottom' ? 50 : r.h}
                  rx={l === 'full' ? 0 : 16}
                />
              ))}
            </svg>
            {x.label}
          </button>
        );
      })}
    </div>
  );
}

const SWATCHES = ['#ffffff', '#f4f4f5', '#18181b', '#1e3a8a', '#14532d', '#7c2d12', '#fef3c7', '#e0e7ff'];

function FileChoice({
  label,
  path,
  value,
  only,
  none,
  set,
}: {
  label: string;
  path: string;
  value?: string;
  only: (f: FileEntry) => boolean;
  none: string;
  set: (ref: string | null) => void;
}): ReactNode {
  const docs = useDocs();
  const now = value ? (docs.locate(path, value, 'embed')?.path ?? '') : '';
  const list = docs.files.filter(only).slice(0, 200);
  return (
    <select
      className="docs-field"
      aria-label={label}
      value={now}
      onChange={(e) => set(e.target.value ? docs.refTo(path, e.target.value, 'embed') : null)}
    >
      <option value="">{none}</option>
      {list.map((f) => (
        <option
          key={f.path}
          value={f.path}
        >
          {f.path}
        </option>
      ))}
    </select>
  );
}

const isImage = (f: FileEntry): boolean => kindIn(f) === 'image';

function Background({ value, path, set, close }: { value?: string; path: string; set: (v: string | null) => void; close: () => void }): ReactNode {
  const color = value && isColor(value) ? value : undefined;
  return (
    <div className="docs-col st-form">
      <div className="st-swatches">
        {SWATCHES.map((c) => (
          <button
            key={c}
            type="button"
            aria-label={`Background ${c}`}
            aria-pressed={color?.toLowerCase() === c}
            style={{ background: c }}
            onClick={() => (set(c), close())}
          />
        ))}
      </div>
      <label>
        Custom color
        <input
          type="color"
          value={color ?? '#ffffff'}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <label>
        Image
        <FileChoice
          label="Background image"
          path={path}
          value={color ? undefined : value}
          only={isImage}
          none="No image"
          set={(v) => (set(v), close())}
        />
      </label>
      <button
        type="button"
        className="docs-btn"
        disabled={!value}
        onClick={() => (set(null), close())}
      >
        Use the theme's background
      </button>
    </div>
  );
}

const isDesign = (f: FileEntry): boolean => kindIn(f) === 'document' && nameOf(f.path).toLowerCase() === 'design.md';

function Settings({ deck, path, set }: { deck: DeckModel; path: string; set: (c: Record<string, Json | undefined>) => void }): ReactNode {
  const docs = useDocs();
  const designs = docs.files.filter(isDesign);
  const custom = deck.theme !== 'light' && deck.theme !== 'dark';
  const at = custom ? docs.locate(path, deck.theme, 'embed')?.path : undefined;
  return (
    <div className="docs-col st-form">
      <label>
        Theme
        <select
          className="docs-field"
          aria-label="Theme"
          value={custom ? (at && designs.some((f) => f.path === at) ? at : deck.theme) : deck.theme}
          onChange={(e) => {
            const v = e.target.value;
            set({ theme: v === 'light' || v === 'dark' ? v : docs.refTo(path, v, 'embed') });
          }}
        >
          <option value="light">Light</option>
          <option value="dark">Dark</option>
          {custom && !designs.some((f) => f.path === at) && <option value={deck.theme}>{deck.theme}</option>}
          {designs.map((f) => (
            <option
              key={f.path}
              value={f.path}
            >
              {f.path}
            </option>
          ))}
        </select>
      </label>
      <label>
        Size
        <select
          className="docs-field"
          aria-label="Size"
          value={deck.size}
          onChange={(e) => set({ size: e.target.value })}
        >
          <option value="16:9">Widescreen 16:9</option>
          <option value="4:3">Standard 4:3</option>
        </select>
      </label>
      <label>
        Logo
        <FileChoice
          label="Logo"
          path={path}
          value={deck.logo}
          only={isImage}
          none="No logo"
          set={(v) => set({ logo: v ?? undefined })}
        />
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={deck.numbers}
          onChange={(e) => set({ numbers: e.target.checked })}
        />
        Slide numbers
      </label>
    </div>
  );
}

function Frames({ path, done }: { path: string; done: (of: string, name: string) => void }): ReactNode {
  const docs = useDocs();
  const boards = docs.files.filter((f) => kindIn(f) === 'whiteboard' && (docs.views.embeddable?.(f) ?? true));
  const [at, setAt] = useState(boards[0]?.path ?? '');
  const file = docs.get(at);
  const { version, error } = useFile(file);
  const frames = useMemo(() => (version ? boardFrames(version.text) : []), [version]);
  if (!boards.length) return <p className="st-form docs-mut">There are no whiteboards yet.</p>;
  const ref = docs.refTo(path, at, 'embed');
  return (
    <div className="docs-col st-form">
      <select
        className="docs-field"
        aria-label="Whiteboard"
        value={at}
        onChange={(e) => setAt(e.target.value)}
      >
        {boards.map((f) => (
          <option
            key={f.path}
            value={f.path}
          >
            {f.path}
          </option>
        ))}
      </select>
      <ul className="st-list">
        {!version && <li className="docs-mut">{error ?? 'Loading…'}</li>}
        {frames.map((f, i) => (
          <li key={f.id}>
            <button
              type="button"
              onClick={() => done(`${ref}#${encodePath(f.id)}`, f.name || `Frame ${i + 1}`)}
            >
              <FrameIcon size={14} />
              {f.name || `Frame ${i + 1}`}
            </button>
          </li>
        ))}
        {version && file && (
          <li>
            <button
              type="button"
              onClick={() => done(ref, titleOf(file))}
            >
              Whole whiteboard
            </button>
          </li>
        )}
      </ul>
      <p className="docs-xs docs-mut">Adds a slide filled with the frame.</p>
    </div>
  );
}

function Rail({
  deck,
  index,
  theme,
  title,
  writable,
  go,
  move,
  copy,
  drop,
  hide,
}: {
  deck: DeckModel;
  index: number;
  theme: ReturnType<typeof useTheme>['theme'];
  title: string;
  writable: boolean;
  go: (i: number) => void;
  move: (from: number, to: number) => void;
  copy: () => void;
  drop: () => void;
  hide: () => void;
}): ReactNode {
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const slide = deck.slides[index]!;
  const floor = deck.slides[0]?.cover ? 1 : 0;
  const last = deck.slides.length - 1;
  useEffect(() => {
    const el = list.current;
    const on = el?.children[index] as HTMLElement | undefined;
    if (!el || !on) return;
    if (on.offsetTop < el.scrollTop) el.scrollTop = on.offsetTop;
    else if (on.offsetTop + on.offsetHeight > el.scrollTop + el.clientHeight) el.scrollTop = on.offsetTop + on.offsetHeight - el.clientHeight;
  }, [index]);
  const focus = (i: number): void => {
    requestAnimationFrame(() => (list.current?.children[i]?.querySelector('button') as HTMLElement | null)?.focus());
  };
  return (
    <nav
      className="st-rail"
      aria-label="Slides"
    >
      <ol ref={list}>
        {deck.slides.map((s: DeckSlide) => (
          <li
            key={s.index}
            className={`${s.index === index ? 'on' : ''}${s.hidden ? ' off' : ''}${over === s.index && drag !== null && drag !== s.index ? (drag < s.index ? ' after' : ' before') : ''}`}
            draggable={writable && !s.cover}
            onDragStart={(e) => {
              setDrag(s.index);
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', s.title);
            }}
            onDragOver={(e) => {
              if (drag === null) return;
              e.preventDefault();
              setOver(s.index);
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (drag !== null) move(drag, s.index);
              setDrag(null);
              setOver(null);
            }}
            onDragEnd={() => (setDrag(null), setOver(null))}
          >
            <span className="st-n">{s.hidden ? <EyeOff size={12} /> : s.number}</span>
            <button
              type="button"
              aria-label={`Slide ${s.index + 1}: ${s.title || title}${s.hidden ? ' (hidden)' : ''}`}
              aria-current={s.index === index ? 'true' : undefined}
              onClick={() => go(s.index)}
              onKeyDown={(e) => {
                const by = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
                if (by) {
                  e.preventDefault();
                  const to = Math.max(0, Math.min(last, s.index + by));
                  if (e.altKey && writable && !s.cover) move(s.index, to);
                  else go(to);
                  focus(e.altKey && !s.cover ? Math.max(floor, to) : to);
                } else if (writable && (e.key === 'Delete' || e.key === 'Backspace')) {
                  e.preventDefault();
                  drop();
                  focus(Math.max(0, Math.min(s.index, last - 1)));
                } else if (writable && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') {
                  e.preventDefault();
                  copy();
                  focus(s.index + 1);
                }
              }}
            >
              <Thumb
                deck={deck}
                slide={s}
                theme={theme}
                title={title}
              />
            </button>
          </li>
        ))}
      </ol>
      {writable && (
        <div className="st-rail-tools">
          <Tool
            label="Move slide up"
            disabled={slide.cover || index <= floor}
            run={() => move(index, index - 1)}
          >
            <ArrowUp size={14} />
          </Tool>
          <Tool
            label="Move slide down"
            disabled={slide.cover || index >= last}
            run={() => move(index, index + 1)}
          >
            <ArrowDown size={14} />
          </Tool>
          <Tool
            label="Duplicate slide"
            run={copy}
          >
            <Copy size={14} />
          </Tool>
          <Tool
            label={slide.hidden ? 'Show slide' : 'Hide slide'}
            run={hide}
          >
            {slide.hidden ? <Eye size={14} /> : <EyeOff size={14} />}
          </Tool>
          <Tool
            label="Delete slide"
            run={drop}
          >
            <Trash2 size={14} />
          </Tool>
        </div>
      )}
    </nav>
  );
}

function TitleField({
  value,
  disabled,
  onChange,
  onDone,
  onBlur,
}: {
  value: string;
  disabled: boolean;
  onChange: (t: string) => void;
  onDone: () => void;
  onBlur: () => void;
}): ReactNode {
  const [text, setText] = useState(value);
  const el = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const t = el.current;
    if (!t || CSS.supports('field-sizing', 'content')) return;
    t.style.height = 'auto';
    t.style.height = `${t.scrollHeight}px`;
  }, [text]);
  return (
    <textarea
      ref={el}
      className="st-name"
      aria-label="Slide title"
      placeholder="Title"
      rows={1}
      value={text}
      disabled={disabled}
      onChange={(e) => {
        const t = e.target.value.replace(/\s*\n\s*/gu, ' ');
        setText(t);
        if (t.trim()) onChange(t);
      }}
      onBlur={() => {
        if (!text.trim()) setText(value);
        onBlur();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          onDone();
        }
      }}
    />
  );
}

function Notes({ value, disabled, onChange, onBlur }: { value: string; disabled: boolean; onChange: (t: string) => void; onBlur: () => void }): ReactNode {
  const [text, setText] = useState(value);
  return (
    <label className="st-notes">
      <b>Speaker notes</b>
      <textarea
        rows={3}
        placeholder="Add notes only you see while presenting"
        value={text}
        disabled={disabled}
        onBlur={onBlur}
        onChange={(e) => {
          setText(e.target.value);
          onChange(e.target.value);
        }}
      />
    </label>
  );
}

function Part({
  body,
  from,
  label,
  how,
  files,
  embed,
  path,
  saver,
  autoFocus,
  handle,
  onFocus,
  onChange,
}: {
  body: string;
  from: number;
  label: string;
  how: Reading;
  files: { id: string; url: string; name: string; title: string }[];
  embed?: Embedding;
  path: string;
  saver: Saver;
  autoFocus?: boolean;
  handle: (h: RichHandle | null) => void;
  onFocus: () => void;
  onChange: (text: string) => void;
}): ReactNode {
  const docs = useDocs();
  const [loaded] = useState<Loaded>(() => load(body, check, false, how));
  const doc = useRef<JSONContent>(loaded.doc);
  const where = useRef({ from, saver, how });
  where.current = { from, saver, how };
  const before = useCallback((like: (b: BlockNode) => boolean): number => {
    const { from, saver, how } = where.current;
    return blocksOf(how.read(saver.text).children).filter((b) => b.start < from && like(b)).length;
  }, []);
  const offsets = useCallback(() => write(loaded, doc.current).at, [loaded]);
  return (
    <div
      className="st-part"
      onFocus={onFocus}
    >
      <PieceAt.Provider value={before}>
        <Editing>
              <Rich
                ref={handle}
                label={label}
                part
                embed={embed}
                doc={loaded.doc}
                editable
                autoFocus={autoFocus}
                onChange={(next) => {
                  doc.current = next;
                  onChange(write(loaded, next).text);
                }}
                onSave={() => void saver.flush()}
                onBlur={() => void saver.flush()}
                reaches={(url) => Boolean(docs.locate(path, url, 'link'))}
                follow={(url) => {
                  const to = docs.locate(path, url, 'link');
                  if (to) goTo(docs, to.path, to.hash);
                  return Boolean(to);
                }}
                files={files}
                views={docs.views}
                how={how}
                offsets={offsets}
                around={() => ({ source: saver.text })}
              />
        </Editing>
      </PieceAt.Provider>
    </div>
  );
}

function Editing({ children }: { children: ReactNode }): ReactNode {
  const s = useScope();
  const value = useMemo(() => ({ ...s, editing: true }), [s]);
  return <ScopeContext.Provider value={value}>{children}</ScopeContext.Provider>;
}
