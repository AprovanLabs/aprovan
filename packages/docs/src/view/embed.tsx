// One way to show a file inside another, used by documents and whiteboards.
import { createElement, useContext, useMemo, type ReactNode } from 'react';
import { isStaged } from '../deck/model.js';
import { SlideEmbed } from '../stage/embed.js';
import { BUILTIN_FILES } from './builtin.js';
import { Layer, Seated, type Seating } from './placed.js';
import { TypedView } from './placement.js';
import { builtinData } from '../typed/names.js';
import type { FileProps } from './context.js';
import { extensionOf, isMarkdown, isMedia } from '../files.js';
import type { FileEntry } from '../host.js';
import type { Doc } from '../parse.js';
import type { Props } from '../types.js';
import {
  kindIn,
  titleOf,
  useDocs,
  useFile,
  type FileView,
  type Index,
  type Update,
} from './context.js';
import { partOf, slidesOf } from './outline.js';
import { CodeBlock, FileHead, Media, Muted, Problem } from './parts.js';
import { Nodes } from './render.js';
import { DocScope, Scoped, useScope, type ScopeProps } from './scope.js';

const NONE: Props = {};

const generic: FileView = {
  shows: (f) => kindIn(f) === 'data' && Boolean(f.type ?? builtinData(f.path)),
  render: ({ file, text, hash, within }: FileProps) => (
    <TypedView
      path={file.path}
      source={text}
      hash={hash}
      within={within}
    />
  ),
};

/** The host's view for a file, or a built-in one. */
export const viewFor = (docs: Index, file: FileEntry): FileView | undefined =>
  docs.views.files?.find((v) => v.shows(file)) ??
  BUILTIN_FILES.find((v) => v.shows(file)) ??
  (generic.shows(file) ? generic : undefined);

export const hasHeading = (nodes: Doc['children']): boolean =>
  nodes.some((n) => n.type === 'heading');

/** The first slide of a deck and how many there are. */
function Cover({ doc, title }: { doc: Doc; title: string }): ReactNode {
  const slides = slidesOf(doc, title, useDocs().views.hide);
  const first = slides[0]!;
  return (
    <div className="k-stage">
      <div className="doc-flow k-slide k-cover">
        {!hasHeading(first.nodes) && <h1>{title}</h1>}
        <Nodes nodes={first.nodes} />
      </div>
      <p className="docs-xs docs-mut embed-count">
        {slides.length} {slides.length === 1 ? 'slide' : 'slides'}
      </p>
    </div>
  );
}

export interface ExcerptProps {
  doc: ScopeProps['doc'];
  path?: string;
  section?: string;
  /** Leaves out a leading `#` heading with this text. */
  title?: string;
  limit?: number;
  within?: string[];
  /** Shown when there is nothing to show. */
  empty?: ReactNode;
  /** As for `DocScope`. */
  writer?: ScopeProps['writer'];
}

/** Part of a document, without its section's heading. */
export function Excerpt(props: ExcerptProps): ReactNode {
  const { doc, path, within, editing, values, onValue, writer } =
    props as ExcerptProps & ScopeProps;
  return (
    <Scoped {...{ doc, path, within, editing, values, onValue, writer }}>
      {(d) => (
        <ExcerptBody
          {...props}
          doc={d}
        />
      )}
    </Scoped>
  );
}

function ExcerptBody({
  doc: given,
  path = '',
  section,
  title,
  limit = 400,
  empty = <Muted>Nothing written here yet.</Muted>,
}: ExcerptProps & { doc: Doc }): ReactNode {
  const docs = useDocs();
  const doc = given;
  const { hide, footer } = docs.views;
  const nodes = useMemo(
    () => partOf(doc, { title, section, limit }, hide),
    [doc, title, section, limit, hide],
  );
  const foot = section ? null : footer?.(doc, path);
  if (!nodes.length && !foot) return empty;
  return (
    <div className="docs doc-flow">
      <>
        <Nodes nodes={nodes} />
        {foot}
      </>
    </div>
  );
}

export interface FileContentProps extends Seating {
  file: FileEntry;
  hash?: string;
  inputs?: Props;
  update?: Update;
  place?: 'inline' | 'card';
  within?: string[];
  layer?: HTMLElement;
  /** Shown when a document is empty. */
  empty?: ReactNode;
  limit?: number;
  fallback?: ReactNode;
}

/** The content of any file, without a frame around it. */
export function FileContent({
  file,
  hash,
  inputs = NONE,
  update,
  place = 'inline',
  within,
  layer,
  empty,
  limit,
  ...seat
}: FileContentProps): ReactNode {
  const docs = useDocs();
  const kind = kindIn(file);
  const view = viewFor(docs, file);
  const media = isMedia(kind);
  const { version, error } = useFile(
    media || view?.live || view?.framed ? undefined : file,
  );
  if (media && !view) return <Media file={file} />;
  if (!view?.live && !view?.framed && !version) return <Muted>{error ?? 'Loading…'}</Muted>;
  const text = version?.text ?? '';
  if (view)
    return createElement(view.render, {
      file,
      hash,
      inputs,
      update,
      text,
      ...seat,
      within,
      place,
      layer,
    });
  if (kind === 'deck' && isStaged(docs.read(text)))
    return (
      <DocScope
        doc={version!}
        path={file.path}
        within={within}
      >
        <SlideEmbed
          doc={docs.read(text)}
          path={file.path}
          title={titleOf(file)}
          hash={hash}
        />
      </DocScope>
    );
  if (isMarkdown(kind))
    return (
      <Excerpt
        doc={version!}
        path={file.path}
        section={hash}
        title={titleOf(file)}
        within={within}
        empty={empty}
        limit={limit}
      />
    );
  return (
    <CodeBlock
      code={text}
      lang={(
        extensionOf(file.path) ||
        file.path.split('.').pop() ||
        ''
      ).replace(/^\./u, '')}
    />
  );
}

function Body({
  file,
  hash,
  within,
}: {
  file: FileEntry;
  hash?: string;
  within: string[];
}): ReactNode {
  const docs = useDocs();
  const { version, error } = useFile(file);
  if (!version) return <Muted>{error ?? 'Loading…'}</Muted>;
  const doc = docs.read(version.text);
  const title = titleOf(file);
  if (kindIn(file) === 'deck' && isStaged(doc))
    return (
      <DocScope
        doc={version}
        path={file.path}
        within={within}
      >
        <SlideEmbed
          doc={doc}
          path={file.path}
          title={title}
          hash={hash}
        />
      </DocScope>
    );
  if (kindIn(file) === 'deck' && !hash)
    return (
      <DocScope
        doc={version}
        path={file.path}
        within={within}
      >
        <Cover
          doc={doc}
          title={title}
        />
      </DocScope>
    );
  return (
    <Excerpt
      doc={version}
      path={file.path}
      section={hash}
      title={title}
      within={within}
      limit={Infinity}
      empty={null}
    />
  );
}

/** Another file framed inside the surrounding document. */
export function Embed({
  of,
  at,
  inputs = NONE,
  update,
  fallback,
}: {
  of: string;
  /** The path of the file, when it is already known. */
  at?: string;
  inputs?: Props;
  update?: Update;
  /** Shown when the file can't be. */
  fallback?: ReactNode;
}): ReactNode {
  const s = useScope();
  const seat = useContext(Seated) ?? {};
  const layer = useContext(Layer);
  const known = at === undefined ? undefined : s.docs.get(at);
  const hit: { file: FileEntry; hash?: string } | undefined =
    at !== undefined
      ? known && { file: known }
      : of
        ? s.docs.locate(s.path, of, 'embed')
        : undefined;
  const within = useMemo(() => [...s.within, s.path], [s.within, s.path]);
  if (!hit) {
    if (fallback) return fallback;
    const note = of
      ? `There's no page ${of} to show here.`
      : 'Embed needs of="path".';
    const missing = of ? s.docs.views.missing : undefined;
    return missing ? (
      createElement(missing, {
        from: s.path,
        of,
        place: 'inline',
        className: 'k-problem',
        children: note,
      })
    ) : (
      <Problem>{note}</Problem>
    );
  }
  const { file, hash } = hit;
  const kind = kindIn(file);
  const view = viewFor(s.docs, file);
  const head = (
    <FileHead
      file={file}
      hash={hash}
    />
  );
  const bar = <div className="embed-head">{head}</div>;
  const frame = (inner: ReactNode): ReactNode => (
    <section
      className={seat.context?.layout === 'box' ? 'embed boxed' : 'embed'}
      aria-label={`Embedded ${file.path}`}
    >
      {inner}
    </section>
  );
  if (isMedia(kind) && !view)
    return frame(
      <>
        {bar}
        <div className="embed-media">
          <Media file={file} />
        </div>
      </>,
    );
  const link = <div className="embed embed-link">{bar}</div>;
  if (within.includes(file.path) || within.length > 1) return link;
  if (view?.live || view?.framed)
    return frame(
      <Seated.Provider value={null}>
        {createElement(view.render, {
          ...seat,
          file,
          hash,
          inputs,
          update,
          text: '',
          within,
          place: seat.context?.layout === 'box' ? 'card' : 'inline',
          head,
          fallback,
          ...(layer ? { layer } : {}),
        })}
      </Seated.Provider>,
    );
  if (!view && (kind === 'widget' || kind === 'html' || kind === 'whiteboard'))
    return fallback ?? link;
  if (view)
    return frame(
      <>
        {bar}
        <Seated.Provider value={null}>
          <FileContent
            {...seat}
            file={file}
            hash={hash}
            inputs={inputs}
            update={update}
            within={within}
            {...(layer ? { layer } : {})}
          />
        </Seated.Provider>
      </>,
    );
  return frame(
    <>
      {bar}
      {isMarkdown(kind) ? (
        <div className="embed-body">
          <Body
            file={file}
            hash={hash}
            within={within}
          />
        </div>
      ) : (
        <div className="embed-body flush">
          <FileContent
            file={file}
            hash={hash}
          />
        </div>
      )}
    </>,
  );
}
