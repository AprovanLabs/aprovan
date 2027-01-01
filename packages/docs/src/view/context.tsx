import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { BlockDef } from '../blocks.js';
import type { Editable } from '../editable.js';
import { isMarkdown, kindOf, nameOf, stemOf, type FileKind } from '../files.js';
import type { FileEntry, Host, RefUse, Version } from '../host.js';
import { parse, type Block, type Doc, type Node } from '../parse.js';
import { formatRef } from '../refs.js';
import { Saves } from '../save.js';
import { fileTree, type Located } from '../tree.js';
import type { Props } from '../types.js';
import type { Token } from './highlight.js';
import type { Pick } from './picker.js';
import type { Scope } from './scope.js';
import type { Seating } from './placed.js';

/**
 * Saves changed inputs where a block or embed is placed. Rejects when a
 * value doesn't fit `editable`.
 */
export type Update = (props: Props, editable: Editable) => Promise<void>;

/** What stands in for an embed whose file isn't there. */
export interface MissingProps {
  /** The file that holds the embed. */
  from: string;
  of: string;
  place: 'inline' | 'card';
  /** The class and content of the usual notice. */
  className: string;
  children: ReactNode;
}

/** What a block's view receives, in a document or on a whiteboard. */
export interface BlockProps {
  /** The block as written. */
  block: Block;
  /** Its props with variables filled in and types converted. */
  props: Props;
  /** The drawn Markdown inside it. */
  children: ReactNode;
  /** The document it sits in. */
  scope: Scope;
  /** Absent where the block's place can't be changed. */
  update?: Update;
}

/** A block a host adds. */
export interface BlockView extends BlockDef {
  render: (props: BlockProps) => ReactNode;
  /** Offers the block in the editor's insert menu. */
  insert?: {
    label: string;
    keywords?: string;
    icon?: ReactNode;
    source: string;
  };
}

/** What a file's view receives wherever that file is embedded. */
export interface FileProps extends Seating {
  file: FileEntry;
  hash?: string;
  /** Inputs given by the embed. */
  inputs: Props;
  /** Saves changed inputs on the embed. Absent where it can't be changed. */
  update?: Update;
  /** The file's content, unless the view is `live`. */
  text: string;
  /** `inline` in a document, `card` on a whiteboard. */
  place: 'inline' | 'card';
  /** The link to the file, for a view that draws its own header. */
  head?: ReactNode;
  /** Where questions for the person go, outside a zoomed card. */
  layer?: HTMLElement;
  /** Files enclosing this one, for a `FileScope` inside. */
  within?: string[];
  /** The author's fallback for this embed. */
  fallback?: ReactNode;
}

/** Draws some files in place of the built-in view. */
export interface FileView {
  shows: (file: FileEntry) => boolean;
  render: (props: FileProps) => ReactNode;
  /**
   * Runs code. Such a view loads its own content, draws its own header
   * inline, and counts against a whiteboard's limit.
   */
  live?: boolean;
  /** Draws its own header inline and loads its own content, without running code. */
  framed?: boolean;
}

/** How a host extends what the views draw. */
export interface Views {
  blocks?: Record<string, BlockView>;
  /** Tried in order before the built-in views. */
  files?: FileView[];
  /** Reads a document. Defaults to `parse`. */
  parse?: (source: string) => Doc;
  /** Nodes to leave out. They stay in the source. */
  hide?: (nodes: Node[], doc: Doc) => Set<Node> | undefined;
  /** Shown in the editor where hidden nodes are. */
  hiddenNote?: string;
  /** Added after the content of a whole document. */
  footer?: (doc: Doc, path: string) => ReactNode;
  icon?: (file: FileEntry) => ReactNode;
  /** A file's name in the header of an embed. */
  name?: (file: FileEntry) => ReactNode;
  highlight?: (code: string, lang?: string) => Token[];
  /** Pauses every live view at once. */
  pause?: Switch;
  /** Asks for a file to embed. Defaults to a plain list. */
  pick?: Pick;
  /** Replaces the notice for an embed whose file isn't there. */
  missing?: (props: MissingProps) => ReactNode;
  /** Tells the person something brief. */
  notify?: (message: string) => void;
  /** Whether a file can be embedded. Defaults to every file. */
  embeddable?: (file: FileEntry) => boolean;
}

/** A setting shared across views. */
export interface Switch {
  get(): boolean;
  set(on: boolean): void;
  subscribe(l: () => void): () => void;
}

export interface Index {
  host: Host;
  views: Views;
  saves: Saves;
  files: FileEntry[];
  get(path: string): FileEntry | undefined;
  locate(
    from: string,
    ref: string,
    use?: RefUse,
  ): (Located & { file: FileEntry }) | undefined;
  refTo(from: string, to: string, use?: RefUse): string;
  read(source: string): Doc;
  /** Reads a file once per revision. */
  load(file: FileEntry): Promise<Version>;
}

const NOWHERE: Host = {
  files: {
    list: async () => [],
    read: async (path) => {
      throw new Error(`There is no file ${path}`);
    },
  },
};

export const kindIn = (f: FileEntry): FileKind | undefined =>
  f.kind ?? kindOf(f.path);
export const idOf = (f: FileEntry): string => f.id ?? f.path;
export const titleOf = (f: FileEntry): string =>
  f.title || nameOf(stemOf(f.path));
/** The name a card or link gives a file. */
export const labelOf = (f: FileEntry): string => {
  const k = kindIn(f);
  return isMarkdown(k) || k === 'html' || f.type ? titleOf(f) : nameOf(f.path);
};

export function indexOf(
  host: Host,
  files: FileEntry[],
  views: Views,
  saves: Saves,
  cache = new Map<string, Promise<Version>>(),
): Index {
  const byPath = new Map(files.map((f) => [f.path, f]));
  let tree: ReturnType<typeof fileTree> | undefined;
  const reader = views.parse ?? parse;
  const docs = new Map<string, Doc>();
  return {
    host,
    views,
    saves,
    files,
    get: (path) => byPath.get(path),
    locate: (from, ref, use = 'link') => {
      const hit = host.files.locate
        ? host.files.locate(from, ref, use)
        : (tree ??= fileTree(byPath.keys())).locate(from, ref);
      const file = hit && byPath.get(hit.path);
      return file ? { ...hit, file } : undefined;
    },
    refTo: (from, to, use = 'link') =>
      host.files.refTo?.(from, to, use) ??
      formatRef(from, to, { plain: use === 'embed' }),
    read: (source) => {
      let doc = docs.get(source);
      if (!doc) {
        doc = reader(source);
        if (docs.size > 200) docs.clear();
        docs.set(source, doc);
      }
      return doc;
    },
    load: (file) => {
      if (file.rev === undefined) return host.files.read(file.path);
      const key = `${idOf(file)}|${file.rev}|${file.path}`;
      let hit = cache.get(key);
      if (!hit) {
        hit = host.files.read(file.path);
        hit.catch(() => cache.delete(key));
        cache.set(key, hit);
        if (cache.size > 50) cache.delete(cache.keys().next().value!);
      }
      return hit;
    },
  };
}

const NONE: Views = {};
const Ctx = createContext<Index>(
  indexOf(NOWHERE, [], NONE, new Saves(NOWHERE.files)),
);

/** The host, its files, and its views. */
export const useDocs = (): Index => useContext(Ctx);

/**
 * Connects the views inside it to a host. Pass `files` when the app
 * already holds the list. Otherwise it is read through `host.files`.
 */
export function DocsProvider({
  host,
  files,
  views = NONE,
  saves,
  children,
}: {
  host: Host;
  files?: FileEntry[];
  views?: Views;
  saves?: Saves;
  children: ReactNode;
}): ReactNode {
  const [listed, setListed] = useState<FileEntry[]>([]);
  const given = files !== undefined;
  useEffect(() => {
    if (given) return;
    let on = true;
    const list = (): void =>
      void host.files.list().then(
        (l) => on && setListed(l),
        () => undefined,
      );
    list();
    const stop = host.files.watch?.(list);
    return () => {
      on = false;
      stop?.();
    };
  }, [host, given]);
  // Savers outlive changes to the host object.
  const latest = useRef(host);
  latest.current = host;
  const [own] = useState(
    () =>
      new Saves({
        list: () => latest.current.files.list(),
        read: (p) => latest.current.files.read(p),
        write: (p, t, b) =>
          latest.current.files.write
            ? latest.current.files.write(p, t, b)
            : Promise.reject(new Error('Files are read-only here')),
      }),
  );
  const [cache] = useState(() => new Map<string, Promise<Version>>());
  const all = files ?? listed;
  const index = useMemo(
    () => indexOf(host, all, views, saves ?? own, cache),
    [host, all, views, saves, own, cache],
  );
  return <Ctx.Provider value={index}>{children}</Ctx.Provider>;
}

export const messageOf = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

/** The content of a file, read again when it changes. */
export function useFile(file: FileEntry | undefined): {
  version?: Version;
  error?: string;
} {
  const docs = useDocs();
  const latest = useRef(docs);
  latest.current = docs;
  const [got, setGot] = useState<{
    path: string;
    version?: Version;
    error?: string;
  }>();
  const path = file?.path;
  const rev = file?.rev;
  const entry = useRef(file);
  entry.current = file;
  useEffect(() => {
    if (path === undefined) return;
    let on = true;
    const read = (): void =>
      void latest.current.load(entry.current!).then(
        (version) => on && setGot({ path, version }),
        (e) => on && setGot({ path, error: messageOf(e) }),
      );
    read();
    const stop =
      rev === undefined
        ? latest.current.host.files.watch?.((c) => c.path === path && read())
        : undefined;
    return () => {
      on = false;
      stop?.();
    };
  }, [path, rev]);
  return got && got.path === path ? got : {};
}
