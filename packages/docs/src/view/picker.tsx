import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { FileEntry } from '../host.js';
import { useDocs } from './context.js';
import { FileIcon } from './parts.js';

/** Asks the person for a file to embed in `from`. */
export type Pick = (from: string, done: (file: FileEntry) => void) => void;

function Picker({
  from,
  done,
  close,
}: {
  from: string;
  done: (file: FileEntry) => void;
  close: () => void;
}): ReactNode {
  const { files } = useDocs();
  const box = useRef<HTMLDialogElement>(null);
  const [q, setQ] = useState('');
  useEffect(() => box.current?.showModal(), []);
  const hits = files
    .filter(
      (f) =>
        f.path !== from &&
        `${f.path} ${f.title ?? ''}`.toLowerCase().includes(q.toLowerCase()),
    )
    .slice(0, 50);
  const choose = (f: FileEntry): void => {
    box.current?.close();
    close();
    setTimeout(() => done(f), 0);
  };
  return (
    <dialog
      ref={box}
      className="docs docs-picker"
      aria-label="Embed a file"
      onClose={close}
    >
      <input
        className="docs-field"
        autoFocus
        aria-label="Find a file to embed"
        placeholder="Find a file"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && hits[0]) choose(hits[0]);
        }}
      />
      <ul>
        {hits.map((f) => (
          <li key={f.path}>
            <button
              type="button"
              onClick={() => choose(f)}
            >
              <FileIcon file={f} />
              <span className="docs-trunc">{f.path}</span>
            </button>
          </li>
        ))}
      </ul>
    </dialog>
  );
}

/** The host's picker, or a plain list of files. */
export function usePicker(): [Pick, ReactNode] {
  const own = useDocs().views.pick;
  const [open, setOpen] = useState<{
    from: string;
    done: (file: FileEntry) => void;
  } | null>(null);
  if (own) return [own, null];
  return [
    (from, done) => setOpen({ from, done }),
    open && (
      <Picker
        {...open}
        close={() => setOpen(null)}
      />
    ),
  ];
}
