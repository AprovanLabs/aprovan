import { RotateCcw } from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { Editable } from '../editable.js';
import type { FileEntry, Service } from '../host.js';
import { DocError, isProps, own, type Json, type Props } from '../json.js';
import {
  kindIn,
  messageOf,
  useDocs,
  type FileProps,
  type FileView,
} from '../view/context.js';
import { blockCalls } from './block.js';
import { useSeat } from './seat.js';
import type { WidgetDef } from '../widgetdef/index.js';
import { Pause, Slots } from './schedule.js';

export interface FrameOptions {
  target: HTMLElement;
  title: string;
  inputs: Props;
  /** Every effect a widget has goes through here. */
  call: (service: string, operation: string, args: Json) => Promise<Json>;
  onResize: (height: number) => void;
  onError: (message: string) => void;
}

export interface Frame {
  iframe: HTMLIFrameElement;
  /** Resolves after the first render. */
  ready: Promise<void>;
  update(inputs: Props): void;
  unmount(): void;
}

/**
 * Mounts a widget in an isolated frame with an opaque origin and no
 * network. `@aprovan/patchwork/host` fits this shape.
 */
export type MountFrame = (
  file: FileEntry,
  options: FrameOptions,
) => Promise<Frame>;

export interface WidgetOptions {
  mount: MountFrame;
  /** Services for one widget. Defaults to the host's `services`. */
  services?: (file: FileEntry) => Record<string, Service>;
  /**
   * The inputs a widget declares editable, read without running it. With
   * this, `block.update` saves them where the widget is embedded.
   */
  editable?: (file: FileEntry) => Editable | undefined;
  /** A widget's definition, read without running it. */
  define?: (file: FileEntry) => WidgetDef | undefined;
  /**
   * Whether a widget reads outside connections through its services.
   * Those can't save inputs.
   */
  connected?: (file: FileEntry) => boolean;
  /** How many run at once in documents. */
  limit?: number;
}

/** The view and pause switch that run widgets and HTML pages. */
export function widgets({
  mount,
  services,
  editable,
  define,
  connected,
  limit = 4,
}: WidgetOptions): {
  view: FileView;
  pause: Pause;
} {
  const slots = new Slots(limit);
  const pause = new Pause();

  function Widget(props: FileProps): ReactNode {
    const { file, update, place, head, layer } = props;
    const def = define?.(file);
    const outer = useRef<HTMLElement>(null);
    const seat = useSeat(props, def, { box: outer, connected: connected?.(file) ?? false, maxHeight: 720 });
    const inputs = seat.inputs;
    const blocked = Boolean(def) && (seat.waiting || seat.problems.length > 0);
    const { host } = useDocs();
    const off = useSyncExternalStore(pause.subscribe, pause.get, pause.get);
    const [run, setRun] = useState(0);
    const [seen, setSeen] = useState(false);
    const [state, setState] = useState('loading');
    const [problem, setProblem] = useState('');
    const [ask, setAsk] = useState<{
      url: string;
      done: (yes: boolean) => void;
    } | null>(null);
    const box = useRef<HTMLDivElement>(null);
    const frame = useRef<Frame | null>(null);
    const latest = useRef({ inputs, host, update });
    latest.current = { inputs, host, update };
    const card = place === 'card';

    useEffect(() => {
      if (seen || !box.current) return;
      const io = new IntersectionObserver(
        (es) => es.some((e) => e.isIntersecting) && setSeen(true),
      );
      io.observe(box.current);
      return () => io.disconnect();
    }, [seen, off]);

    useEffect(() => {
      const target = box.current;
      if (off || !seen || !target || blocked) return;
      const me = {};
      const retry = (): void => setRun((r) => r + 1);
      if (!card && !slots.claim(me, retry)) {
        setState('waiting');
        return () => slots.release(me, retry);
      }
      let gone = false;
      let asking = false;
      const fail = (why: string): void => {
        if (gone) return;
        setState('failed');
        setProblem(why);
      };
      setState('loading');
      setProblem('');
      setAsk(null);
      const links: Service = async (operation, args) => {
        const raw = isProps(args) ? own(args, 'url') : undefined;
        let url: URL | undefined;
        try {
          url = new URL(String(raw));
        } catch {
          url = undefined;
        }
        if (operation !== 'open' || url?.protocol !== 'https:')
          throw new DocError('invalid', 'Only https links open');
        if (
          asking ||
          document.activeElement !== frame.current?.iframe ||
          navigator.userActivation?.isActive === false
        )
          throw new DocError('invalid', 'Ask to open a link from a click');
        asking = true;
        const opened = await new Promise<boolean>((done) =>
          setAsk({ url: url.href, done }),
        );
        asking = false;
        if (!gone) setAsk(null);
        return { opened };
      };
      const block = blockCalls({
        editable: def ? seat.editable : editable?.(file),
        connected: connected?.(file) ?? false,
        frame: () => frame.current?.iframe,
        update: () => latest.current.update,
      });
      const given = services?.(file) ?? latest.current.host.services ?? {};
      mount(file, {
        target,
        title: file.path,
        inputs: latest.current.inputs,
        call: async (name, operation, args) => {
          const service =
            name === 'links'
              ? links
              : name === 'block' && (editable || def)
                ? (op: string, a: Json) => block(op, isProps(a) ? a : {}) as Promise<Json>
                : own(given, name);
          if (!service)
            throw new DocError('unavailable', `${name} is unavailable`);
          return service(operation, args);
        },
        onResize: (h) => {
          if (!card)
            target.style.height = `${Math.max(80, Math.min(h, 720))}px`;
        },
        onError: fail,
      }).then(
        (f) => {
          if (gone) return f.unmount();
          frame.current = f;
          f.update(latest.current.inputs);
          f.ready.then(
            () => !gone && setState('running'),
            (e) => fail(messageOf(e)),
          );
        },
        (e) => fail(messageOf(e)),
      );
      return () => {
        gone = true;
        frame.current?.unmount();
        frame.current = null;
        slots.release(me, retry);
      };
    }, [off, seen, run, file.path, file.rev, card, blocked]);

    const key = JSON.stringify(inputs);
    useEffect(() => frame.current?.update(JSON.parse(key) as Props), [key]);

    const question = ask && (
      <div
        className="docs docs-widget-ask"
        role="group"
        aria-label="Open this link?"
      >
        <span className="docs-grow docs-trunc">{ask.url}</span>
        <button
          type="button"
          className="docs-btn"
          onClick={() => ask.done(false)}
        >
          Cancel
        </button>
        <a
          className="docs-btn primary"
          href={ask.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => ask.done(true)}
        >
          Open
        </a>
      </div>
    );
    return (
      <section
        ref={outer}
        className={`docs docs-widget${card ? ' carded' : ''}`}
        aria-label="Widget"
      >
        {!card && (
          <div className="embed-head docs-row">
            <div className="docs-grow docs-row">{head}</div>
            {!off && (
              <button
                type="button"
                className="docs-icon"
                aria-label="Restart"
                title="Restart"
                onClick={() => setRun(run + 1)}
              >
                <RotateCcw size={13} />
              </button>
            )}
          </div>
        )}
        {layer ? createPortal(question, layer) : question}
        {off ? (
          seat.fallback || <p className="docs-widget-note">Widgets are paused.</p>
        ) : blocked ? (
          seat.waiting ? (
            <p className="docs-widget-note" role="status">Loading…</p>
          ) : (
            <>
              <p className="docs-notice" role="alert">{seat.problems[0]}</p>
              {seat.fallback}
            </>
          )
        ) : (
          <>
            {state === 'failed' ? (
              <p
                className="docs-notice"
                role="alert"
              >
                {problem}
              </p>
            ) : (
              state !== 'running' && (
                <p
                  className="docs-widget-note"
                  role="status"
                >
                  {state === 'waiting'
                    ? `Only ${limit} widgets run at once.`
                    : 'Starting…'}
                </p>
              )
            )}
            {state === 'failed' && seat.fallback}
            <div
              className="docs-widget-frame"
              data-widget={state}
              ref={box}
            />
          </>
        )}
      </section>
    );
  }

  return {
    pause,
    view: {
      live: true,
      shows: (f) => kindIn(f) === 'widget' || kindIn(f) === 'html',
      render: Widget,
    },
  };
}
