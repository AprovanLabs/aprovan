# Sheets

Part of the [Aprovan Docs specification](README.md).

A sheet is a workbook in one `.sheet.yaml`, `.sheet.yml`, or `.sheet.json` file. It carries the [shared keys](types.md) at the root and its content under `sheet`. Only inputs and formulas are stored. Results are calculated when the file is read.

```yaml
doc: 1
title: Budget
data:
  tasks: { files: tasks/*.md }
sheet:
  version: 1
  names: { total: Summary!$B$2 }
  tabs:
    - id: costs
      title: Costs
      freeze: { rows: 1 }
      columns:
        A: { width: 200 }
        C: { format: usd }
      styles:
        - { at: "A1:C1", bold: true, fill: "#f6f6f7" }
      rows:
        - ["item", "kind", "cost"]
        - ["Ads", "marketing", 4000]
      widgets:
        - id: chart
          at: { anchor: E2, cols: 6, rows: 12 }
          block: { name: Bars, props: { items: $costs, label: item, value: cost } }
    - id: work
      title: Tasks
      from: $tasks
      fields: [title, meta.status]
    - id: summary
      title: Summary
      rows:
        - ["metric", "value"]
        - ["Total", "=SUM(Costs!C:C)"]
```

## Content

| Key | Meaning |
| --- | --- |
| `version` | 1 |
| `names` | Names for cells and ranges, written with tab titles. Writers store absolute references without `=`. |
| `tabs` | The tabs, in order |

| Tab key | Meaning |
| --- | --- |
| `id` | A variable name, used in fragments and `$` bindings |
| `title` | 1 to 31 characters without `[ ] : * ? / \`, unique ignoring case. Formulas use it. |
| `header` | Whether the first row names the fields. Default `true`. |
| `from` | `$name` of an entry in `data`. The tab shows that data and has no `rows`. |
| `fields` | The fields a `from` tab shows |
| `freeze` | `{ rows: n }` keeps the top rows in view |
| `columns` | Settings by column letter: any style, `width` in pixels, and `type: date` |
| `styles` | Styles over ranges, each with `at`. Later entries win over earlier ones and over columns. |
| `rows` | Lists of cells |
| `widgets` | Blocks floating over the grid: `{ id, at: { anchor, cols, rows }, block }` |

A style has `bold`, `italic`, `wrap`, `color` and `fill` (`#rrggbb`), `align` (`left`, `center`, `right`), and `format`, which is a core format name or an Excel format code.

Tab ids, names, widget ids, `state`, and `data` share one namespace, compared ignoring case. A name must also be valid in Excel, so `A1`, `R`, and `C` are refused.

## Cells

A cell is a number, a boolean, text, or `null`. Text starting with `=` is a formula in Excel syntax with English function names. A leading `'` forces text. Any other text stays text, even `"12"`. Writers put each row on one line as a JSON array and drop trailing empty cells.

Formulas may not refer to other workbooks; use `data` instead. Unbalanced parentheses or quotes are errors. A formula has at most 8,192 characters and 64 levels of nesting.

In a `type: date` column, ISO dates such as `2026-12-31` take part in date arithmetic and results come back as ISO text.

## Reading

| Fragment | Value |
| --- | --- |
| none | `{ tabId: rows }` |
| `costs` | Records keyed by the header. A blank header becomes the column letter and repeats get `_2`. With `header: false`, lists. |
| `costs!A1:C9` | The same, with the range's first row as the header |
| `costs!C2` | One cell |
| `total` | The cell or range a name covers |
| `/tabs/0/title` | A JSON Pointer into the stored content |

Values are unformatted. An error reads as `null`, with one problem per tab. A reference returns at most 10,000 rows. Inside the workbook, each tab id and name is in scope for widgets. Without a formula engine, formula cells read as `null`.

A workbook's own `data` can read the outputs of a widget on it, as in `outlook: "#model.rows"`. That widget sees the cells calculated from the `data` entries before that one, and a `from` tab can show the result.

## Patches

| Entry in `set` | Effect |
| --- | --- |
| `{ id: 'costs!C2', value }` | Sets a cell. `null` clears it. |
| `{ id: 'costs!A2:B3', rows }` | Replaces a range |
| `{ id: 'costs', append: rows }` | Adds rows at the end |
| `{ id: 'costs', title, … }` | Sets tab fields, or adds a tab. Renaming updates references. |
| `{ id: 'chart', at, block }` | Changes a widget. A new one needs `in: '<tab id>'` when there are several tabs. |
| `{ id: 'total', ref: 'Summary!B2' }` | Defines a name. `{ id: 'total', value }` sets the cell it names. |

`remove` takes tab, widget, and name ids, or clears a cell or range.

## Merging

Tabs merge separately. Edits to different cells merge, and rows appended on both sides are both kept. When one side inserted, deleted, or moved rows or columns and the other changed the same tab, the whole tab conflicts.

## Limits

1 MB, 32 tabs, 100,000 cells, 20,000 formulas, and 100 widgets per workbook. A result that spills past 100,000 cells is an error.

Cases are in [fixtures/sheets](fixtures/sheets/cases.json).
