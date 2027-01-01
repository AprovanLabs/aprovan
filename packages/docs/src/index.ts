export { DocError, type DocErrorCode, type Json, type Props } from './json.js';
export type { Span } from './markdown.js';

export {
  VERSION,
  parse,
  walk,
  blocksOf,
  isBlock,
  sourceOf,
  textOf,
  toBlock,
  type Block,
  type BlockNode,
  type Doc,
  type Form,
  type MarkdownNode,
  type MarkdownType,
  type Node,
  type ParseOptions,
  type Problem,
  type ProblemCode,
} from './parse.js';

export {
  extensionOf,
  isMarkdown,
  isMedia,
  kindOf,
  mediaType,
  normalizePath,
  relativePath,
  stemOf,
  type FileKind,
} from './files.js';
export {
  encodePath,
  formatRef,
  resolveRef,
  type RefStyle,
  type Target,
} from './refs.js';
export { fileTree, type Located, type Tree, type TreeOptions } from './tree.js';
export {
  followMoves,
  refsOf,
  relink,
  type MoveOptions,
  type Ref,
  type RefOptions,
} from './links.js';

export type { Moves } from './moves.js';

export {
  anchor,
  describe,
  sections,
  slides,
  slug,
  type Description,
  type Section,
  type Slide,
} from './outline.js';

export {
  addArea,
  addSlide,
  areaBody,
  designTheme,
  designTokens,
  duplicateSlide,
  footerOf,
  freshId,
  isStaged,
  LAYOUTS,
  layoutOf,
  moveSlide,
  newDeck,
  readDeck,
  removeSlide,
  setAreaBody,
  setDeck,
  setLayout,
  setSlide,
  setSlot,
  slideAt,
  slideBody,
  slideNotes,
  STAGES,
  themeOf,
  THEMES,
  type DeckArea,
  type DeckModel,
  type DeckSize,
  type DeckSlide,
  type LayoutName,
  type Rect,
  type SlideLayout,
  type SlotName,
} from './deck/index.js';

export {
  bindingOf,
  defaults,
  fill,
  format,
  lookup,
  misfit,
  resolveValue,
  type Scalar,
  type Value,
  type Variable,
  type VariableType,
} from './values.js';
export {
  answers,
  matches,
  MAX_TEXT,
  setValue,
  setValues,
  showValue,
  valuesOf,
  type Answer,
  type AnswerOptions,
  type Condition,
} from './answers.js';
export {
  boundRef,
  isFileRecord,
  refBinding,
  setSource,
  sourcesOf,
  type Filter,
  type Query,
  type Source,
} from './sources.js';
export {
  readEditable,
  updateProps,
  routeUpdate,
  routeIn,
  type Editable,
  type Routed,
  type RouteOptions,
} from './editable.js';
export {
  adapterFor,
  adapterNamed,
  asBlock,
  createFile,
  declared,
  encodingOf,
  fileRefs,
  followFileMoves,
  ITEM_ID,
  keyConflict,
  markdownAdapter,
  MAX_PLACEMENTS,
  mergedOf,
  patchFile,
  plainValue,
  pointer,
  readFile,
  readTypeDef,
  registerTypes,
  relinkFile,
  rootOfFile,
  setFileMeta,
  SHARED_KEYS,
  shellOf,
  suffixType,
  typedData,
  typedStem,
  typeOf,
  types,
  type Encoding,
  type Evaluation,
  type Evaluator,
  type Job,
  type Patch,
  type Placement,
  type TypeAdapter,
  type TypeDef,
  type TypedFile,
} from './typed/index.js';
export type { Draft, Plan } from './review/types.js';
export { draft } from './review/text.js';
export {
  importedFile,
  importsOf,
  isManifest,
  MANIFEST,
  manifestFor,
  MAX_MANIFEST,
  packOpen,
  packOrder,
  readPack,
  setPack,
  writePack,
  type Manifest,
  type PackExtension,
} from './pack/manifest.js';
export {
  CORE_BLOCKS,
  eachItems,
  figuresOf,
  MAX_EACH,
  isShown,
  propsOf,
  tableOf,
  type BlockDef,
  type BlockDefs,
  type Schema,
  type SchemaType,
} from './blocks.js';

export {
  applyEdits,
  replaceSection,
  setMeta,
  updateBlock,
  writeBlock,
  type BlockChange,
  type Edit,
} from './edit.js';
export { merge, settle, type MergeOptions } from './merge.js';
export type { Conflict, Merged } from './conflict.js';
export { toPlain, type PlainOptions } from './plain.js';
export { validate, type ValidateOptions } from './validate.js';
export { revOf } from './rev.js';
export {
  callService,
  type FileEntry,
  type Host,
  type HostData,
  type HostFiles,
  type RefUse,
  type Service,
  type Version,
} from './host.js';
export * from './review/index.js';
export {
  isConflict,
  Saver,
  Saves,
  type SaveOptions,
  type SaveState,
} from './save.js';
export type { Rewrite, WriteOptions, Writer } from './writer.js';
