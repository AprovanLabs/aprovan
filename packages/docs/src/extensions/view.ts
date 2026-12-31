// What one view of an extension receives and may do. Pure, so a server and
// a browser enforce the same rules.
import { within } from '../data/pattern.js';
import {
  loadSources,
  type DataProblem,
  type Deps,
  type Snapshot,
} from '../data/query.js';
import { asDoc, setMeta } from '../edit.js';
import { dirOf, joinPath, kindOf } from '../files.js';
import {
  DocError,
  equal,
  isProps,
  own,
  put,
  type Json,
  type Props,
} from '../json.js';
import { refsOf } from '../links.js';
import { parse, type Doc } from '../parse.js';
import { formatRef, resolveRef } from '../refs.js';
import { isSource, setSource, sourcesOf, type Source } from '../sources.js';
import { defaults, lookup } from '../values.js';
import {
  outside,
  type ExtensionManifest,
  type TemplateDef,
  type ViewDef,
} from './manifest.js';

/** The props an extension's component receives. */
export interface ViewInput {
  view: string;
  /** The shown document's path. */
  path: string;
  content: string;
  meta: Props;
  /** The document's `data` and the view's `reads`. */
  values: Props;
  problems: DataProblem[];
  /** Whether the person can change this document here. */
  writable: boolean;
}

/** The files a view may reach, by the reference it was given. */
export interface Grant {
  path: string;
  /** Documents and data files. */
  files: Record<string, string>;
  images: Record<string, string>;
  /** Folders the view searched inside its own folder. */
  folders: string[];
}

export interface Prepared {
  input: ViewInput;
  grant: Grant;
  deps: Deps;
}

const MAX_GRANTED = 2000;

const local = (from: string, ref: Json | undefined): string | undefined => {
  if (typeof ref !== 'string') return undefined;
  const t = resolveRef(from, ref);
  return t.type === 'local' && t.path ? t.path : undefined;
};

/** Evaluates what a view reads for the document at `path`. */
export function prepareView(
  m: ExtensionManifest,
  view: ViewDef,
  path: string,
  files: Snapshot,
  writable = false,
): Prepared {
  const content = files.text(path);
  if (content === undefined)
    throw new DocError('not-found', `There is no file ${path}`);
  const doc = parse(content);
  const mine = sourcesOf(doc);
  const sources: Record<string, Source> = { ...mine };
  for (const [k, q] of Object.entries(view.reads))
    if (!Object.hasOwn(sources, k)) put(sources, k, q);
  const loaded = loadSources(sources, path, files, defaults(doc.state));
  const all = new Set(files.paths());
  const grant: Grant = { path, files: {}, images: {}, folders: [] };
  const deps: Deps = {
    files: [...loaded.deps.files],
    folders: loaded.deps.folders,
  };
  const seen = new Set<string>();

  const image = (from: string, ref: Json | undefined): void => {
    const to = local(from, ref);
    if (!to || kindOf(to) !== 'image' || seen.has(to)) return;
    deps.files.push(to);
    if (!all.has(to) || seen.size >= MAX_GRANTED) return;
    seen.add(to);
    put(grant.images, formatRef(path, to, { plain: true }), to);
  };
  const look = (from: string, d: Doc): void => {
    for (const k of m.images) image(from, lookup(d.meta, k));
    for (const r of refsOf(d))
      if (r.kind === 'image' || r.kind === 'embed') image(from, r.ref);
  };
  look(path, doc);
  for (const [ref, to] of Object.entries(loaded.granted)) {
    const kind = kindOf(to);
    if (kind === 'image') image(path, ref);
    else if (
      (kind === 'document' || kind === 'deck' || kind === 'data') &&
      seen.size < MAX_GRANTED
    ) {
      seen.add(to);
      put(grant.files, ref, to);
      if (kind !== 'data') {
        const t = files.text(to);
        if (
          t !== undefined &&
          (m.images.length || t.includes('![') || t.includes('::'))
        )
          look(to, parse(t));
      }
    }
  }
  const home = dirOf(path);
  grant.folders = loaded.deps.folders.filter(
    (d) => d === home || within(d, home),
  );
  return {
    input: {
      view: view.id,
      path,
      content,
      meta: doc.meta,
      values: loaded.values,
      problems: loaded.problems,
      writable,
    },
    grant,
    deps,
  };
}

const refuse = (why: string): never => {
  throw new DocError('invalid', why);
};

/**
 * Applies a view's changes to the frontmatter of the document it shows.
 * `null` removes a key. Queries it writes stay inside the folder.
 */
export function writeMeta(
  m: ExtensionManifest,
  d: Doc | string,
  changes: unknown,
): string {
  const doc = asDoc(d);
  if (!isProps(changes)) return refuse('write takes { meta }');
  let out = doc.source;
  const plain: Record<string, Json | undefined> = {};
  for (const [k, v] of Object.entries(changes)) {
    if (!m.writes.includes(k)) refuse(`${m.title} can't change ${k}`);
    if (k !== 'data') {
      put(plain, k, v === null ? undefined : v);
      continue;
    }
    if (!isProps(v)) return refuse('data must be a mapping');
    const now = sourcesOf(doc);
    for (const [name, s] of Object.entries(v)) {
      if (equal(own(now, name) as unknown as Json, s)) continue;
      if (s === null) {
        out = setSource(out, name, null);
        continue;
      }
      if (!isSource(s)) refuse(`data.${name} is not a query`);
      const why = outside(s);
      if (why) refuse(why);
      out = setSource(out, name, s as unknown as Source);
    }
  }
  return Object.keys(plain).length ? setMeta(out, plain) : out;
}

/** The path of a new document a view asks to add. */
export function createPath(
  m: ExtensionManifest,
  grant: Grant,
  ref: unknown,
): string {
  if (!m.creates) refuse(`${m.title} can't add files`);
  const to = local(grant.path, ref as Json);
  if (!to || kindOf(to) !== 'document' || /(?:^|\/)\./u.test(to))
    return refuse('Only Markdown documents can be added');
  if (!grant.folders.some((d) => within(to, d)))
    refuse(`${String(ref)} is outside the folders this view reads`);
  return to;
}

/** The files of a template, placed in `folder`. */
export function fromTemplate(
  t: TemplateDef,
  folder: string,
  title: string,
): { open: string; files: { path: string; text: string }[] } {
  const clean = title.replace(/\s+/gu, ' ').trim().slice(0, 120);
  for (const body of Object.values(t.files))
    for (const s of Object.values(sourcesOf(body))) {
      const why = outside(s as unknown as Json);
      if (why) refuse(why);
    }
  return {
    open: joinPath(folder, t.open),
    files: Object.entries(t.files).map(([p, body]) => ({
      path: joinPath(folder, p),
      // Quoted, so any title stays one YAML value.
      text: body
        .replaceAll('"{{title}}"', () => JSON.stringify(clean))
        .replaceAll('{{title}}', () => clean),
    })),
  };
}
