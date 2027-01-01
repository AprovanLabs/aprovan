// The Chart block. The widgets slice fills this in.
import type { ReactNode } from 'react';
import type { BlockProps } from './context.js';

export const CHART_VIEWS: Record<string, (p: BlockProps) => ReactNode> = {};
