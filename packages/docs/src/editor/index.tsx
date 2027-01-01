import { lazy, Suspense, type ReactNode } from 'react';
import type { DeckEditorProps } from '../stage/editor.js';
import { Guard } from '../view/parts.js';
import type { EditorProps } from './types.js';

const Lazy = lazy(() =>
  import('./editor.js').then((m) => ({ default: m.Editing })),
);

/** Starts loading the editor before it is shown. */
export const preloadEditor = (): Promise<void> =>
  import('./editor.js').then(
    () => undefined,
    () => undefined,
  );

/**
 * A document to edit in place. It saves through the host and leaves
 * untouched source exactly as written.
 */
export function Editor(props: EditorProps): ReactNode {
  return (
    <Guard
      fallback={
        <div className="docs">
          <p
            className="docs-notice"
            role="alert"
          >
            The editor couldn't load. Reload the page to try again.
          </p>
          <pre className="docs-source">{props.version.text}</pre>
        </div>
      }
    >
      <Suspense fallback={<div className="rich-wait" />}>
        <Lazy {...props} />
      </Suspense>
    </Guard>
  );
}

export type { Ask, EditorProps, Selection } from './types.js';

const LazyDeck = lazy(() =>
  import('../stage/editor.js').then((m) => ({ default: m.DeckEditing })),
);

/** Edits a staged deck slide by slide. Decks without `deck` settings use `Editor`. */
export function DeckEditor(props: DeckEditorProps): ReactNode {
  return (
    <Guard
      fallback={
        <div className="docs">
          <p
            className="docs-notice"
            role="alert"
          >
            The editor couldn't load. Reload the page to try again.
          </p>
          <pre className="docs-source">{props.version.text}</pre>
        </div>
      }
    >
      <Suspense fallback={<div className="rich-wait" />}>
        <LazyDeck {...props} />
      </Suspense>
    </Guard>
  );
}

export type { DeckEditorProps };
