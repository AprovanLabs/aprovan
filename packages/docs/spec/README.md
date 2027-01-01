# Aprovan Docs specification 0.4

Aprovan Docs is a format for documents and whiteboards that mix Markdown with named blocks, shared variables, and embedded files such as live widgets. Documents stay ordinary files. Code written inside Markdown is never run.

This is a draft. While the specification is at 0.x it may change. Documents written for it carry `doc: 1`, the major version of the format.

"Must", "should", and "may" are used as in RFC 2119.

- [Schemas](schema/) describe blocks, frontmatter, block definitions, editable widget inputs, queries, and whiteboards.
- [core-blocks.json](core-blocks.json) lists the core blocks and their props.
- [Fixtures](fixtures/) pair input with expected output.
- [Types and packages](types.md) describe typed files and `docpack.yaml`.
- [Staged decks](slides.md) add a fixed stage, layouts, and themes to decks.
- [Sheets](sheets.md) describes workbooks with formulas.
- [Widgets](widgets.md) describes widget definitions, computed outputs, fallbacks, and `Chart`.
- [Package transfer](packages.md) covers importing and exporting packages as zip files.

## 1. Files

A **tree** is a folder of files. The host decides where its root is. Paths inside a tree use `/` and have no leading slash.

A file's extension, compared without regard to case, sets its kind:

| Extension | Kind |
| --- | --- |
| `.md` | document |
| `.slides.md` | deck |
| `.excalidraw` | whiteboard |
| `.tsx` | widget |
| `.html` | sandboxed HTML page |
| `.json`, `.yaml`, `.yml` | data |
| `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif` | image |
| `.mp4`, `.webm` | video |

Other files have no kind. Hosts may still store and link to them.

### Pages and folders

This convention is advisory. `plan.md` owns the folder `plan/` and everything in it. Decks, widgets, HTML pages, and whiteboards own folders the same way, and when several share a name the earlier kind in that order wins. Without such a file, `plan/README.md` speaks for `plan/`. `README.md` at the root speaks for the tree.

## 2. References

The same rules apply to Markdown links and images, to reference props such as `Embed`'s `of`, to `links` and `import` in frontmatter, and to embeds on whiteboards.

- A relative path starts at the folder of the file that holds it.
- A path with a leading `/` starts at the tree's root.
- `.` and `..` are resolved. A path that climbs above the root is invalid.
- Paths are percent-decoded. In props, frontmatter, and whiteboards only `%`, `#`, `?`, and characters that would otherwise change the meaning need encoding.
- `?query` is ignored when finding a file and kept when a reference is rewritten.
- `#fragment` names a place inside the target. Alone, it names a place in the same file. In a document it is a section id (section 7) or else a block id. In a whiteboard it is an element or frame id, or a frame's name.
- A reference with a scheme, such as `https:`, is external. `javascript:`, `vbscript:`, `data:`, `file:`, and `blob:` are invalid, as are references starting with `//` or `\`.
- An empty reference is invalid.

To find a file, an implementation tries in order: the file at that exact path, then any ids the host accepts, then the page that speaks for the folder at that path.

When files move, a tool that rewrites references should keep each one's form: relative stays relative and rooted stays rooted.

## 3. Documents

A document is UTF-8 CommonMark with GitHub tables, task lists, strikethrough, autolinks, and footnotes, optional YAML frontmatter, and directives.

### Frontmatter

Frontmatter is a YAML 1.2 mapping between `---` lines at the very start of the file. It is read as JSON data: dates stay text.

| Key | Meaning |
| --- | --- |
| `doc` | Major version of the format, a whole number. 1 when absent. |
| `id` | A stable identifier chosen by the host or author. |
| `title` | Defaults to the first level 1 heading. |
| `summary` | Defaults to the first paragraph, cut to 200 characters. |
| `tags` | A list of text. |
| `links` | A list of references to related files. |
| `state` | Variables (section 5). |
| `data` | Read-only variables filled from other files (section 5). |
| `import` | Maps block names to their sources. |

A single string is accepted for `tags` and `links`. Every other key belongs to hosts and tools and must be preserved. Frontmatter that can't be read is reported and treated as empty.

An `import` value starting with `./`, `../`, or `/` is a reference to a file. Other values, such as `@acme/gauges#Gauge`, name a package and are left to the host. Core block names can't be imported.

## 4. Blocks

A **block** is a named piece of content with props. Every implementation shares this model:

```ts
interface Block {
  name: string;
  id?: string;
  label?: string;
  props: Record<string, Json>;
  body?: string; // Markdown inside a container
}
```

### Syntax

Blocks use generic directive syntax.

````markdown
::Name[label]{#id key="value"}

:::Name[label]{key="value"}
```yaml props
rows: [1, 2, 3]
```
Body in Markdown.
:::
````

- **Leaf.** `::Name` alone on a line.
- **Container.** `:::Name` opens it and a line of at least as many colons closes it. To nest containers, give the outer one more colons. A line of colons inside a code fence also ends the container unless the container's fence is longer.
- **Inline.** Only `:var{name="x"}`. Every other single-colon directive, as in `10:30` or `note:this`, is ordinary text.
- Names are letters, digits, `_`, and `-`, and should start with a letter. They are case-sensitive.
- The label is optional and is read as plain text.

### Attributes

- `{key="value"}`, `{key='value'}`, and `{key=value}` give text. `{key}` gives empty text.
- Values decode HTML character references such as `&quot;`. Backslashes are literal.
- `{#id}` or `{id="id"}` sets the block's `id` and is not a prop. Ids should be unique in a document.
- `{.name}` sets the `class` prop.
- A repeated attribute keeps its last value.

### Props fence

When the first thing in a container is a code fence with the info string `yaml props` or `json props`, its content is a mapping of props. These keep their types and override attributes of the same name. The fence is not part of the body.

`body` is the remaining Markdown, without surrounding blank lines and without the prefixes of an enclosing quote or list.

### Definitions

A block definition says what a block accepts. Core blocks, host blocks, and later extension blocks share it.

- `body`: `content` when the block shows its body, `fallback` (the default) when the body stands in for the block, `none` when it takes no body.
- `forms`: which of `inline`, `leaf`, and `container` are allowed. Defaults to `leaf` and `container`.
- `props`: a subset of JSON Schema with `type`, `enum`, `properties`, `required`, `additionalProperties`, `items`, `anyOf`, `description`, `format`, `minimum`, `maximum`, `title`, `default`, and `key` ([types](types.md)).

`format: "ref"` marks a reference to a file and `format: "variable"` marks the name of a variable. Neither is substituted.

Text from attributes is converted to the type the schema asks for, unless the schema also allows text: numbers from decimal text, booleans from `true`, `false`, or empty (true), lists from a JSON array or comma-separated text, and objects from JSON. Numbers and booleans become text where only text is allowed.

### Fallback

The body of an `Embed`, or of any block whose body is `fallback`, is shown when the block can't be. Ordinary Markdown readers show it as written.

### Unknown and broken blocks

- An unknown block is kept exactly and affects only itself.
- A props fence that can't be read, or isn't a mapping, breaks only that block.
- A container with no closing line is broken, and only its opening line belongs to it. What follows is read as if it were outside.
- A line that looks like a block but doesn't parse stays text and is reported.
- Raw HTML is kept as written and shown as text.

## 5. Variables

`state` declares up to 64 variables. Names match `[A-Za-z_]\w{0,63}`. `item`, `__proto__`, `constructor`, and `prototype` are reserved.

| `type` | Fields | Default when omitted |
| --- | --- | --- |
| `string` | `default` | `""` |
| `number` | `default`, `min`, `max`, `step` | `min`, or 0 |
| `boolean` | `default` | `false` |
| `enum` | `values`, `default`, `labels` | the first value |
| `list` | `values`, `default`, `labels` | `[]` |

Without `type`, a declaration with `values` is an `enum` and otherwise takes the type of its `default`. An unusable declaration is skipped. An unusable `default` is replaced by the type's default. Hosts may supply more variables.

A `list` holds any number of its `values`, each once, in the order `values` gives them.

A path is a name followed by `.key` or `[0]` steps. There are no expressions.

- In props, at any depth, a string that is exactly `$path` is replaced by that value when the variable is known. Otherwise it stays text, so `$0.50` is safe. `$$` at the start escapes a literal `$`.
- In props and in text, `{{path}}` inserts the formatted value when the variable is known and otherwise stays as written. Code is never substituted. `{{path}}` remains part of the text in the parsed tree.
- `:var{name="path" format="..."}` shows a value. `bind` and `name` accept the path with or without `$`.

| `format` | Shows |
| --- | --- |
| `text` | The value as is. Lists and objects as JSON. |
| `number` | Whole numbers with thousands separators, others with two decimals. |
| `integer` | Rounded, with thousands separators. |
| `percent` | Times 100, one decimal, `%`. |
| `usd` | `$` and two decimals, or four between 0 and 1. |
| `ratio` | One decimal below 10, otherwise rounded, and `×`. |

A missing value shows `—`.

### Saved variables

A variable with `saved: true` keeps its value in the file, so readers can answer a question in place.

```yaml
state:
  lookup:
    type: enum
    saved: true
    label: Where should lookup run?
    values: [server, hybrid]
    labels: { server: Server only, hybrid: Hybrid shard }
    default: hybrid
    value: server
```

- `value` is the answer. Without it the question is unanswered.
- `default` is the author's recommendation. Readers may mark it as recommended and must not select it.
- `label` names the question. Without it, the label of the first control other than `Option` is used, then the variable's name.
- `$path`, `{{path}}`, `:var`, and `When` see `value`, or nothing while the question is unanswered.
- Saved text holds at most 4000 characters. An empty list is an answer.
- A `value` that doesn't fit the variable, such as a choice since removed, reads as unanswered and is reported. The declaration stays usable.
- Saving or clearing an answer should change only that `value` entry.
- `value` and `label` have no meaning without `saved: true`.

### Data

`data` declares read-only variables whose values come from other files.

```yaml
data:
  contracts: ../shared/contracts.yaml
  billing: ../shared/contracts.yaml#/services/billing
  active: { from: $contracts.services, where: { bind: status, is: active } }
  chapters:
    files: chapters/**/*.md
    exclude: chapters/notes/**
    match: '(?<n>\d+)\. (?<title>[^/]+)\.md$'
    sort: [match.n]
```

- Names follow the rules for variables. A name already in `state` is an error. A document has at most 32 entries.
- An entry is a reference to a data file or document, or a query with `files`, `match`, or `from`. Any other entry, including `host:<name>`, is left to hosts and tools.
- A data file gives its content. Several YAML documents in one file give a list. A fragment is a JSON Pointer (RFC 6901), such as `#/paths/~1users`. References inside the data are not followed.
- A document gives one file record with its `content`. A fragment limits `content` to that section.
- An entry that can't be read is reported and is empty: `null` for a reference, `[]` for a query.

| Query field | Meaning |
| --- | --- |
| `files` | A pattern or list of patterns relative to the document. `*` matches within a name, `**` across folders, `{a,b}` either. A path ending in `/` means everything under that folder. Results follow the order of the list. |
| `exclude` | Patterns to leave out. |
| `match` | An RE2 regular expression searched for in the path relative to the document's folder. Named groups become `match.<name>`. Alone, it searches that folder and below. |
| `from` | A data reference, or `$path` into an earlier entry, in place of files. A mapping becomes one record per key with `key` added, and `value` when the item isn't a mapping. Combines only with `where`, `sort`, and `limit`. |
| `where` | A condition or list of conditions, all of which must hold. |
| `sort` | Fields to sort by. `-field` sorts downward. Missing values come last. |
| `order` | Files to put first, in this order. The others follow. |
| `limit` | The most results. |
| `content` | `true` adds the body of documents and the content of data files. |

Queries skip the document that holds them, hidden files and folders, and files with no kind. Patterns are case-sensitive. By default results are in natural path order, ignoring case and comparing digit runs as numbers.

A condition is `{ bind, is?, not?, above?, below? }`. `is` follows `When`, and a list matches any of its values. `not` holds when `is` with the same value would not. `above` and `below` compare numbers, or text in natural order. With only `bind`, the value must be truthy. These values and `limit` may be `$path`. A condition whose variable is empty is skipped. `files`, `exclude`, `match`, and `order` are literal.

A file record has `path` from the root, `ref` and `folder` relative to the asking document, `name` without extension, `kind`, `id` when present, `title` (falling back to `name`), `summary`, `tags`, `meta` (the frontmatter, or `{}`), `words` for documents, and `match` and `content` when asked for.

A reference prop written `$item.ref`, or a link or image whose whole target is `{{item.ref}}`, leads to that file only when the path ends in `.ref` and names the `ref` of a record that this document's `data` produced. Otherwise it leads nowhere.

Implementations should bound the work: this one returns at most 1000 results, searches at most 10000 files, accepts patterns of 500 characters, and loads 4 MB of content per document. Hosts decide which files a query can see.

## 6. Core blocks

| Block | Props | Meaning |
| --- | --- | --- |
| `Embed` | `of`, and any others | Shows a file from the tree. Other props are inputs to a widget. Body is fallback. |
| `Callout` | `title`, `badge`, `tone` (`info`, `good`, `warn`, `bad`) | Sets its content apart. As a leaf, the label is the content. |
| `Metrics` | `items: [{label, value, note}]`, `label`, `value`, `note` | Labeled figures. `label`, `value`, and `note` name the fields of each item to use. |
| `Bars` | `items: [{label, value, note}]`, `label`, `value`, `note`, `unit` | Bars scaled to the largest value. |
| `Table` | `columns`, `rows`, `data` | `data` records, or `rows` of cells. Columns default to the first record's keys, or `title`, `summary`, and `tags` for file records, whose titles link to their files. |
| `When` | `value` or `bind`, `is` | Shows content when the value is truthy and not `"false"`, or equals `is` as text. An unset value equals `false`. A list is truthy when it has items and matches `is` when it contains it. |
| `Each` | `items` | Repeats content for up to 500 items, each available as `item`. Can't be nested. |
| `Choice` | `bind`, `label`, `options` | Picks from an enum's values or from `options`. Picks several for a `list`. |
| `Option` | `bind`, `value`, `label` | Picks this one value, or adds and removes it in a `list`. A leaf, placed after the Markdown that describes the option. |
| `Toggle` | `bind`, `label` | Switches a boolean. |
| `Slider` | `bind`, `label`, `min`, `max`, `step` | Picks a number. Defaults come from the variable, then 0, 100, 1. |
| `Input` | `bind`, `label`, `placeholder`, `multiline` | Takes text, or a number for a number variable. `multiline` allows several lines. |
| `var` | `name`, `format` | Shows a value. |
| `notes` | | Speaker notes, hidden from readers. |

A control may bind an undeclared variable, which then lasts while the document is open. Controls bound to a saved variable write to the file, and are read-only where the host can't write. Tables and figures show at most 500 rows. An embedded document that would contain itself, directly or not, is shown as a link.

## 7. Sections and decks

Each top-level heading opens a section that runs to the next heading of the same or higher level. Its id is the heading's text in lower case with each run of characters other than letters and digits replaced by `-`, trimmed, or `section` when empty. Repeats get `-2`, `-3`, and so on.

A deck splits at each top-level level 2 heading. Content before the first is the cover slide. Top-level `notes` blocks belong to their slide.

## 8. Plain Markdown

Plain output is for readers that know no directives. It uses default values unless others are given, drops frontmatter, and adds the frontmatter `title` as a heading when the document doesn't open with one. Untouched Markdown is kept.

| Block | Output |
| --- | --- |
| `Embed` | Body, or a link to the target (an image for media). |
| `Callout` | A quote led by the bold title and the badge. |
| `Metrics`, `Bars` | Body, or a list. |
| `Table` | Body, or a table. |
| `When` | Body when shown. |
| `Each` | Body per item. |
| `Option` | For a saved variable, a task list item, checked when chosen. Otherwise nothing. |
| Other controls | For a saved variable, the bold label and the answer, or `Unanswered`. Several lines of text go in a quote. Otherwise nothing. |
| `notes` | Nothing. |
| `var` | The value. |
| Others | Body, or the label. |

## 9. Merging

`merge(base, mine, theirs)` combines two edited versions of one base. It is pure and deterministic.

- If either side equals the base, or both sides agree, the result is the changed side.
- Frontmatter merges per top-level key, and `state` and `data` per entry. A conflict on one entry has the key `state.<name>` or `data.<name>`.
- The body merges per top-level Markdown node or block. Changes to different nodes merge even when adjacent. An insertion at the edge of the other side's change also merges.
- When both sides replace the same number of nodes in one place, each pair merges per line.
- Anything else is a conflict. The merged text holds `mine` there and reports all three versions.
- A document of a newer major version conflicts as a whole.

### Merging data

JSON and YAML files whose root is a mapping merge per key, descending into nested mappings. Lists and other values merge whole. Different changes to one key conflict. Other data merges per line.

## 10. Widgets and safety

A widget is a `.tsx` module whose default export is a React component. It receives the embed's other props.

Implementations that run widgets or HTML pages must isolate each in an opaque origin with no network access and route every effect through `call(namespace, operation, args)`. The host alone decides which services a widget gets. The standard services are `store` (`get` and `set` of small JSON values) and `links` (asking to open an address). A service that is missing or offline fails with the code `unavailable`, and readers may then show the block's fallback.

Nothing in this format requires a network. Readers should not load remote images on their own.

### Editable inputs

A widget may declare which of its inputs a person can change, as literal data in an exported `editable` constant that a host reads without running the widget:

```ts
export const editable = { layout: { enum: ['list', 'grid'] }, size: { type: 'number' } };
```

Each of up to 32 inputs takes the schema subset of section 4, without `format`. `of`, `id`, and `class` can't be declared. A declaration with any other rule is ignored as a whole, apart from the notes `title`, `default`, `examples`, and `$comment`.

The `block` service's `update` operation takes `{ props }` and saves them in the file that holds the embed:

- In a document, a prop written as `$name` for a saved variable sets that variable.
- Any other prop is rewritten on the `Embed` block or on the whiteboard element.
- An undeclared prop, `of`, or a value that doesn't fit its schema refuses the whole update.
- The props of one embed are limited to 8000 characters of JSON.

Hosts should accept an update only after the person interacts with the widget.

### Extensions

An extension is one `.extension.json` file of at most 1 MB holding `{ manifest, code, css? }`. `code` is a CommonJS module whose default export is a React component. It may import `react`, `react-dom`, and `docs`, and runs in an isolated frame like a widget. Hosts read the manifest without running code and should run an extension only after a person turns on that exact bundle.

| Manifest field | Meaning |
| --- | --- |
| `api`, `name`, `title`, `version`, `description` | `api` is 1. `name` is lowercase letters, digits, and dashes. |
| `views` | `{ id, label, requires, reads? }`. The first view whose `requires` keys are all in a document's frontmatter shows that document. `reads` are queries inside the document's folder, used where its `data` has no entry of that name. |
| `writes` | Frontmatter keys a view may change in the shown document. `doc`, `id`, `state`, `import`, and `links` are never writable. Queries written to `data` stay inside the folder. |
| `images` | Frontmatter paths that name images, such as `book.cover`. |
| `creates` | Whether a view may add Markdown documents inside folders it searched. |
| `exports` | `{ id, label, type }` for files a view may produce. |
| `templates` | `{ id, label, description?, open, files }` for starting a new folder. `{{title}}` is filled in. |

The component receives `{ view, path, content, meta, values, problems, writable }`. It reaches only the files its queries returned and the images those files show or name. Calls go to the service `docs`: `read {refs}`, `media {ref}`, `open {ref, edit}`, `write {meta}`, `create {ref, text}`, `get {key}`, `set {key, value}`, `scroll {top}`, and `export {id, name, begin}` followed by `{id, data, last}` pieces in base64. Opening, writing, creating, and exporting require that the person just used the frame. The host delivers exported files itself.

## 11. Whiteboards

A whiteboard is an Excalidraw version 2 file: JSON with `"type": "excalidraw"`, `"version": 2`, and an `elements` list.

### Placed blocks

A block on a whiteboard is an `embeddable` element that carries the block in `customData.block`:

```json
{
  "id": "reader", "type": "embeddable",
  "x": 0, "y": 0, "width": 480, "height": 640,
  "link": "../demos/reader.tsx",
  "customData": { "block": { "name": "Embed", "props": { "of": "../demos/reader.tsx" } } }
}
```

- `customData.block` is authoritative. `link` repeats `of` because Excalidraw requires one.
- `of` must name a file in the tree, in at most 1000 characters. `page.md#section` shows one section. Other props are limited to 8000 characters of JSON, and a whiteboard holds at most 200 blocks.
- An `embeddable` without `customData.block` is an ordinary web embed and must not be loaded. `iframe` elements are refused.
- Blocks of other names are preserved.
- Images placed this way stay references to files. Pasted images stay inline in `files` as `data:image/` URLs.

### Choices

Any element may be one option of a question by carrying `customData.choice`:

```json
{ "group": "first-spike", "title": "Which spike first?", "label": "Recall", "chosen": true, "recommended": false, "many": false }
```

- Elements with the same `group` form one question. The value of an option is its element's id.
- `title` names the question and `label` names this option. `title` and `many` need appear on only one element of the group.
- `chosen` marks the answer and `recommended` the author's suggestion. Choosing in a group without `many` clears the others.
- Without `title` the question is named by its `group`. Without `label` an option is named by the element's text, frame name, or file name, then its id.
- A group reads like a saved `enum`, or a saved `list` with `many`. With nothing chosen it is unanswered. If several elements of a single-choice group are marked chosen, the first in the file counts.

### Short form

Tools and agents may write a shorter form, which is expanded to native elements before it is stored. A bare list of elements is accepted.

| Element | Fields |
| --- | --- |
| `rectangle`, `ellipse`, `diamond` | `x`, `y`, `width`, `height`, `label` |
| `text` | `x`, `y`, `text`, `fontSize` |
| `arrow`, `line` | `start` and `end` ids, or `x`, `y`, and `points`; `label` on arrows |
| `frame` | `name`, `x`, `y`, `width`, `height` |
| `embed` | `of`, `props`, `x`, `y`, `width`, `height` |

Every element may have an `id`, `frame`, the id of the frame that holds it, and `choice`. `choice: null` removes a choice. Newly choosing one element of a single-choice group clears the others. Other fields pass through. An element whose `id` already exists keeps the details the short form leaves out. An embed without a size gets one that suits its target, and one without a position goes in free space.

A patch `{ "set": [...], "remove": ["id"] }` changes single elements. Each entry in `set` adds an element or updates the one with that `id`, naming only the fields that change. Fields given in `choice` update the choice the element already has. `remove` also removes arrows attached to what it removes.

### Merging whiteboards

Whiteboards merge per element id.

- Changes to different elements merge.
- On one element, geometry, content (text, name, link, block, and typography), and each style field merge separately.
- When both sides change the same geometry or style, `mine` wins.
- When both sides change the text, name, link, block, or image of one element differently, that is a conflict.
- A deletion wins over a concurrent move or restyle and conflicts with a concurrent change to content.
- Bound arrows and labels follow the shape they belong to.

## 12. Reviewing changes

`diff(before, after)` lists the changes between two versions of a file. It is pure and deterministic. A missing version means the file was created or deleted, which is one change to the whole file.

Each change has a `kind` (`add`, `del`, `edit`, `move`), a `scope`, a short `label` for people, and its `before` and `after` text. `at` names the section, block, element, or key, and `section` gives the title around it. `span` and `was` locate it in the later and earlier source. A deletion has an empty `span`. A `summary` describes all changes in one phrase. The exact wording is up to the implementation.

| File | Compared per |
| --- | --- |
| Document | Frontmatter key, with `state` per variable and `id` ignored. Then per top-level node or block. Similar replaced nodes are one edit, with word by word changes to their prose. A list that keeps some items is compared per item. A whole section added or removed is one change. Content found elsewhere unchanged, or a block with the same id, is a move. |
| Whiteboard | Element, with its label. Bookkeeping such as `version`, `seed`, `updated`, and `index` is ignored. Several elements that only moved form one change. Arrows that only followed their ends belong to that change. Text is the short form. |
| Data | Key of a mapping, descending into nested mappings. Lists are whole. |
| Image, video | Whole file. |
| Other text | Run of lines. |

A changed answer to a question both versions ask comes first, with scope `answer` and kind `edit`. Its `at` is the variable or choice group, its text is the answer as people read it, and in a document `span` and `was` mark the control that asks it. Other changes to the same declaration are a separate change.

Changes only to spacing or formatting of structure are not listed. Implementations may compare very large files more coarsely.

`undoHunks(before, after, ids)` returns `after` with the chosen changes taken back. Taking back every change returns exactly `before`.

`revert(current, steps)` takes a list of steps, oldest first, out of `current` by merging each step's inverse, newest first. Later edits elsewhere survive. In a conflict `mine` is the current content and `theirs` the earlier. A step already undone is skipped, and a file deleted since stays deleted. Undoing a creation removes the file, and undoing a deletion restores it; either is a whole-file conflict when the file changed since. On whiteboards, a later move of an element the revert would move is a conflict.

`fold(steps)` gives the net effect of steps. Where others edited between them, each step's own changes are applied in turn to the first `before`.

### Anchors and comments

An anchor remembers a place in a file: `{ at?, quote?, prefix?, suffix? }`. `at` is a section, block, element, or key. A passage anchor also holds the quoted source and up to 32 characters on each side. An anchor to a whole place holds `at` and the place's title as `quote`, without surroundings.

To find an anchor again, look for the quote, preferring the occurrence inside `at` whose surroundings match best, then ignoring spacing and markup, then a similar passage between the same surroundings. A whole place is found by `at`. When the place is gone the result is `null`.

A comment thread is `{ id, file?, anchor?, comments: [{ id, by, text, at }], resolved? }`, where `by` is `{ kind: 'person' | 'agent' | 'remote' | 'system', id, name? }` and `at` is a time in milliseconds. Hosts store threads outside the file.

### Briefs

A brief gathers feedback on files for an agent: `{ intent?, note?, files: [{ path, title?, before, after }], threads?, limit? }`. `summarize` counts answers given or changed, questions still open, other edits, and comments in unresolved threads. A question asked only inside hidden `When` blocks is not open. `briefText` writes the same as Markdown of at most `limit` characters (12000 by default), keeping the note, answers, and comments ahead of edits. `intent` may be `revise`, `implement`, or free text.

## 13. Conformance and change

| Level | Requires |
| --- | --- |
| Core | Parses documents, resolves references, and preserves unknown content. |
| Reader | Also shows core blocks and fallbacks. |
| Full | Also runs widgets as section 10 requires. |

Merging, plain output, whiteboards, review, and loading data are optional. Implementations that offer them follow sections 8, 9, 11, 12, and 5.

Additions within a major version are backward compatible. A document whose `doc` is greater than the implementation supports opens read-only.

### Fixtures

Each file in `fixtures/` is a list of cases with a `name`, inputs, and `expect`. Text given as a list of lines means those lines each ending in `\n`.

| File | Checks |
| --- | --- |
| `kinds.json` | File kind, or `null`. |
| `refs.json` | Where `ref` written in `from` leads. |
| `tree.json` | Locating files, folder owners, and parents. `ids` are host ids. |
| `parse.json` | Frontmatter, state, tree, and problem codes. Markdown nodes use mdast names. |
| `outline.json` | Title, summary, tags, sections, or slides. |
| `links.json` | References in a document and the result of following `moves`. |
| `validate.json` | Problem codes. |
| `plain.json` | Plain Markdown. |
| `answers.json` | Saved answers and current values, after applying `set` when given, and whether each condition in `when` holds. `error` is the code of a refused `set`. `board` gives a whiteboard in place of `source`. |
| `editable.json` | Reading an `editable` declaration, and the props and values after updating `target`. |
| `data.json` | Values, granted references, entries with problems, and plain output for a document at `path` among `files`. |
| `merge.json` | Merged text and conflicts. |
| `boards.json` | Whiteboard references, short form, authoring, and merging. |
| `review.json` | Changes between versions, undoing some by index, merging data, reverting, and folding. An object stands for its JSON. Labels and summaries are this implementation's wording. |
| `feedback.json` | Changed answers, anchors made in `source` and found `in` another version, and briefs. Wording is this implementation's. |
