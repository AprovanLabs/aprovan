import { useMemo, type ReactNode } from 'react';
import { slideAt } from '../deck/model.js';
import type { Doc } from '../parse.js';
import { useDocs } from '../view/context.js';
import { Problem } from '../view/parts.js';
import { Fit, shownDeck, Stage, useTheme } from './stage.js';

/** One slide of an embedded deck: the one named, or the first. */
export function SlideEmbed({ doc, path, title, hash }: { doc: Doc; path: string; title: string; hash?: string }): ReactNode {
  const hide = useDocs().views.hide;
  const deck = useMemo(() => shownDeck(doc, hide), [doc, hide]);
  const { theme } = useTheme(deck, path);
  const shown = deck.slides.filter((s) => !s.hidden);
  const slide = hash ? slideAt(deck, hash) : (shown[0] ?? deck.slides[0]);
  if (!slide) return <Problem>There's no slide {hash} here.</Problem>;
  return (
    <div className="st-excerpt">
      <Fit deck={deck}>
        <Stage
          deck={deck}
          slide={slide}
          theme={theme}
          title={title}
        />
      </Fit>
      {!hash && (
        <p className="docs-xs docs-mut embed-count">
          {shown.length} {shown.length === 1 ? 'slide' : 'slides'}
        </p>
      )}
    </div>
  );
}
