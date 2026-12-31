import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type { Value } from '../answer.js';
import { setValue } from '../answers.js';
import type { Version } from '../host.js';
import { own } from '../json.js';
import type { BlockNode, Doc } from '../parse.js';
import type { Json, Props } from '../types.js';
import { defaults } from '../values.js';
import type { WriteOptions, Writer } from '../writer.js';
import { idOf, messageOf, useDocs, type Index } from './context.js';
import { useData, type Shown } from './data.js';

/** One open document and the values of its variables. */
export interface Scope {
  docs: Index;
  /** Where the document is in the tree. */
  path: string;
  doc: Doc;
  values: Props;
  /** What the document's `data` resolved to. */
  data?: Shown;
  /** Changes a variable. Saved ones are written to the file. */
  set(name: string, value: Json, o?: WriteOptions): void;
  /**
   * Rewrites the document's source, as saved answers and widget inputs
   * do. Absent where the document can't be changed.
   */
  writer?: Writer;
  /** Files this one is embedded in, outermost first. */
  within: string[];
  /** True inside the editor, where hidden blocks stay reachable. */
  editing: boolean;
}

export const ScopeContext = createContext<Scope | null>(null);

/**
 * For a piece of source shown on its own: how many blocks like one come
 * before that piece in the whole document.
 */
export const PieceAt = createContext<
  ((like: (b: BlockNode) => boolean) => number) | null
>(null);

/** The document around the calling component. */
export const useScope = (): Scope => useContext(ScopeContext)!;

export interface ScopeProps {
  doc: Doc | string | Version;
  path?: string;
  within?: string[];
  editing?: boolean;
  /** Values held by the host, over those held here. */
  values?: Props;
  /** Told of every change. Return true when the host keeps the value. */
  onValue?: (name: string, value: Json) => boolean | void;
  /**
   * Applies rewrites of the source. Defaults to saving through the host
   * when the file is writable and its revision is known. `false` keeps
   * the source fixed.
   */
  writer?: Writer | false;
}

const TOP: string[] = [];
const never = (): (() => void) => () => undefined;
const nothing = (): string => '';
const isVersion = (d: ScopeProps['doc']): d is Version =>
  typeof d === 'object' && 'rev' in d;

/** Holds one document's variables for as long as it is open. */
export function DocScope({
  doc: given,
  path = '',
  within = TOP,
  editing = false,
  values: held,
  onValue,
  writer: chosen,
  children,
}: ScopeProps & { children: ReactNode }): ReactNode {
  const docs = useDocs();
  const outer = isVersion(given)
    ? docs.read(given.text)
    : typeof given === 'string'
      ? docs.read(given)
      : given;
  const file = path ? docs.get(path) : undefined;
  const rev = isVersion(given) ? given.rev : file?.rev;
  const can =
    chosen === undefined &&
    !outer.readOnly &&
    path !== '' &&
    rev !== undefined &&
    file?.writable !== false &&
    !(isVersion(given) && given.writable === false) &&
    Boolean(docs.host.files.write);
  const direct = can
    ? docs.saves.direct(
        (isVersion(given) ? given.id : undefined) ?? idOf(file ?? { path }),
        path, { rev, text: outer.source })
    : undefined;
  const newest = file?.rev ?? rev ?? '';
  const source = outer.source;
  useSyncExternalStore(
    direct?.subscribe ?? never,
    direct?.get ?? nothing,
    direct?.get ?? nothing,
  );
  useEffect(() => {
    if (direct && rev !== undefined) direct.see({ rev, text: source }, newest);
  }, [direct, rev, source, newest]);
  useEffect(() => {
    if (!direct) return;
    const hide = (): void => {
      if (document.visibilityState === 'hidden') void direct.flush();
    };
    const leave = (): void => void direct.flush();
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', hide);
      leave();
    };
  }, [direct]);
  const text =
    direct && rev !== undefined
      ? direct.over({ rev, text: source }, newest)
      : source;
  const doc = text === source ? outer : docs.read(text);

  const seen = useRef({ rev, source, newest });
  seen.current = { rev, source, newest };
  const writer = useMemo<Writer | undefined>(() => {
    if (chosen) return outer.readOnly ? undefined : chosen;
    if (!direct) return undefined;
    return {
      write: (edit, o) => {
        const s = seen.current;
        direct.see({ rev: s.rev!, text: s.source }, s.newest);
        return direct.write(edit, o);
      },
      flush: () => void direct.flush(),
    };
  }, [chosen, direct, outer.readOnly]);

  const [changed, setChanged] = useState<Props>({});
  const latest = useRef({ docs, doc, writer, onValue });
  latest.current = { docs, doc, writer, onValue };
  const set = useCallback(
    (name: string, value: Json, o?: WriteOptions): void => {
      const { docs, doc, writer, onValue } = latest.current;
      if (onValue?.(name, value) === true) return;
      if (!own(doc.state, name)?.saved)
        return setChanged((c) => ({ ...c, [name]: value }));
      if (!writer) return;
      const fail = (e: unknown): void =>
        docs.views.notify?.(`Couldn't save that. ${messageOf(e)}`);
      try {
        writer
          .write((s) => setValue(s, name, value as Value | null), {
            key: name,
            ...o,
          })
          .catch(fail);
      } catch (e) {
        fail(e);
      }
    },
    [],
  );

  const controls = useMemo<Props>(
    () => ({ ...defaults(doc.state), ...changed, ...held }),
    [doc.state, changed, held],
  );
  const data = useData(docs, doc, path, controls);
  const chain = within.join('\n');
  const scope = useMemo<Scope>(
    () => ({
      docs,
      path,
      doc,
      values: data ? { ...data.values, ...controls } : controls,
      ...(data ? { data } : {}),
      set,
      ...(writer ? { writer } : {}),
      within: chain ? chain.split('\n') : TOP,
      editing,
    }),
    [docs, path, doc, controls, data, set, writer, chain, editing],
  );
  return (
    <ScopeContext.Provider value={scope}>
      <PieceAt.Provider value={null}>{children}</PieceAt.Provider>
    </ScopeContext.Provider>
  );
}

/** Renders with the document as it stands, including unsaved changes. */
export function Scoped({
  children,
  ...props
}: ScopeProps & { children: (doc: Doc) => ReactNode }): ReactNode {
  return (
    <DocScope {...props}>
      <ScopeContext.Consumer>{(s) => children(s!.doc)}</ScopeContext.Consumer>
    </DocScope>
  );
}
