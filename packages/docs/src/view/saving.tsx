import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type { Version } from '../host.js';
import type { Saver, SaveState } from '../save.js';
import { idOf, useDocs } from './context.js';

export interface SavingProps {
  path: string;
  /** The latest version the host has read. */
  version: Version;
  readOnly?: boolean;
  onSaved?: (version: Version) => void;
}

/** Waits for saves left by an earlier visit before opening a file. */
export function Opening({
  path,
  version,
  wait,
  children,
}: {
  path: string;
  version: Version;
  wait: ReactNode;
  children: (id: string, opened: Version, stale: string) => ReactNode;
}): ReactNode {
  const docs = useDocs();
  const id = version.id ?? idOf(docs.get(path) ?? { path });
  const [first] = useState(version);
  const [opened, setOpened] = useState<Version | null>(() =>
    docs.saves.isLeaving(id) ? null : version,
  );
  const latest = useRef(docs);
  latest.current = docs;
  const waiting = !opened;
  useEffect(() => {
    if (!waiting) return;
    let on = true;
    void latest.current.saves
      .settled(id)
      .then(() => latest.current.host.files.read(path))
      .catch(() => first)
      .then((v) => on && setOpened(v));
    return () => {
      on = false;
    };
  }, [id, path, first, waiting]);
  return opened ? children(id, opened, first.rev) : wait;
}

/** Connects a view to the saver of its file. */
export function useSaver(
  id: string,
  opened: Version,
  stale: string,
  { path, version, onSaved }: SavingProps,
): { saver: Saver; state: SaveState } {
  const docs = useDocs();
  const { saves } = docs;
  const [saver] = useState(() => saves.saver(id, path, opened));
  saver.path = path;
  const state = useSyncExternalStore(saver.subscribe, saver.get, saver.get);
  saver.onSaved = (v) => onSaved?.(v);
  const newest = docs.get(path)?.rev ?? version.rev;
  const { rev, text } = version;
  useEffect(() => {
    if (rev === stale && opened.rev !== stale) return;
    saver.receive({ rev, text }, newest);
  }, [saver, rev, text, newest, state.status, stale, opened.rev]);
  useEffect(() => {
    const release = saves.hold(id, saver);
    const warn = (e: BeforeUnloadEvent): void => {
      saver.collect();
      if (!saver.dirty) return;
      void saver.flush();
      e.preventDefault();
    };
    const hide = (): void => {
      if (document.visibilityState === 'hidden') void saver.flush();
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('visibilitychange', hide);
      release();
    };
  }, [saves, id, saver]);
  return { saver, state };
}

const STATUS = {
  saved: 'Saved',
  dirty: 'Editing…',
  saving: 'Saving…',
  error: 'Not saved',
  conflict: 'Not saved',
};

export function SaveStatus({
  state,
  touched,
}: {
  state: SaveState;
  touched: boolean;
}): ReactNode {
  if (!touched && state.status === 'saved') return null;
  const bad = state.status === 'error' || state.status === 'conflict';
  return (
    <span
      className={`docs-xs save-state ${bad ? 'docs-err' : 'docs-faint'}`}
      role="status"
    >
      {STATUS[state.status]}
    </span>
  );
}

/** Asks which version to keep, or offers to retry. */
export function SaveNotice({
  saver,
  state,
  what,
  show = false,
}: {
  saver: Saver;
  state: SaveState;
  what: string;
  show?: boolean;
}): ReactNode {
  if (state.theirs)
    return (
      <div
        className="docs-notice docs-col docs-save"
        role="alert"
      >
        <span>
          <b>This {what} changed while you were editing.</b> Your changes are
          still here.
        </span>
        {show && (
          <details>
            <summary>Show the current version</summary>
            <pre>{state.theirs.text}</pre>
          </details>
        )}
        <div className="docs-row">
          <button
            type="button"
            className="docs-btn"
            onClick={() => saver.discard()}
          >
            Use current version
          </button>
          <button
            type="button"
            className="docs-btn"
            onClick={() => void saver.overwrite()}
          >
            Overwrite with mine
          </button>
        </div>
      </div>
    );
  if (state.status !== 'error') return null;
  return (
    <div
      className="docs-notice docs-row docs-save"
      role="alert"
    >
      <span className="docs-grow">Couldn't save: {state.problem}</span>
      <button
        type="button"
        className="docs-btn"
        onClick={() => void saver.flush()}
      >
        Try again
      </button>
    </div>
  );
}
