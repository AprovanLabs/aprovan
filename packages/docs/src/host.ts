import type { FileKind } from './files.js';
import { DocError, own, type Json } from './json.js';
import type { Located } from './tree.js';

export interface FileEntry {
  path: string;
  rev?: string;
  /** Stays the same when the file moves. Defaults to `path`. */
  id?: string;
  /** Defaults to what the extension says. */
  kind?: FileKind;
  title?: string;
  summary?: string;
  /** False when this file can't be written. */
  writable?: boolean;
  /** An image's size in pixels. */
  width?: number;
  height?: number;
}

/** The content of a file at one revision. */
export interface Version {
  text: string;
  rev: string;
  /** The file's id, for when the file isn't in the list yet. */
  id?: string;
  /** False when this file can't be written. */
  writable?: boolean;
}

/** How a reference is used: as a Markdown link or as an embed's `of`. */
export type RefUse = 'link' | 'embed';

export interface HostFiles {
  list(): Promise<FileEntry[]>;
  read(path: string): Promise<Version>;
  /**
   * Writes only if the file is still at `base`. Otherwise rejects with an
   * error whose `code` is `conflict`, and the caller may `merge`. A host
   * that merged the write itself returns the result as `text`.
   */
  write?(
    path: string,
    text: string,
    base: string,
  ): Promise<{ rev: string; text?: string }>;
  /** An address for an image or video. */
  url?(path: string): string;
  watch?(fn: (change: { path: string; rev: string }) => void): () => void;
  /**
   * Replaces how references are resolved, for hosts with ids or rules of
   * their own. Defaults to `fileTree(...).locate`.
   */
  locate?(from: string, ref: string, use: RefUse): Located | undefined;
  /** Replaces how references are written. Defaults to `formatRef`. */
  refTo?(from: string, to: string, use: RefUse): string;
}

/** One service a host offers widgets, such as `store`. */
export type Service = (operation: string, args: Json) => Promise<Json>;

/** What an app supplies. Only listing and reading files are required. */
export interface Host {
  files: HostFiles;
  services?: Record<string, Service>;
  /** The address of a file, for links. */
  href?(path: string, hash?: string): string;
  navigate?(path: string, hash?: string): void;
}

/** Calls a host service. A missing one fails with the code `unavailable`. */
export async function callService(
  host: Pick<Host, 'services'>,
  name: string,
  operation: string,
  args: Json = null,
): Promise<Json> {
  const service = host.services && own(host.services, name);
  if (!service) throw new DocError('unavailable', `${name} is unavailable`);
  return service(operation, args);
}
