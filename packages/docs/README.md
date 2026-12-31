# @aprovan/docs

The core library for [Aprovan Docs](spec/README.md), a format for Markdown documents and whiteboards with blocks, variables, and embedded files. It parses, edits, links, merges, and checks them. It has no runtime dependencies, makes no network requests, and runs the same in Node, browsers, workers, and webviews.

````markdown
---
doc: 1
title: Reading concepts
state:
  lang: { type: enum, values: [es, en], default: es }
---

::Choice{bind="lang"}

:::Embed{of="../demos/reader.tsx" lang="$lang"}
[Open the reader source](../demos/reader.tsx)
:::
````

## Install

Inside this repository, depend on `"@aprovan/docs": "workspace:*"`. Elsewhere, build it from a pinned commit with `pnpm --filter @aprovan/docs build` and use `package.json` and `dist/`, or install the tarball attached to a `docs-v*` GitHub release.

## Use

```ts
import { parse, blocksOf, describe, refsOf, resolveRef, validate, fileTree } from '@aprovan/docs';

const doc = parse(source); // never throws on bad content
const { title, summary, tags, sections } = describe(doc);
const embeds = blocksOf(doc.children).filter((b) => b.name === 'Embed');

for (const { ref } of refsOf(doc)) console.log(resolveRef('guide/intro.md', ref));

const problems = validate(doc, { path: 'guide/intro.md', tree: fileTree(allPaths) });
```

Every node carries `start` and `end` offsets into `doc.source`.

### Edit in place

Edits rewrite only what changes.

```ts
import { setMeta, updateBlock, writeBlock, replaceSection, followMoves } from '@aprovan/docs';

let next = setMeta(source, { title: 'New title' });
next = updateBlock(next, 'hero', { props: { lang: 'en', rows: [1, 2] } });
next = replaceSection(next, 'pricing', 'Free for now.');
next += `\n${writeBlock({ name: 'Embed', props: { of: 'demo.tsx' } })}\n`;

// Keep links working after files move.
next = followMoves(next, 'guide/intro.md', { demos: 'examples' });
```

Editing a document from a newer major version throws a `DocError` with code `read-only`.

### Merge

```ts
import { merge, settle } from '@aprovan/docs';

const result = merge(base, mine, theirs);
if (result.conflicts.length) {
  const text = settle(result, (c) => (c.key === 'title' ? c.theirs : c.mine));
}
```

Pass `{ path }` to merge a whiteboard per element or another text file by line.

### Variables and output

```ts
import { defaults, propsOf, isShown, fill, toPlain } from '@aprovan/docs';

const values = { ...defaults(doc.state), lang: 'en' };
const props = propsOf(embeds[0], values);
const markdown = toPlain(doc, { values });
```

### Host blocks

Functions that interpret blocks accept `blocks`, a map of extra definitions in the same shape as `CORE_BLOCKS`.

```ts
import type { BlockDefs } from '@aprovan/docs';

const blocks: BlockDefs = {
  Gallery: {
    body: 'fallback',
    props: { type: 'object', properties: { cover: { type: 'string', format: 'ref' } } },
  },
};
```

### Whiteboards

```ts
import { expandBoard, patchBoard, shortenBoard, boardRefs, followBoardMoves } from '@aprovan/docs/board-model';

let board = expandBoard({
  elements: [
    { id: 'ideas', type: 'frame', name: 'Ideas', x: 0, y: 0, width: 1200, height: 700 },
    { id: 'poll', type: 'embed', of: 'concepts/poll.tsx', frame: 'ideas' },
  ],
});
board = patchBoard({ set: [{ id: 'poll', x: 100 }] }, { prior: board });
const outline = shortenBoard(board, 'ideas');
board = followBoardMoves(board, 'concepts.excalidraw', { 'concepts/poll.tsx': 'poll.tsx' });
```

## API

| Area | Functions |
| --- | --- |
| Parsing | `parse`, `walk`, `blocksOf`, `isBlock`, `sourceOf`, `textOf`, `toBlock` |
| Files | `kindOf`, `extensionOf`, `stemOf`, `isMarkdown`, `isMedia`, `mediaType`, `revOf` |
| References | `resolveRef`, `formatRef`, `encodePath`, `normalizePath`, `relativePath`, `refsOf`, `relink`, `followMoves`, `fileTree` |
| Outline | `describe`, `sections`, `anchor`, `slides`, `slug` |
| Variables | `defaults`, `lookup`, `fill`, `format`, `resolveValue`, `bindingOf`, `misfit` |
| Blocks | `CORE_BLOCKS`, `propsOf`, `isShown`, `eachItems`, `tableOf` |
| Editing | `applyEdits`, `setMeta`, `replaceSection`, `writeBlock`, `updateBlock` |
| Merging | `merge`, `settle` |
| Output and checks | `toPlain`, `validate` |
| Hosting | `Host`, `callService` |
| `/board-model` | `parseBoard`, `writeBoard`, `expandBoard`, `shortenBoard`, `patchBoard`, `mergeBoards`, `blockIn`, `embedIn`, `embedFields`, `boardRefs`, `relinkBoard`, `followBoardMoves`, `describeBoard`, `framesOf`, `cardSize`, `boxOf`, `freeSpot` |

## Develop

```bash
pnpm --filter @aprovan/docs check
UPDATE_FIXTURES=1 pnpm --filter @aprovan/docs test   # refresh fixture expectations
pnpm --filter @aprovan/docs release                  # dry run; add --yes to publish
```

The build bundles the Markdown and YAML parsers into `dist/`, so that folder works on its own. Their licenses are in `dist/THIRD-PARTY-NOTICES.md`.
