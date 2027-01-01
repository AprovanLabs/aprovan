import { ArrowUpRight, Maximize2, Play, RotateCcw } from 'lucide-react';
import {
  createElement,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type { BoardEmbed } from '../board/model.js';
import { isMarkdown, isMedia } from '../files.js';
import { kindIn, useDocs, useFile } from '../view/context.js';
import { CardChoice } from './choose.js';
import { updateCard, type Choices } from './edits.js';
import { FileContent, viewFor } from '../view/embed.js';
import { FileIcon, FileLink, Media } from '../view/parts.js';
import type { Scheduler } from '../widgets/schedule.js';
import { isLive, nameOf, targetOf } from './targets.js';

export interface CardProps {
  id: string;
  board: string;
  embed: BoardEmbed;
  live: Scheduler;
  layer: HTMLElement;
  /** Whether content takes the pointer without being entered first. */
  direct: boolean;
  selected: boolean;
  /** Shown too small to use. */
  far: boolean;
  mark?: ReactNode;
  choices?: Choices;
  focus: (id: string) => void;
  start: (id: string) => void;
}

const never = (): (() => void) => () => undefined;
const off = (): boolean => false;
export function usePaused(): [boolean, ((on: boolean) => void) | undefined] {
  const p = useDocs().views.pause;
  return [
    useSyncExternalStore(p?.subscribe ?? never, p?.get ?? off, p?.get ?? off),
    p?.set,
  ];
}

/** Keeps the wheel inside content that can scroll, and pans otherwise. */
function passWheel(el: HTMLElement | null): (() => void) | undefined {
  if (!el) return undefined;
  const wheel = (e: WheelEvent): void => {
    const box = (e.target as Element).closest?.('.board-card-scroll');
    if (
      box &&
      !e.ctrlKey &&
      !e.metaKey &&
      Math.abs(e.deltaY) >= Math.abs(e.deltaX) &&
      (e.deltaY < 0
        ? box.scrollTop > 0
        : box.scrollTop + box.clientHeight < box.scrollHeight - 1)
    )
      return;
    const canvas = el
      .closest('.excalidraw')
      ?.querySelector('canvas.interactive');
    if (!canvas) return;
    e.preventDefault();
    e.stopPropagation();
    canvas.dispatchEvent(new WheelEvent('wheel', e));
  };
  el.addEventListener('wheel', wheel, { passive: false });
  return () => el.removeEventListener('wheel', wheel);
}

/** One file shown on a whiteboard. */
export function Card({
  id,
  board,
  embed,
  live,
  layer,
  direct,
  selected,
  far,
  mark,
  choices,
  focus,
  start,
}: CardProps): ReactNode {
  const docs = useDocs();
  const { file, hash } = targetOf(docs, board, embed.of);
  const widget = isLive(docs, file);
  const framed = widget || Boolean(file && viewFor(docs, file)?.framed);
  const running = useSyncExternalStore(live.subscribe, () => live.runs(id));
  const [paused, setPaused] = usePaused();
  const [run, setRun] = useState(0);
  const kind = file && kindIn(file);
  const { version } = useFile(hash && isMarkdown(kind) ? file : undefined);

  if (!file)
    return (
      <section
        className={`board-card${selected ? ' on' : ''}`}
        aria-label={`Missing ${embed.of}`}
      >
        {docs.views.missing ? (
          createElement(docs.views.missing, {
            from: board,
            of: embed.of,
            place: 'card',
            className: 'board-card-note docs-mut docs-sm',
            children: <span>There's no page {embed.of} to show here.</span>,
          })
        ) : (
          <div className="board-card-note docs-mut docs-sm">
            <span>There's no page {embed.of} to show here.</span>
          </div>
        )}
        <CardChoice
          id={id}
          choices={choices}
          name={embed.of}
        />
      </section>
    );

  const name = nameOf(docs, file, hash, version?.text);
  const open = (
    <FileLink
      className="docs-icon board-card-act"
      path={file.path}
      hash={hash}
      aria-label={`Open ${name}`}
      title={`Open ${file.path}`}
      draggable={false}
    >
      <ArrowUpRight size={15} />
    </FileLink>
  );

  if (kind === 'image')
    return (
      <section
        className={`board-card picture${selected ? ' on' : ''}`}
        aria-label={`Embedded ${file.path}`}
      >
        <Media file={file} />
        {mark && (
          <div className="board-card-float">
            {mark}
          </div>
        )}
        {open}
        <CardChoice
          id={id}
          choices={choices}
          name={name}
        />
      </section>
    );

  const idle = widget && (!running || paused);
  const content = (
    <FileContent
      key={run}
      file={file}
      hash={hash}
      inputs={embed.props}
      placement={{ from: board, id }}
      bound={false}
      update={
        widget && choices?.writable
          ? (props, editable) => updateCard(choices, id, props, editable)
          : undefined
      }
      place="card"
      within={[board]}
      layer={layer}
      empty={
        <div className="board-card-note docs-mut docs-sm">
          <span>Nothing written here yet.</span>
          <FileLink
            className="docs-btn"
            path={file.path}
          >
            Write
          </FileLink>
        </div>
      }
    />
  );
  return (
    <section
      ref={passWheel}
      className={`board-card${selected ? ' on' : ''}${direct && !far ? ' direct' : ''}`}
      aria-label={`Embedded ${file.path}`}
      onKeyDown={(e) => {
        if (
          (e.target as Element).closest(
            'input, textarea, select, [contenteditable]',
          )
        )
          e.stopPropagation();
      }}
    >
      <header className="board-card-head">
        <FileIcon file={file} />
        <span
          className="docs-trunc docs-grow"
          title={file.path}
        >
          {name}
        </span>
        <CardChoice id={id} choices={choices} name={name} />
        {mark && <span className="board-card-mark">{mark}</span>}
        {widget && running && !paused && (
          <button
            type="button"
            className="docs-icon board-card-act more"
            aria-label={`Restart ${name}`}
            title="Restart"
            onClick={() => setRun(run + 1)}
          >
            <RotateCcw size={13} />
          </button>
        )}
        <button
          type="button"
          className="docs-icon board-card-act more"
          aria-label={`Zoom to ${name}`}
          title="Zoom to this"
          onClick={() => focus(id)}
        >
          <Maximize2 size={13} />
        </button>
        {open}
      </header>
      <div className="board-card-body">
        {idle ? (
          <button
            type="button"
            className="board-card-note board-card-idle"
            data-idle
            onClick={() => {
              if (paused) setPaused?.(false);
              if (far) focus(id);
              start(id);
            }}
          >
            <span className="board-card-play">
              <Play size={16} />
            </span>
            <b>{name}</b>
            {file.summary && (
              <span className="docs-sm docs-mut">{file.summary}</span>
            )}
            <span className="docs-xs docs-mut">
              {paused
                ? 'Widgets are paused. Run them'
                : far
                  ? 'Zoom in to use'
                  : 'Run here'}
            </span>
          </button>
        ) : framed || isMedia(kind) ? (
          content
        ) : kind === 'whiteboard' ? (
          <div className="board-card-board">{content}</div>
        ) : (
          <div
            className={`board-card-scroll${isMarkdown(kind) ? ' board-card-doc' : ''}`}
          >
            {content}
          </div>
        )}
      </div>
    </section>
  );
}
