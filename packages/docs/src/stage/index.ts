// Views for staged decks. The slides slice fills this in.
import type { ReactNode } from 'react';
import type { BlockProps, FileView } from '../view/context.js';

export const STAGE_VIEWS: Record<string, (p: BlockProps) => ReactNode> = {};
export const stageViews: FileView[] = [];
