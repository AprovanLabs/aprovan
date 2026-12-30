/** Server side of an isolated frame: one self-contained document served by URL. */

import { createHash } from "node:crypto";
import type { Manifest } from "../types.js";
import { bootScript, codeScript, setupScript } from "./guest.js";
import { REACT_RUNTIME } from "./react-runtime.generated.js";
import {
  type Ancestor,
  HEAD,
  headersFor,
  IMMUTABLE,
  innerPolicy,
  namespacesOf,
  type PolicyOptions,
  readPolicy,
} from "./shared.js";

/** Modules the built-in runtime provides. */
export const REACT_IMPORTS: readonly string[] = Object.freeze(["react", "react/jsx-runtime", "react-dom"]);

/** The built-in React runtime, for composing with scripts that extend it. */
export const reactRuntime = (): string => REACT_RUNTIME;

/**
 * What a runtime script sets as `window.__patchwork`. The frame creates it
 * with empty `modules` and `call`, so a script may fill it in or replace it.
 */
export interface FrameRuntime {
  modules: Record<string, unknown>;
  createRoot: (root: HTMLElement, options?: object) => { render(element: unknown): void; unmount?(): void };
  /** Calls the host. `callMs` overrides the host's limit for this call. */
  call?: (namespace: string, operation: string, args?: Record<string, unknown>, options?: { callMs?: number }) => Promise<unknown>;
  /** True when the runtime handles links that leave the frame. */
  links?: boolean;
  /** Answers `frame.reveal(id)` from the host. */
  onReveal?: (id: string) => void;
}

export interface FrameDocumentOptions extends PolicyOptions {
  /** The content as a CommonJS function body, such as `compile` returns. */
  code: string;
  manifest: Manifest;
  /**
   * A classic script that sets `window.__patchwork`, or several run in
   * order. Defaults to the built-in React runtime.
   */
  runtime?: string | readonly string[];
  /** Modules the code may require. Defaults to every module in the runtime. */
  imports?: readonly string[];
  css?: string;
  /** Inputs fixed in the document. They replace the host's first inputs. */
  inputs?: unknown;
  /** Exact text of further scripts the content may add and run later. */
  scripts?: readonly string[];
  /** False serves `no-store`. Defaults to public and immutable. */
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

const cacheOf = (cache: boolean | undefined): string => (cache === false ? "no-store" : IMMUTABLE);

export function frameDocument(o: FrameDocumentOptions): FrameDocument {
  const services = namespacesOf(o.manifest);
  const runtime = o.runtime === undefined ? [REACT_RUNTIME] : typeof o.runtime === "string" ? [o.runtime] : o.runtime;
  const code = codeScript(o.code.replace(/<(\/script|!--)/gi, "<\\$1"));
  const scripts = [setupScript(services), ...runtime, code, bootScript(o)].map(embeddable);
  const hashes = [...scripts, ...(o.scripts ?? [])].map(sha);
  const tags = scripts.map((s) => `<script>${s}</script>`);
  const boot = tags.pop();
  const css = (o.css ?? "").replace(/<(\/style)/gi, "\\3c $1");
  const html = `${HEAD}${innerPolicy(hashes, o.wasm)}">
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>${BASE_CSS}\n${css}</style>
${tags.join("\n")}
</head><body><div id="root"></div>
${boot}
</body></html>`;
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
  const { hashes, options } = readPolicy(headers["content-security-policy"] ?? "");
  const ancestor = o.ancestor === undefined ? options.ancestor : (o.ancestor ?? undefined);
  const cache = o.cache === undefined ? (headers["cache-control"] ?? "no-store") : cacheOf(o.cache);
  return headersFor(hashes, { ancestor, wasm: options.wasm }, cache);
}
