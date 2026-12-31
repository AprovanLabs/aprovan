import { DocError, own, type Json } from './json.js';

export interface FileEntry {
  path: string;
  rev?: string;
}

export interface HostFiles {
  list(): Promise<FileEntry[]>;
  read(path: string): Promise<{ text: string; rev: string }>;
  /**
   * Writes only if the file is still at `base`. Otherwise rejects with an
   * error whose `code` is `conflict`, and the caller may `merge`.
   */
  write?(path: string, text: string, base: string): Promise<{ rev: string }>;
  /** An address for an image or video. */
  url?(path: string): string;
  watch?(fn: (change: { path: string; rev: string }) => void): () => void;
}

/** One service a host offers widgets, such as `store`. */
export type Service = (operation: string, args: Json) => Promise<Json>;

/** What an app supplies. Only listing and reading files are required. */
export interface Host {
  files: HostFiles;
  services?: Record<string, Service>;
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
