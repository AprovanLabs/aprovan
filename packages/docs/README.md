# @aprovan/docs

The library for [Aprovan Docs](spec/README.md), a format for Markdown documents and whiteboards with blocks, variables, and embedded files. It parses, edits, links, merges, checks, and shows them. The core has no runtime dependencies, makes no network requests, and runs the same in Node, browsers, workers, and webviews.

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

Pass `{ path }` to merge a whiteboard per element, JSON or YAML data per key, or another text file by line.

### Review changes

```ts
import { diff, undoHunks, revert, fold, sessions } from '@aprovan/docs';

const { hunks, summary } = diff(before, after); // "Edited Storage and added Sync"
const kept = undoHunks(before, after, [hunks[0].id]); // reject one change

// Take earlier steps out of the current file and keep later edits.
const { text, conflicts, merged } = revert(current, [{ before, after }]);
if (merged) settle(merged, 'theirs'); // `mine` is current, `theirs` is earlier

const net = fold(steps); // one net step, even when others edited in between
const rows = sessions(entries, { gap: 10 * 60_000 });
```

These take `{ path }` too. `null` stands for a file that doesn't exist. When a whole-file conflict involves a missing file, `conflict.absent` lists those sides. `undoHunks` throws a `DocError` with code `not-found` for an id from other versions.

Changed answers come first in a diff, with `scope: 'answer'` and the variable's name in `at`.

### Comments and briefs

```ts
import { anchorFor, locate, summarize, briefText } from '@aprovan/docs';

const anchor = anchorFor(source, { start: 120, end: 160 }); // or a section, block, or element id
const place = locate(edited, anchor); // { at, span }, or null when it's gone

const brief = {
  intent: 'revise',
  files: [{ path: 'plan.md', before, after }],
  threads: [{ id: 't1', file: 'plan.md', anchor, comments }],
};
summarize(brief).text; // "2 answers and 1 edit"
const message = briefText({ ...brief, limit: 12000 });
```

A thread's `file` matches a file's path or its frontmatter `id`.
### Variables and output

```ts
import { defaults, propsOf, isShown, fill, toPlain } from '@aprovan/docs';

const values = { ...defaults(doc.state), lang: 'en' };
const props = propsOf(embeds[0], values);
const markdown = toPlain(doc, { values });
```

### Saved answers

A variable with `saved: true` keeps its answer in the frontmatter. Its `default` is only a recommendation, and `defaults` gives `null` until someone answers.

```markdown
---
state:
  lookup: { type: enum, saved: true, label: Where should lookup run?, values: [server, hybrid], default: hybrid }
  spikes: { type: list, saved: true, values: [recall, mastery] }
  budget: { type: string, saved: true, label: What budget is acceptable? }
---

**Server only.** One API answers every request.

::Option{bind="lookup" value="server"}

**Hybrid.** A local index works offline.

::Option{bind="lookup" value="hybrid"}

::Choice{bind="spikes" label="Which spikes?"}

::Input{bind="budget" multiline}
```

```ts
import { answers, setValue, setValues, showValue, valuesOf, matches } from '@aprovan/docs';

let next = setValue(source, 'lookup', 'server'); // rewrites only that entry
next = setValues(next, { spikes: ['recall'], budget: null }); // null clears

for (const a of answers(next)) console.log(a.label, showValue(a), a.at);

const ready = matches({ bind: 'spikes', is: 'recall' }, valuesOf(next));
```

`setValue` throws a `DocError` with code `not-found` for an unknown variable and `invalid` for a variable that isn't saved or a value that doesn't fit. Saved text is capped at `MAX_TEXT` (4000) characters. `merge` combines answers to different questions, and `toPlain` prints them.

### Widget inputs

`@aprovan/docs/widget-def` reads `export const widget` ([spec](spec/widgets.md)). Pass `define` to `widgets()` and add `WIDGET_RUNTIME` to those frames, or use `useSeat` in your own view. `widgetEvaluator(run)` plugs a sandbox into `loadAsync`.

A widget declares the inputs people may change. `updateProps` saves a change to the saved variable a prop is bound to, or else rewrites the prop on the block or card.

```ts
import { readEditable, updateProps } from '@aprovan/docs';

const editable = readEditable({ layout: { enum: ['list', 'grid'] }, size: { type: 'number' } });
if (editable) {
  const next = updateProps(source, 'hero', { layout: 'grid' }, editable); // block id or BlockNode
  const saved = updateProps(board, 'poll', { size: 3 }, editable, { path: 'plan.excalidraw' });
}
```

`readEditable` returns `undefined` for a declaration it can't enforce. `updateProps` throws `invalid` for undeclared props, `of`, and values that don't fit.

### Data from other files

`data` in frontmatter fills read-only variables from files. Evaluation lives in a separate entry.

```yaml
data:
  contracts: ../shared/contracts.yaml#/services
  chapters: { files: chapters/*.md, sort: [path] }
```

```ts
import { affects, load, loadFrom, snapshot } from '@aprovan/docs/data';

const { values, refs, deps, problems } = load(source, 'docs/api.md', snapshot(files));
toPlain(source, { values, refs });
affects(deps, 'shared/contracts.yaml'); // whether to load again
await loadFrom(host.files, source, 'docs/api.md');
```

The views load `data` on their own. Give the host a `data(path, source, values)` function to evaluate it elsewhere, such as on a server.

### Types and packages

Every document type goes through one adapter. Declare a type and the existing `merge`, `diff`, and answer functions handle its files when given their `path`. [spec/types.md](spec/types.md) describes the format.

```ts
import { followFileMoves, patchFile, readPack, registerTypes } from '@aprovan/docs';

registerTypes('acme', [
  {
    name: 'kanban',
    label: 'Kanban',
    version: 1,
    encoding: 'yaml',
    schema: { type: 'object', properties: { cards: { type: 'array', key: 'id', items: { type: 'object' } } } },
  },
]);
patchFile('plan.kanban.yaml', source, { set: [{ id: 'pricing', title: 'Set prices' }] });
followFileMoves('plan.kanban.yaml', source, { 'spec.md': 'specs/spec.md' });
readPack(manifest, 'launch').title;
```

`loadAsync`, `queryAsync`, and `readAsync` in `@aprovan/docs/data` run evaluators for computed data. In views, `FileScope` and `Placed` put a block in any typed file, and `TypedView` shows a file generically.

`@aprovan/docs/pack` moves packages as zip files.

```ts
import { exportPack, importPack } from '@aprovan/docs/pack';

const { zip, leaving } = await exportPack('launch', files); // tree paths
const got = await importPack(zip, { accepts: (path, size) => undefined });
// got.files, got.skipped, and got.held (code to keep from running)
```

### Sheets

`.sheet.yaml` and `.sheet.json` workbooks ([spec/sheets.md](spec/sheets.md)) work with `patchFile`, `merge`, and `diff`. `@aprovan/docs/sheet-model` reads and edits them without an engine. `@aprovan/docs/sheet-calc` calculates formulas with IronCalc and converts CSV and xlsx. Hand it the bytes of `@aprovan/docs/ironcalc.wasm`; it caps the engine's memory.

```ts
import { calcClient, compileCalc, evaluatorFor } from '@aprovan/docs/sheet-calc';

const client = calcClient({ spawn: () => port, wasm: () => compileCalc(bytes, 160) });
await loadAsync(source, path, files, {}, { evaluators: { sheet: evaluatorFor(client) } });
// In the worker: const serve = serveCalc((m) => postMessage(m));
```

`SheetEditor` in `@aprovan/docs/sheet` edits a workbook. Call `setSheetEngine({ wasm, worker })` first. Embedded sheets then show as tables. Pages need `'wasm-unsafe-eval'` in their content security policy.

### Extensions

`@aprovan/docs/extensions` reads optional `.extension.json` bundles and enforces what their views may reach. [`@aprovan/docs-books`](../docs-books) is an example.

```ts
import { prepareView, readExtension, viewCalls, viewFor } from '@aprovan/docs/extensions';

const { manifest } = readExtension(bundle);
const view = viewFor(manifest, path, meta);
const { input, grant } = prepareView(manifest, view!, path, files, true);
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

Give elements a `choice` to let people pick between them. The answer functions above work on whiteboards when given `{ path }`, with element ids as values.

```ts
import { boardAnswers, choiceIn, chooseOnBoard, expandBoard, patchBoard } from '@aprovan/docs/board-model';

let picks = expandBoard([
  { id: 'a', type: 'embed', of: 'a.md', choice: { group: 'first', title: 'Which first?', recommended: true } },
  { id: 'b', type: 'embed', of: 'b.md', choice: { group: 'first', label: 'Plan B' } },
]);
picks = patchBoard({ set: [{ id: 'a', choice: { chosen: true } }] }, { prior: picks });
picks = chooseOnBoard(picks, { first: 'b' });
const [question] = boardAnswers(picks); // { name: 'first', value: 'b', ... }
```

### Show documents

`@aprovan/docs/view` draws documents and decks with React 19, an optional peer dependency. Import `@aprovan/docs/styles.css` once and theme it with the `--docs-*` custom properties.

```tsx
import { DocsProvider, Document, Deck } from '@aprovan/docs/view';
import { widgets } from '@aprovan/docs/widgets';
import '@aprovan/docs/styles.css';

const { view, pause } = widgets({ mount }); // mount puts a widget in an isolated frame
const views = {
  files: [view],
  pause,
  blocks: { Hello: { render: ({ props }) => <b>Hello {props.who}</b> } },
};

<DocsProvider host={host} views={views}>
  <Document path="guide/intro.md" doc={source} overlays={{ pricing: { color: '#2068a7', after: <Note /> } }} />
</DocsProvider>;
```

Controls bound to saved variables write through `host.files.write`, or through a `writer` when the app holds the source. `scope.writer` and `saves.change` apply any rewrite the same way, and `update` on a block or embedded file saves widget inputs. `widgets({ mount, editable })` wires that to `block.update`, and apps with their own frames can use `blockCalls`. `marks` cover passages by their offsets, such as the `span` of a hunk from `diff`.

A `Host` supplies files and navigation. `Views` adds what the app draws itself: `blocks` by name and `files` for kinds of files. The same views serve documents, decks, and whiteboards. `Overlays` attach a color, a mark, and trailing content to sections. `Saves` in the core keeps autosave and conflicts for open files. `parse(source, { lenient: true })` also reads unquoted lists and `::When` … `::`.

### Staged decks

A deck with a `deck` mapping in its frontmatter ([spec/slides.md](spec/slides.md)) is drawn by the same `<Deck>` on a fixed stage, with a presenter view and printing. `<DeckEditor>` from `@aprovan/docs/edit` takes the props of `<Editor>` and edits it slide by slide.

```ts
import { newDeck, patchFile, readDeck } from '@aprovan/docs';

const source = patchFile('talk.slides.md', newDeck('Talk'), { set: [{ id: 'first', layout: 'split' }] });
readDeck(source)?.slides.length;
```

### Edit documents

`@aprovan/docs/edit` is a block editor that loads on demand. Source nobody touched is saved exactly as written.

```tsx
import { Editor } from '@aprovan/docs/edit';

<Editor path="guide/intro.md" version={{ text, rev }} overlays={overlays} actions={(s) => <Comment on={s} />} />;
```

It takes the same `overlays` and `marks` as `<Document>`. Host blocks with `insert` appear in the slash menu. `create` and `upload` let people add new files.

### Draw on whiteboards

`@aprovan/docs/board` shows and edits whiteboards with Excalidraw 0.18.1, an optional peer dependency that loads only when a board is shown. Add `boardAssets()` from `@aprovan/docs/vite` to the Vite config to serve its fonts with the app.

```tsx
import { Board, boards } from '@aprovan/docs/board';

<DocsProvider host={host} views={{ files: [boards, view], pause }}>
  <Board path="plan.excalidraw" version={{ text, rev }} actions={(selected) => <Ask on={selected} />} />
</DocsProvider>;
```

Cards use the same `Views` as documents. Elements with a `choice` get a control, and `overlays` attach to any element by id.

## API

| Area | Functions |
| --- | --- |
| Parsing | `parse`, `walk`, `blocksOf`, `isBlock`, `sourceOf`, `textOf`, `toBlock` |
| Files | `kindOf`, `extensionOf`, `stemOf`, `isMarkdown`, `isMedia`, `mediaType`, `revOf` |
| References | `resolveRef`, `formatRef`, `encodePath`, `normalizePath`, `relativePath`, `refsOf`, `relink`, `followMoves`, `fileTree` |
| Outline | `describe`, `sections`, `anchor`, `slides`, `slug` |
| Decks | `readDeck`, `isStaged`, `newDeck`, `layoutOf`, `themeOf`, `designTokens`, `addSlide`, `setSlide`, `setLayout`, `moveSlide`, `duplicateSlide`, `removeSlide`, `setSlot`, `setDeck` |
| Variables | `defaults`, `lookup`, `fill`, `format`, `resolveValue`, `bindingOf`, `misfit` |
| Answers | `answers`, `setValue`, `setValues`, `showValue`, `valuesOf`, `matches` |
| Widget inputs | `readEditable`, `updateProps`, `routeUpdate`, `routeIn` |
| Types | `typeOf`, `encodingOf`, `readFile`, `adapterFor`, `registerTypes`, `declared`, `patchFile`, `setFileMeta`, `createFile`, `fileRefs`, `relinkFile`, `followFileMoves` |
| Packages | `readPack`, `writePack`, `setPack`, `manifestFor`, `packOpen`, `packOrder`, `importsOf` |
| Data | `sourcesOf`, `setSource`, `boundRef`, `refBinding`, `isFileRecord` |
| Blocks | `CORE_BLOCKS`, `propsOf`, `isShown`, `eachItems`, `tableOf`, `figuresOf` |
| Editing | `applyEdits`, `setMeta`, `replaceSection`, `writeBlock`, `updateBlock` |
| Merging | `merge`, `settle` |
| Review | `diff`, `undoHunks`, `revert`, `fold`, `sessions`, `anchorFor`, `locate`, `summarize`, `briefText` |
| Output and checks | `toPlain`, `validate` |
| Hosting | `Host`, `callService`, `Saves`, `Saver`, `Writer`, `Rewrite` |
| `/view` | `DocsProvider`, `Document`, `Deck`, `Embed`, `Excerpt`, `FileContent`, `DocScope`, `FileScope`, `Placed`, `ContextScope`, `TypedView`, `Nodes`, `BlockContent`, `useDocs`, `useScope`, `useSaver` |
| `/widgets` | `widgets`, `useSeat`, `WidgetFallback`, `blockCalls`, `Scheduler`, `Slots`, `Pause` |
| `/widget-def` | `readWidgetDef`, `widgetOf`, `prepareInputs`, `checkOutputs`, `editableOf`, `fallbackOf`, `widgetEvaluator`, `WIDGET_RUNTIME`, `chartOf` |
| `/data` | `load`, `loadAsync`, `queryAsync`, `readAsync`, `loadFrom`, `loadSources`, `query`, `affects`, `snapshot`, `readData`, `select`, `passes`, `natural`, `countWords` |
| `/edit` | `Editor`, `DeckEditor`, `preloadEditor` |
| `/pack` | `exportPack`, `importPack`, `leavingRefs`, `zip`, `unzip`, `PACK_LIMITS` |
| `/board` | `Board`, `BoardPreview`, `boards`, `setBoardAssets` |
| `/sheet-model` | `sheetAdapter`, `readSheet`, `sheetOf`, `writeSheet`, `newSheet`, `patchSheet`, `reshape`, `evaluationOf` |
| `/sheet-calc` | `initCalc`, `compileCalc`, `calculate`, `calcClient`, `serveCalc`, `evaluatorFor`, `readCsv`, `writeCsv`, `readXlsx`, `writeXlsx` |
| `/sheet` | `SheetEditor`, `SheetEmbed`, `setSheetEngine`, `sheetViews` |
| `/vite` | `boardAssets` |
| `/extensions` | `readExtension`, `readManifest`, `viewFor`, `prepareView`, `writeMeta`, `createPath`, `fromTemplate`, `viewCalls`, `EXTENSION_RUNTIME` |
| `/board-model` | `parseBoard`, `writeBoard`, `expandBoard`, `shortenBoard`, `patchBoard`, `mergeBoards`, `blockIn`, `embedIn`, `embedFields`, `boardRefs`, `relinkBoard`, `followBoardMoves`, `describeBoard`, `framesOf`, `cardSize`, `boxOf`, `freeSpot`, `choiceIn`, `boardAnswers`, `chooseOnBoard`, `showValue` |

## Develop

```bash
pnpm --filter @aprovan/docs check
UPDATE_FIXTURES=1 pnpm --filter @aprovan/docs test   # refresh fixture expectations
pnpm --filter @aprovan/docs release                  # dry run; add --yes to publish
```

The build bundles the Markdown and YAML parsers into `dist/`, so that folder works on its own. The views import only their peer dependencies. Their licenses are in `dist/THIRD-PARTY-NOTICES.md`.
