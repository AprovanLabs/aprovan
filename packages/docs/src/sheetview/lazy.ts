// The sheet view for embedded files, loaded on demand.
import { createElement, lazy, Suspense } from 'react';
import { builtinData } from '../typed/names.js';
import type { FileView } from '../view/context.js';
import { Guard, Muted, Problem } from '../view/parts.js';

const Embedded = lazy(() => import('./embed.js'));

export const sheetViews: FileView[] = [
  {
    shows: (f) => (f.type ?? builtinData(f.path)) === 'sheet',
    render: (p) =>
      createElement(
        Guard,
        { fallback: createElement(Problem, null, "This sheet couldn't be shown."), children: null },
        createElement(Suspense, { fallback: createElement(Muted, null, 'Loading…') }, createElement(Embedded, p)),
      ),
  },
];
