# @aprovan/docs-books

An optional extension for [Aprovan Docs](../docs) that shows a folder of Markdown chapters as a book. Readers get a cover, a chapter list, and a reading view. Authors reorder chapters and export EPUB 3 or one Markdown file.

`pnpm build` writes `dist/books.extension.json`, the single file a host installs.

## Format

```yaml
---
title: The Salt Road
summary: A courier crosses a flooded coast.
data:
  chapters:
    files: chapters/**/*.md
    order: [chapters/The Harbor.md, chapters/Low Tide.md]
book:
  author: R. Example
  cover: assets/cover.jpg
  language: en
---
```

- `book` also takes `subtitle`, `identifier`, `publisher`, `date`, `rights`, `series`, `style: verse`, and `chapters: $name` to use another `data` entry.
- With only `book: {}`, chapters come from a `chapters`, `sections`, `scenes`, or `manuscript` folder, or else from the whole folder.
- Chapters need no frontmatter. `title` and `part` are optional. Subfolders become parts, and a leading number such as `3. ` is dropped from titles.
- `shelf: {}` on a page shows the covers of the books below it.
- Longform projects from Obsidian open unchanged. The first change copies their order into this format and leaves `longform` in place.
- `:::notes` blocks and `%%comments%%` stay out of exports.

The model and writers are also importable from `@aprovan/docs-books`.
