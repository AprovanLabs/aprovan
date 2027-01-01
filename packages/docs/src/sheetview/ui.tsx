import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export type Item = { label: string; run?: () => void; hint?: string; on?: boolean; off?: boolean; danger?: boolean; icon?: ReactNode } | '-' | { custom: ReactNode };

export function Menu({ x, y, items, close }: { x: number; y: number; items: Item[]; close(): void }): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ left: x, top: y });
  const end = useRef(close);
  end.current = close;
  useLayoutEffect(() => {
    const b = box.current!;
    setAt({ left: Math.max(8, Math.min(x, innerWidth - b.offsetWidth - 8)), top: Math.max(8, Math.min(y, innerHeight - b.offsetHeight - 8)) });
    b.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  }, [x, y]);
  useEffect(() => {
    const away = (e: PointerEvent): void => {
      if (!box.current?.contains(e.target as Node)) end.current();
    };
    const gone = (): void => end.current();
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('resize', gone);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('resize', gone);
    };
  }, []);
  return createPortal(
    <div
      ref={box}
      className="docs sheet-menu"
      role="menu"
      style={at}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault();
          return close();
        }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const all = [...box.current!.querySelectorAll<HTMLElement>('[role^=menuitem]:not(:disabled)')];
        const i = all.indexOf(document.activeElement as HTMLElement);
        all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
      }}
    >
      {items.map((it, i) =>
        it === '-' ? (
          <hr key={i} />
        ) : 'custom' in it ? (
          <div key={i}>{it.custom}</div>
        ) : (
          <button
            key={i}
            type="button"
            role={it.on === undefined ? 'menuitem' : 'menuitemcheckbox'}
            aria-checked={it.on}
            disabled={it.off}
            className={it.danger ? 'danger' : undefined}
            onClick={() => {
              close();
              it.run?.();
            }}
          >
            {it.icon}
            <span className="docs-grow">{it.label}</span>
            {it.on && <span aria-hidden>✓</span>}
            {it.hint && <kbd>{it.hint}</kbd>}
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}

export function Dialog({ title, close, submit, action = 'Save', children }: { title: string; close(): void; submit?: () => string | void; action?: string; children: ReactNode }): ReactNode {
  const box = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    box.current?.showModal();
  }, []);
  return (
    <dialog ref={box} className="docs sheet-dialog" aria-label={title} onClose={close} onKeyDown={(e) => e.stopPropagation()}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!submit) return close();
          try {
            const why = submit();
            if (why) setError(why);
            else close();
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          }
        }}
      >
        <h2>{title}</h2>
        {children}
        {error && <p className="docs-err docs-sm" role="alert">{error}</p>}
        <footer>
          {submit && (
            <button type="button" className="docs-btn" onClick={close}>
              Cancel
            </button>
          )}
          <button type="submit" className="docs-btn primary">
            {submit ? action : 'Done'}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

export const Field = ({ label, children }: { label: string; children: ReactNode }): ReactNode => (
  <label className="sheet-field">
    <span>{label}</span>
    {children}
  </label>
);

export function Tool({ label, on, off, run, children, wide }: { label: string; on?: boolean; off?: boolean; run(e: React.MouseEvent<HTMLButtonElement>): void; children: ReactNode; wide?: boolean }): ReactNode {
  return (
    <button type="button" className={`sheet-tool${wide ? ' wide' : ''}`} title={label} aria-label={label} aria-pressed={on} disabled={off} onMouseDown={(e) => e.preventDefault()} onClick={run}>
      {children}
    </button>
  );
}

export function download(name: string, data: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
