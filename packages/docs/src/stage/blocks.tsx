import type { ReactNode } from 'react';
import type { BlockProps } from '../view/context.js';

/** Outside a staged deck, Slide draws nothing and Area draws its content. */
export const STAGE_VIEWS: Record<string, (p: BlockProps) => ReactNode> = {
  Slide: ({ scope }) => (scope.editing ? <p className="k-hidden">Slide settings</p> : null),
  Area: ({ children }) => (children ? <div className="doc-flow">{children}</div> : null),
};
