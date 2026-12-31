import {
  AppWindow,
  ArrowUpRight,
  Component as WidgetIcon,
  FileCode,
  FileText,
  Image,
  PenTool,
  Presentation,
  Video,
} from 'lucide-react';
import {
  Component,
  useMemo,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { nameOf } from '../files.js';
import type { FileEntry } from '../host.js';
import { kindIn, titleOf, useDocs, type Index } from './context.js';
import { highlight } from './highlight.js';

export class Guard extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export const Problem = ({ children }: { children: ReactNode }): ReactNode => (
  <div className="k-problem">{children}</div>
);
export const Muted = ({ children }: { children: ReactNode }): ReactNode => (
  <p className="doc-muted">{children}</p>
);

export const isOutside = (url: string): boolean =>
  /^(https?:|mailto:)/iu.test(url);

/** Opens a file in the tree. */
export function goTo(docs: Index, path: string, hash?: string): void {
  const { navigate, href } = docs.host;
  if (navigate) navigate.call(docs.host, path, hash);
  else if (href) location.assign(href.call(docs.host, path, hash));
}

/** A link to a file in the tree. */
export function FileLink({
  path,
  hash,
  children,
  ...rest
}: {
  path: string;
  hash?: string;
  children: ReactNode;
  className?: string;
  title?: string;
  draggable?: boolean;
  style?: CSSProperties;
  'aria-label'?: string;
  [data: `data-${string}`]: string;
}): ReactNode {
  const { host } = useDocs();
  const href = host.href?.(path, hash);
  if (href === undefined && !host.navigate)
    return <span {...rest}>{children}</span>;
  const follow = (e: MouseEvent): void => {
    if (!host.navigate || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    host.navigate(path, hash);
  };
  return (
    <a
      {...rest}
      data-file=""
      href={href ?? `#${hash ?? ''}`}
      onClick={host.navigate ? follow : undefined}
    >
      {children}
    </a>
  );
}

const ICONS = {
  document: FileText,
  deck: Presentation,
  whiteboard: PenTool,
  widget: WidgetIcon,
  html: AppWindow,
  data: FileCode,
  image: Image,
  video: Video,
};

export function FileIcon({ file }: { file: FileEntry }): ReactNode {
  const { views } = useDocs();
  if (views.icon) return views.icon(file);
  const I = ICONS[kindIn(file) ?? 'data'];
  return <I size={14} />;
}

/** The header link of an embedded file. */
export function FileHead({
  file,
  hash,
}: {
  file: FileEntry;
  hash?: string;
}): ReactNode {
  const { views } = useDocs();
  return (
    <FileLink
      className="embed-name k-row"
      path={file.path}
      hash={hash}
      title={`Open ${file.path}`}
    >
      <FileIcon file={file} />
      <span className="docs-trunc">
        {views.name ? views.name(file) : nameOf(file.path)}
      </span>
      <ArrowUpRight
        size={13}
        className="docs-faint"
      />
    </FileLink>
  );
}

/** An image or a video player. */
export function Media({
  file,
  alt,
}: {
  file: FileEntry;
  alt?: string;
}): ReactNode {
  const src = useDocs().host.files.url?.(file.path);
  const [broken, setBroken] = useState('');
  if (!src) return <em className="docs-mut">{alt ? `(${alt})` : '(image)'}</em>;
  if (broken === src)
    return (
      <em className="docs-mut">
        {nameOf(file.path)} can't be shown in this browser.
      </em>
    );
  return kindIn(file) === 'video' ? (
    <video
      className="media"
      src={src}
      controls
      playsInline
      preload="metadata"
      aria-label={alt || titleOf(file)}
      onError={() => setBroken(src)}
    />
  ) : (
    <img
      className="media"
      src={src}
      alt={alt ?? titleOf(file)}
      loading="lazy"
      onError={() => setBroken(src)}
    />
  );
}

export function CodeBlock({
  code,
  lang,
}: {
  code: string;
  lang?: string;
}): ReactNode {
  const paint = useDocs().views.highlight ?? highlight;
  const parts = useMemo(() => {
    const out: ReactNode[] = [];
    let at = 0;
    for (const [a, b, k] of paint(code, lang)) {
      if (a > at) out.push(code.slice(at, a));
      out.push(
        <span
          key={a}
          className={`hl-${k}`}
        >
          {code.slice(a, b)}
        </span>,
      );
      at = b;
    }
    out.push(code.slice(at));
    return out;
  }, [code, lang, paint]);
  return (
    <div className="code-block">
      <pre className="doc-code">
        <code>{parts}</code>
      </pre>
    </div>
  );
}
