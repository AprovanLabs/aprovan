# Widgets

Part of the [Aprovan Docs specification](README.md).

## Definition

A widget may describe itself as literal data in `export const widget = {...}`. Hosts read it without running the widget. Widgets without it behave as section 10 describes.

```tsx
export const widget = {
  api: 1,
  title: 'Forecast',
  description: 'Projects monthly spend.',
  inputs: {
    sales: { type: 'table', required: true, columns: { item: 'string', cost: 'number' } },
    growth: { type: 'number', default: 0.05, minimum: -0.5, maximum: 1, editable: true },
  },
  outputs: { total: { type: 'number' }, projected: { type: 'table' } },
  size: { width: 560, height: 320, min: [240, 160] },
  uses: { tools: ['github.issues.list'], tasks: false },
  store: 'placement',
  fallback: { name: 'Table', props: { data: '$projected' } },
  examples: [{ sales: [{ item: 'Ads', cost: 4000 }] }],
};

export function compute({ sales, growth }) {
  const projected = sales.map((s) => ({ item: s.item, cost: s.cost * (1 + growth) }));
  return { projected, total: projected.reduce((t, s) => t + s.cost, 0) };
}

export default function Forecast({ total, projected }) { /* ... */ }
```

| Field | Meaning |
| --- | --- |
| `api` | 1. |
| `title`, `description` | For people. |
| `inputs` | Up to 32. Each is a schema plus `required` and `editable`. |
| `outputs` | Up to 16 schemas for what `compute` returns. Names differ from inputs. |
| `size` | Preferred `width` and `height` in pixels, and `min: [width, height]`. |
| `uses` | `tools` paths and `tasks` the widget asks for. Hosts refuse others. Asking grants nothing. |
| `store` | `placement` (default) keeps `store` per placement with an id. `widget` shares it across placements. |
| `fallback` | A `Table`, `Metrics`, `Bars`, `Chart`, or `Callout` block whose props read inputs and outputs. |
| `examples` | Up to 10 sets of inputs. |

`type: 'table'` is a list of at most 10,000 flat records. `columns` maps expected columns to `string`, `number`, or `boolean`.

Hosts convert text to the declared type, fill defaults for missing or null inputs, and drop undeclared props. An input that doesn't fit keeps the widget from running there.

A widget is placed with `::Embed{of="forecast.tsx"}` or, after `import: { Forecast: ./forecast.tsx }` in the file or its package, with `::Forecast`.

## Updates

`block.update({ props })` changes editable inputs. A literal or absent prop is rewritten on the block. `$name` sets that variable, in the file when saved and for the visit otherwise. Props bound to `data`, derived values, or part of a variable are refused. While presenting, every change lasts for the visit only. Errors carry a `code`: `unavailable`, `denied`, `invalid`, `conflict`, `too-large`, or `read-only`.

## Computed outputs

`export function compute(inputs)` is synchronous and pure and returns the declared outputs. It and the helpers it uses can't import modules or contain JSX. A widget with `compute` may omit its view.

Hosts run it deterministically within limits (here 200 ticks, 16 MiB, 1 Mi characters, 2 seconds, 20 runs per load) and check the result. The view receives outputs beside inputs. In `data`, `plan.md#id` reads all outputs of the placement with that id and `#id.output` one in the same file. Results are never stored. A failure gives `null` and a generic problem.

## Context

Inside the frame, `useWidget()` from `widget` returns `{ layout: 'flow' | 'box', width, height?, maxHeight?, mode: 'view' | 'edit' | 'present', writable, theme }`. Hosts send it as the reserved input `__widget`.

## Fallbacks

When a widget can't run, readers show the first available of: the block's body, the declared `fallback`, a table or figures made from outputs, the first table input, and the title and description.

## Chart

`::Chart{kind="line" items="$sales" x="month" y="revenue, cost" title="Sales" format="usd"}`

`kind` is `bar` (default), `line`, or `area`. `items` is a list of records. `x` defaults to the first field that isn't numeric and `y` to the numeric fields. `format` is one of the formats of `var`. The body is a fallback. Plain output is a table.
