// Views that later slices add. A host's own `views.files` come first.
import type { ReactNode } from 'react';
import { sheetViews } from '../sheetview/lazy.js';
import { STAGE_VIEWS, stageViews } from '../stage/index.js';
import { CHART_VIEWS } from './chart.js';
import type { BlockProps, FileView } from './context.js';

export const BUILTIN_FILES: FileView[] = [...sheetViews, ...stageViews];
export const BUILTIN_BLOCKS: Record<string, (p: BlockProps) => ReactNode> = {
  ...STAGE_VIEWS,
  ...CHART_VIEWS,
};
