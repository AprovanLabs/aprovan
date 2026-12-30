/** Server side of an isolated frame: one self-contained document served by URL. */

import { createHash } from "node:crypto";
import type { Manifest } from "../types.js";
import { bootScript, codeScript, setupScript } from "./guest.js";
import {
  type Ancestor,
  CURRENT,
  headersFor,
  IMMUTABLE,
  innerPolicy,
  namespacesOf,
  type PolicyOptions,
  readPolicy,
} from "./shared.js";

/**
 * What a runtime script sets as `window.__patchwork`. The frame creates it
 * with empty `modules` and `call`, so a script may fill it in or replace it.
 */
export interface FrameRuntime {
  modules: Record<string, unknown>;
  createRoot: (root: HTMLElement, options?: object) => { render(element: unknown): void; unmount?(): void };
  /** Calls the host. `callMs` overrides the host's limit for this call. */
  call?: (namespace: string, operation: string, args?: Record<string, unknown>, options?: { callMs?: number }) => Promise<unknown>;
  /** Answers `frame.reveal(id)` from the host. */
  onReveal?: (id: string) => void;
}

export interface FrameDocumentOptions extends PolicyOptions {
  /** The content as a CommonJS function body, such as `compile` returns. */
  code: string;
  manifest: Manifest;
  /**
   * A classic script that sets `window.__patchwork`, or several run in
   * order. `reactRuntime()` from `/compile` provides React.
   */
  runtime: string | readonly string[];
  /** Modules the code may require. Defaults to every module in the runtime. */
  imports?: readonly string[];
  css?: string;
  /** True leaves links that point outside the frame to the runtime. */
  links?: boolean;
  /** Inputs fixed in the document. They replace the host's first inputs. */
  inputs?: unknown;
  /** Exact text of further scripts the content may add and run later. */
  scripts?: readonly string[];
  /**
   * True serves the document as public and immutable, which the offline
   * cache requires. Defaults to `no-store`.
   */
  cache?: boolean;
}

export interface FrameDocument {
  html: string;
  headers: Record<string, string>;
  /** Content hash of the document and its policy, for use in its address. */
  hash: string;
}

const sha = (text: string): string => createHash("sha256").update(text).digest("base64");

const BASE_CSS =
  "*,*::before,*::after{box-sizing:border-box}html,body{margin:0;background:transparent}body{display:flow-root}button,input,select,textarea{font:inherit;color:inherit}button{cursor:pointer}";

// HTML parsing rewrites these characters, which would break the hash.
const parsed = (js: string): string =>
  Buffer.from(js.replace(/\r\n?/g, "\n").replace(/\0/g, ""), "utf8").toString("utf8");

function embeddable(js: string): string {
  const text = parsed(js);
  if (/<\/script|<!--/i.test(text)) throw new Error("Script cannot be embedded in a frame");
  return text;
}

const cacheOf = (cache: boolean | undefined): string => (cache === true ? IMMUTABLE : "no-store");

export function frameDocument(o: FrameDocumentOptions): FrameDocument {
  const services = namespacesOf(o.manifest);
  const runtime = typeof o.runtime === "string" ? [o.runtime] : o.runtime;
  if (!runtime?.length) throw new Error("frameDocument needs a runtime");
  const code = codeScript(o.code.replace(/<(\/script|!--)/gi, "<\\$1"));
  const scripts = [setupScript(services, o.links === true), ...runtime, code, bootScript(o)].map(embeddable);
  const hashes = [...scripts, ...(o.scripts ?? [])].map(sha);
  const css = (o.css ?? "").replace(/<(\/style)/gi, "\\3c $1");
  const html = CURRENT.layout(innerPolicy(hashes, o.wasm), `${BASE_CSS}\n${css}`, scripts);
  const headers = headersFor(hashes, o, cacheOf(o.cache));
  const hash = createHash("sha256")
    .update(headers["content-security-policy"]!)
    .update("\0")
    .update(html)
    .digest("hex")
    .slice(0, 32);
  return { html, headers, hash };
}

/**
 * Headers for serving a stored document under other terms, such as to
 * another host origin. Omitted options keep what the headers say.
 */
export function frameHeaders(
  headers: Record<string, string>,
  o: { ancestor?: Ancestor | null; cache?: boolean } = {},
): Record<string, string> {
  const { hashes, options, format } = readPolicy(headers["content-security-policy"] ?? "");
  const ancestor = o.ancestor === undefined ? options.ancestor : (o.ancestor ?? undefined);
  const cache = o.cache === undefined ? (headers["cache-control"] ?? "no-store") : cacheOf(o.cache);
  return headersFor(hashes, { ancestor, wasm: options.wasm }, cache, format);
}
