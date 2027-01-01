// Loads the `data` a document declares and follows the files it names.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { FileEntry, HostData } from '../host.js';
import { own, put, type Json, type Props } from '../json.js';
import type { Doc } from '../parse.js';
import { boundRef, isFileRecord, sourcesOf } from '../sources.js';
import { adapterFor } from '../typed/index.js';
import type { TypedFile } from '../typed/types.js';
import { messageOf, type Index } from './context.js';

/** The data of one open document. */
export interface Shown {
  values: Props;
  /** References that queries returned. */
  refs: ReadonlySet<string>;
  /** The path each of those leads to. */
  granted: Record<string, string>;
  problems: HostData['problems'];
  /** True until the first result arrives. */
  waiting: boolean;
  /** Names in `values` that the file derives itself. */
  derived?: string[];
  outputs?: Record<string, Props>;
}

/** The path a granted reference leads to. */
export const grantedPath = (
  d: Shown | undefined,
  ref: Json | undefined,
): string | undefined =>
  d && typeof ref === 'string' ? own(d.granted, ref) : undefined;

/** The path `$item.ref` or `{{item.ref}}` leads to. */
export const boundPath = (
  d: Shown | undefined,
  v: Json | undefined,
  values: Props,
): string | undefined => d && grantedPath(d, boundRef(v, values, d.refs));

/** The path of a file record that a query returned. */
export const recordPath = (
  d: Shown | undefined,
  r: Json | undefined,
): string | undefined =>
  isFileRecord(r) ? grantedPath(d, own(r, 'ref')) : undefined;

/** Changes whenever a file the result depends on changes. */
export function stampOf(files: FileEntry[], deps: HostData['deps']): string {
  const named = new Set(deps.files);
  let h = 5381;
  for (const f of files) {
    if (
      !named.has(f.path) &&
      !deps.folders.some((d) => !d || f.path.startsWith(`${d}/`))
    )
      continue;
    const s = `${f.path}\0${f.rev ?? ''}\0`;
    for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) | 0;
  }
  return String(h);
}

/** The latest results, so reopening a document doesn't flash. */
export const loaded = new Map<string, HostData>();
export const keyOf = (path: string, doc: Doc): string =>
  JSON.stringify([path, sourcesOf(doc)]);

export function remember(key: string, d: HostData): void {
  if (loaded.size > 40) loaded.clear();
  loaded.set(key, d);
}

const NONE: string[] = [];
/** Outputs also follow saves of the file itself, which may hold them back. */
const watched = (deps: HostData['deps'], path: string, outputs: boolean): HostData['deps'] =>
  outputs ? { ...deps, files: [...deps.files, path] } : deps;

export function useData(
  docs: Index,
  doc: Doc,
  path: string,
  controls: Props,
  file?: TypedFile,
  outputs = false,
): Shown | undefined {
  const typed = file && !file.doc ? file : undefined;
  const has =
    path !== '' && (own(doc.meta, 'data') !== undefined || Boolean(typed) || outputs);
  const key = useMemo(
    () =>
      !has
        ? ''
        : typed
          ? `${path}\0${typed.source}`
          : outputs
            ? `${path}\0${doc.source}`
            : keyOf(path, doc),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [has, path, doc.meta, doc.state, typed, outputs && doc.source],
  );
  const names = useMemo(
    () => (key ? Object.keys(sourcesOf(doc)) : NONE),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );
  const derives = useMemo(() => {
    if (!typed) return { names: NONE, on: false };
    const a = adapterFor(typed);
    const n = a.derives?.(typed) ?? NONE;
    return { names: n, on: n.length > 0 || Boolean(a.evaluates?.(typed)) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const on = names.length > 0 || derives.on || (outputs && has);
  const [got, setGot] = useState<{ path: string; d: HostData }>();
  const d = !on
    ? undefined
    : got?.path === path
      ? got.d
      : loaded.get(key);
  const { files } = docs;
  // A sheet that reads back its own widgets' outputs follows its saves too.
  const self = useMemo(
    () => outputs || (Boolean(typed) && Object.values(sourcesOf(doc)).some((v) => typeof v === 'string' && v.trim().startsWith('#'))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [outputs, key],
  );
  const stamp = useMemo(
    () => (d ? stampOf(files, watched(d.deps, path, self)) : ''),
    [files, d, path, self],
  );
  const pick = (uses: string[] = []): string =>
    JSON.stringify(uses.map((k) => own(controls, k) ?? null));
  const asked = pick(d?.uses);
  const now = useRef({ docs, doc, controls, pick, typed, outputs, self });
  now.current = { docs, doc, controls, pick, typed, outputs, self };
  const held = useRef('');
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!on) return;
    if (held.current === `${key}|${stamp}|${asked}|${tick}`) return;
    let live = true;
    const run = async (): Promise<HostData> => {
      const { docs, doc, controls, typed, outputs } = now.current;
      const { host } = docs;
      if (host.data)
        return host.data(path, typed?.source ?? doc.source, controls);
      const { loadFrom } = await import('../data/index.js');
      return loadFrom(
        { list: async () => docs.files, read: (p) => host.files.read(p) },
        typed?.source ?? doc,
        path,
        controls,
        host.evaluators ? { evaluators: host.evaluators, outputs } : {},
      );
    };
    const t = setTimeout(
      () =>
        run().then(
          (next) => {
            if (!live) return;
            const n = now.current;
            held.current = `${key}|${stampOf(n.docs.files, watched(next.deps, path, n.self))}|${n.pick(next.uses)}|${tick}`;
            remember(key, next);
            setGot({ path, d: next });
          },
          (e: unknown) => {
            if (!live) return;
            setGot({
              path,
              d: {
                values: {},
                granted: {},
                deps: { files: [], folders: [] },
                problems: [{ name: '', message: messageOf(e) }],
                uses: [],
              },
            });
          },
        ),
      held.current ? 120 : 0,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [on, key, path, stamp, asked, tick]);

  // Files without revisions announce changes only through `watch`.
  const blind = on && files.some((f) => f.rev === undefined);
  useEffect(() => {
    if (!blind) return;
    return now.current.docs.host.files.watch?.(() => setTick((n) => n + 1));
  }, [blind]);

  return useMemo(() => {
    if (!on) return undefined;
    const values: Props = {};
    // Known before they arrive, so blocks wait instead of showing `$name`.
    const derived = [...new Set([...derives.names, ...Object.keys(d?.derived ?? {})])];
    for (const k of derived) put(values, k, (d?.derived && own(d.derived, k)) ?? null);
    for (const k of names) put(values, k, (d && own(d.values, k)) ?? null);
    const granted = d?.granted ?? {};
    return {
      values,
      ...(derived.length ? { derived } : {}),
      ...(d?.outputs ? { outputs: d.outputs } : {}),
      refs: new Set(Object.keys(granted)),
      granted,
      problems: d?.problems ?? [],
      waiting: !d,
    };
  }, [on, names, d, derives]);
}

export function DataProblems({ data }: { data?: Shown }): ReactNode {
  if (!data?.problems.length) return null;
  return (
    <div
      className="k-problem doc-data-problems"
      role="status"
    >
      {data.problems.slice(0, 5).map((p, i) => (
        <span key={i}>
          {p.name ? `Data “${p.name}”: ` : "Data couldn't load: "}
          {p.message}
        </span>
      ))}
    </div>
  );
}
