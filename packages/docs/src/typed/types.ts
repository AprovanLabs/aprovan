import type { Schema } from '../blocks.js';
import type { Merged } from '../conflict.js';
import type { Json, Props } from '../json.js';
import type { Ref } from '../links.js';
import type { Description } from '../outline.js';
import type { Block, Doc, Problem } from '../parse.js';
import type { Plan } from '../review/types.js';
import type { Variable } from '../values.js';
import type { Encoding } from './names.js';

/** Declares a document type. */
export interface TypeDef {
  name: string;
  label: string;
  description?: string;
  /** The newest version supported. */
  version: number;
  /** The oldest supported. Defaults to `version`. */
  oldest?: number;
  /** `md` is Markdown only. `yaml` and `json` accept either. */
  encoding: Encoding;
  /** Describes the content. */
  schema: Schema;
  /** Top-level content keys `data` may return. Defaults to all. */
  exposes?: string[];
  /** The extension view that shows it. */
  view?: string;
  /** The content of a new file. */
  template?: Props;
}

export interface TypedFile {
  path: string;
  type: string;
  encoding: Encoding;
  source: string;
  /** Shared keys and other root keys, without the content. */
  meta: Props;
  content: Props;
  state: Record<string, Variable>;
  readOnly: boolean;
  /** Whether a declaration for this type is registered. */
  known: boolean;
  problems: Problem[];
  /** Markdown only. */
  doc?: Doc;
}

export interface Placement {
  /** '' when the block has no stable id. */
  id: string;
  block: Block;
  /** The enclosing place. */
  at?: string;
}

export interface Patch {
  set?: ({ id: string } & Props)[];
  remove?: string[];
}

/** What an evaluator produced. */
export interface Evaluation {
  /** Derived scope, such as a sheet's tabs and names. */
  values: Props;
  /** '' is the whole file. */
  read(fragment: string): Json | undefined;
  problems: string[];
}

/** One computation `loadAsync` hands to an evaluator. */
export interface Job {
  /** Cache key: engine, source, and inputs. */
  key: string;
  kind: 'sheet' | 'widget';
  /** The file holding the sheet or the placement. */
  path: string;
  /** The sheet's source, or the widget's. */
  source: string;
  inputs: Props;
  placement?: Placement;
  /** The widget file, for `widget` jobs. */
  widget?: string;
}

export type Evaluator = (job: Job) => Promise<Evaluation>;

/** How one type of file is handled. Synchronous and pure. */
export interface TypeAdapter {
  def: TypeDef;
  describe(f: TypedFile): Description;
  validate(f: TypedFile): Problem[];
  refs(f: TypedFile): Ref[];
  relink(f: TypedFile, to: (r: Ref) => string | undefined): string;
  setMeta(f: TypedFile, changes: Record<string, Json | undefined>): string;
  blocks(f: TypedFile): Placement[];
  /** Sets props that were already checked. */
  setProps(f: TypedFile, id: string, props: Props): string;
  patch(f: TypedFile, p: Patch): string;
  merge(base: TypedFile, mine: TypedFile, theirs: TypedFile): Merged;
  diff(before: TypedFile, after: TypedFile): Plan;
  /** The value for `data`. Undefined when there is no such place. */
  read(f: TypedFile, fragment: string, e?: Evaluation): Json | undefined;
  /** Whether `read` needs an evaluation. */
  evaluates?(f: TypedFile): boolean;
  /** Names this file adds to its own scope, known without evaluating. */
  derives?(f: TypedFile): string[];
  plain(f: TypedFile, fragment?: string, e?: Evaluation): string;
  create(path: string, title: string): string;
  /** Writes a whole root mapping. Defaults to the generic writer. */
  write?(f: TypedFile, root: Props): string;
  /** Whether existing functions dispatch here. Markdown adapters opt in. */
  handles?(f: TypedFile): boolean;
}
