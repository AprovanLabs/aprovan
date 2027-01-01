# Staged decks

Part of the [Aprovan Docs specification](README.md).

A `.slides.md` deck with a `deck` mapping in its frontmatter is a **staged deck**. Its slides are drawn on a fixed stage scaled to fit. A deck without that mapping is shown as before. Slides still split at each top-level `##`, and `notes` blocks still hold speaker notes.

`````markdown
---
doc: 1
title: Launch review
deck:
  version: 1
  size: "16:9"
  theme: light
  numbers: true
  logo: assets/logo.png
---

# Launch review

Spring results

## Spend so far

::Slide{#spend layout="split"}

Ads took most of the budget.

:::Area{slot="right"}
![Spend by channel](assets/spend.png)
:::

## The model

::Slide{#model layout="blank" background="#101828"}

::::Area{#warning x=840 y=280 w=360 h=160}
:::Callout{tone="warn"}
Over budget by June.
:::
::::
`````

## Settings

| Key | Value | Default |
| --- | --- | --- |
| `version` | A positive integer. A newer version opens read-only. | 1 |
| `size` | `"16:9"` (1280×720) or `"4:3"` (960×720) | `"16:9"` |
| `theme` | `light`, `dark`, or a reference to a `design.md` | `light` |
| `numbers` | Whether slides after the cover show their number | `false` |
| `logo` | A reference to an image shown in the lower left | none |

An invalid setting is reported and the default is used. Writers keep unknown keys.

## Slides

`::Slide` is an optional leaf directly after a slide's heading, or first on the cover.

- Its id is a fragment for the whole slide and survives a new title. Without one, the heading's section id names the slide.
- `layout` is one of the layouts below. The cover defaults to `title` and other slides to `content`.
- `background` is a `#rrggbb` color or a reference to an image.
- `hidden` leaves the slide out of presentations, printing, and numbering.

`:::Area` places its content in a `slot`, or at `x`, `y`, `w`, `h` in stage pixels. Content outside every area fills `main`. Later areas draw on top, and source order is reading order. An area naming a slot its layout lacks is shown in `main`.

Outside a staged deck `Slide` draws nothing and `Area` draws its content. Plain output drops both wrappers. [blocks/slides.json](blocks/slides.json) defines them.

## Layouts

`title` and `section` show the heading large, `content` and `split` show it, and `full` and `blank` hide it but keep it for navigation. Rectangles are `x, y, w, h`.

16:9:

| Layout | Heading | main | right |
| --- | --- | --- | --- |
| `title` | 88, 96, 1104, 280 | 88, 408, 1104, 232 |  |
| `section` | 88, 120, 1104, 250 | 88, 400, 1104, 220 |  |
| `content` | 88, 64, 1104, 84 | 88, 176, 1104, 472 |  |
| `split` | 88, 64, 1104, 84 | 88, 176, 524, 472 | 668, 176, 524, 472 |
| `full` | hidden | 0, 0, 1280, 720 |  |
| `blank` | hidden | 88, 64, 1104, 584 |  |

4:3:

| Layout | Heading | main | right |
| --- | --- | --- | --- |
| `title` | 64, 96, 832, 280 | 64, 408, 832, 232 |  |
| `section` | 64, 120, 832, 250 | 64, 400, 832, 220 |  |
| `content` | 64, 64, 832, 84 | 64, 176, 832, 472 |  |
| `split` | 64, 64, 832, 84 | 64, 176, 396, 472 | 500, 176, 396, 472 |
| `full` | hidden | 0, 0, 960, 720 |  |
| `blank` | hidden | 64, 64, 832, 584 |  |

## Themes

A theme has a background, text, muted, and accent color, and fonts for headings and body. From a `design.md`, whose tokens sit in frontmatter or `yaml` blocks:

| Token | Theme |
| --- | --- |
| `colors.surface`, else `colors.background` | background |
| `colors.on-surface` | text |
| `colors.primary` | accent |
| `colors.muted`, else `colors.outline` | muted |
| `typography.*.fontFamily` | the closest bundled or system family |

Invalid or missing values come from `light`. Decks carry no CSS of their own.

## Widgets and whiteboards

Blocks in an `Area` receive a `box` layout of that size. So does a single embed that fills `main` alone. While presenting, blocks receive the `present` mode, and changes to their inputs and to variables last only for that presentation.

`::Embed{of="board.excalidraw#frame"}` shows one frame of a whiteboard, named by id or name, without its outline. While presenting, the cards in that frame are live.

## Patches

Tools may change a staged deck with `{ set, remove }`:

- A slide takes `id` and any of `layout`, `hidden`, `background`, `title`, `body`, and `index`. `body` replaces everything after the heading and `::Slide` except notes. `index` counts from 0, and the cover stays first. A new id with `title` adds a slide.
- An area takes `id` and any of `slot`, `x`, `y`, `w`, `h`, and `body`.
- `null` removes a field. `remove` deletes slides or areas.

Concurrent edits merge as Markdown.

[Fixtures](fixtures/slides/) show a deck and what it reads as.
