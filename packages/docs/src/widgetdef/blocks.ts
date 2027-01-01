// Core blocks the widgets slice adds.
import type { BlockDefs, Schema } from '../blocks.js';
import type { Block } from '../parse.js';
import { plainTable } from '../plain.js';
import type { Props } from '../types.js';
import { format, FORMATS } from '../values.js';
import { chartOf } from './chart.js';

const text: Schema = { type: 'string' };

export const WIDGET_BLOCKS: BlockDefs = {
  Chart: {
    description: 'A bar, line, or area chart of records.',
    body: 'fallback',
    props: {
      type: 'object',
      properties: {
        kind: { enum: ['bar', 'line', 'area'] },
        items: { type: 'array' },
        x: text,
        y: { anyOf: [{ type: 'array', items: text }, text] },
        title: text,
        format: { enum: FORMATS },
      },
      required: ['items'],
      additionalProperties: false,
    },
  },
};

export const WIDGET_PLAIN: Record<
  string,
  (block: Block, props: Props, body: string) => string | undefined
> = {
  Chart: (_b, p, body) => {
    if (body) return body;
    const c = chartOf(p);
    if (!c.labels.length || !c.series.length) return undefined;
    const t = plainTable(
      [c.x, ...c.series.map((s) => s.name)],
      c.labels.map((l, i) => [l, ...c.series.map((s) => (s.values[i] == null ? null : format(s.values[i], c.format)))]),
    );
    return c.title ? `**${c.title.replace(/[\\`*_[\]<>|]/gu, '\\$&')}**\n\n${t}` : t;
  },
};
