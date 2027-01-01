# Types and packages

Part of the [Aprovan Docs specification](README.md).

## Types

Beside its kind, a file may have a **type**. The kind still decides how a host stores the file.

| File | Type |
| --- | --- |
| `*.md` | `document` |
| `*.slides.md` | `deck` |
| `*.excalidraw` | `whiteboard` |
| `*.sheet.yaml`, `*.sheet.yml`, `*.sheet.json` | `sheet` |
| `*.<type>.md`, `.yaml`, `.yml`, `.json` | `<type>`, when the file has an integer `doc` and a mapping under the key `<type>` |

Type names match `^[a-z][a-z0-9-]{0,31}$`. The suffix is compared in lower case. These names are reserved for the format and hosts: `document`, `doc`, `deck`, `slides`, `sheet`, `whiteboard`, `board`, `widget`, `html`, `data`, `image`, `video`, `extension`, `package`, `schema`, `config`, `lock`, `agent`, `collection`, `book`, `longform`, `shelf`, and the shared keys.

```yaml
doc: 1
id: 51d0c3aa90
title: Roadmap
data:
  spend: costs.yaml
kanban:
  version: 1
  cards:
    - id: pricing
      title: Set prices
      spec: README.md#pricing
      block: { name: Embed, props: { of: chart.tsx, rows: $spend } }
```

- The **shared keys** `doc`, `id`, `title`, `summary`, `tags`, `links`, `state`, `data`, and `import` mean what they mean in frontmatter. JSON and YAML files keep them at the root.
- The mapping under the type's key is the **content**. `version` there is a positive integer, 1 when absent.
- Writers preserve unknown keys and keep the file's encoding. New files put shared keys first.
- A file whose `doc` or content `version` the reader doesn't support opens read-only.
- A file of a type the reader doesn't know is preserved exactly. Only its shared keys are interpreted.
- A typed data file owns the folder named without its whole suffix, after whiteboards.

## Declaring a type

A declaration has `name`, `label` (at most 24 characters), `version`, `encoding` (`md`, or `yaml` or `json` for either), and a `schema` for the content. Optional: `description`, `oldest`, `exposes` (content keys `data` may return), `view`, and `template`. Schemas reach 12 levels and 500 nodes.

Schemas gain `key` (on a list of objects, the field holding each item's id), `format: "block"` (an object holding a block), `format: "markdown"` (text whose links are followed), `title`, `default`, `minimum`, and `maximum`. Ids match `^[A-Za-z_][\w-]{0,63}$` and are unique in the file.

A file holds at most 200 blocks. A block's id is its own `id`, else the id of the item around it.

## Data

`data` reads a typed data file as its exposed content without `version`. `#/…` is a JSON Pointer and any other fragment is defined by the type, by default an item's id. A bare `#fragment` names a place in the same file. Reading a file loads that file's own `data`, through at most 8 files. A cycle yields `null`. Computed values are never stored.

## Packages

A `docpack.yaml` of at most 32 KB makes its folder and everything below a **package**. The nearest one above a file applies.

```yaml
doc: 1
id: 7c1e9a04b2
title: Spring launch
summary: Plan, budget, and review.
tags: [launch]
open: README.md
order: [README.md, review.slides.md]
import:
  Forecast: ./widgets/forecast.tsx
extensions:
  books: { version: 0.1.0 }
```

- Only `doc` is required. `title` defaults to the folder's name.
- `open` and `order` are relative paths inside the package. Without `open`, `README.md` and then the first entry of `order` is shown. A named `open` file speaks for the folder.
- `import` applies to every file in the package, resolved from the manifest. A file's own entry wins.
- `extensions` records what the package uses, with an optional `sha256`. It installs nothing.
- References resolve as everywhere else. Editors should save uploads to `assets/` in the package.

[Fixtures](fixtures/types/) show which type a file has.
