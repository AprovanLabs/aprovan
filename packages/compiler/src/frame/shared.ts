/** The contract shared by both ends of an isolated frame. */

import { extractNamespaces } from "../namespaces.js";
import type { Manifest } from "../types.js";

export const SANDBOX = "allow-scripts";
export const MAX_ERROR = 2000;
export const NAME = /^[A-Za-z_][\w.-]{0,63}$/;
export const IMMUTABLE = "public, max-age=31536000, immutable";

export interface FrameLimits {
  /** Largest call from the frame, in characters of JSON. */
  messageChars: number;
  /** Messages the host accepts per second. */
  perSecond: number;
  /** Calls in flight at once. */
  pending: number;
  /** Tallest height the frame may ask for, in pixels. */
  maxHeight: number;
  /** How long the frame has to render the first time. */
  readyMs: number;
  /** How long the frame waits for an answer. `Infinity` waits forever. */
  callMs: number;
}

export const DEFAULT_LIMITS: Readonly<FrameLimits> = Object.freeze({
  messageChars: 16_384,
  perSecond: 60,
  pending: 8,
  maxHeight: 4000,
  readyMs: 10_000,
  callMs: 30_000,
});

export function limitsOf(given: Partial<FrameLimits> = {}): FrameLimits {
  const limits = { ...DEFAULT_LIMITS };
  for (const key of Object.keys(limits) as (keyof FrameLimits)[]) {
    const value = given[key];
    if (value === undefined) continue;
    const endless = key === "callMs" && value === Infinity;
    if (!endless && !(Number.isFinite(value) && value > 0)) {
      throw new Error(`limits.${key} must be a positive number`);
    }
    limits[key] = value;
  }
  return limits;
}

/** The host writes the manifest, so a frame cannot grant itself services. */
export function manifestFor(name: string, services: string[] = []): Manifest {
  return { name, version: "0.0.0", platform: "browser", image: "react", services };
}

export function namespacesOf(manifest: Manifest): string[] {
  const services = manifest.services ?? [];
  if (!Array.isArray(services)) throw new Error("manifest.services must be a list");
  const names = extractNamespaces(services.map(String));
  for (const name of names) {
    if (!NAME.test(name)) throw new Error(`Bad service name: ${name}`);
  }
  return names;
}

/** Checks that `value` is a bare http(s) origin. */
export function originOf(value: string): string {
  let url: URL | undefined;
  try {
    url = new URL(value);
  } catch {
    // Reported below.
  }
  if (!url || url.origin !== value || !/^https?:$/.test(url.protocol) || /[;,'"*\s]/.test(value)) {
    throw new Error(`Not an origin: ${value}`);
  }
  return value;
}

/** Resolves `src` and refuses any origin but the expected one. */
export function frameUrl(src: string, origin?: string): URL {
  const url = new URL(src, location.href);
  if (!/^https?:$/.test(url.protocol) || url.origin !== (origin === undefined ? location.origin : originOf(origin))) {
    throw new Error("This frame is not served from an allowed origin");
  }
  return url;
}

/** Who may embed a frame: one origin, several, or `"*"` for any site. */
export type Ancestor = string | readonly string[];

export interface PolicyOptions {
  /** Origins allowed to embed the frame. Defaults to the frame's own origin. */
  ancestor?: Ancestor;
  /** Lets the frame compile WebAssembly it carries. */
  wasm?: boolean;
}

export function ancestors(a: Ancestor | undefined): string[] {
  if (a === undefined) return [];
  if (a === "*") return ["*"];
  const list = typeof a === "string" ? [a] : [...new Set(a)];
  if (!list.length) throw new Error("ancestor lists no origin");
  return list.map(originOf);
}

const HASH = /^[A-Za-z0-9+/]{43}=$/;

export function innerPolicy(hashes: readonly string[], wasm = false): string {
  if (!hashes.length || !hashes.every((h) => HASH.test(h))) throw new Error("Bad script hash");
  const scripts = [...new Set(hashes)].map((h) => `'sha256-${h}'`);
  if (wasm) scripts.push("'wasm-unsafe-eval'");
  return [
    "default-src 'none'",
    `script-src ${scripts.join(" ")}`,
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "media-src data: blob:",
    "font-src data:",
    "connect-src 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "manifest-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

/** The response policy of a document whose scripts have these base64 SHA-256 hashes. */
export function framePolicy(hashes: readonly string[], options: PolicyOptions = {}): string {
  const who = ancestors(options.ancestor).join(" ") || "'self'";
  return `sandbox ${SANDBOX}; ${innerPolicy(hashes, options.wasm)}; frame-ancestors ${who}`;
}

/** Reads back a policy made by `framePolicy`. Anything else is refused. */
export function readPolicy(csp: string): { hashes: string[]; options: PolicyOptions } {
  const m = /^sandbox allow-scripts; default-src 'none'; script-src ([^;]+);.*; frame-ancestors ([^;]+)$/.exec(csp);
  if (m) {
    const sources = m[1]!.split(" ");
    const wasm = sources.at(-1) === "'wasm-unsafe-eval'";
    if (wasm) sources.pop();
    const hashes = sources.map((s) => /^'sha256-([^']+)'$/.exec(s)?.[1] ?? "");
    const who = m[2]!;
    const options: PolicyOptions = {
      ...(who === "'self'" ? {} : { ancestor: who === "*" ? "*" : who.split(" ") }),
      ...(wasm ? { wasm } : {}),
    };
    try {
      if (framePolicy(hashes, options) === csp) return { hashes, options };
    } catch {
      // Reported below.
    }
  }
  throw new Error("This is not the policy of an isolated frame");
}

export function headersFor(hashes: readonly string[], options: PolicyOptions, cache: string): Record<string, string> {
  return {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": framePolicy(hashes, options),
    "cache-control": cache,
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-dns-prefetch-control": "off",
    "cross-origin-resource-policy": ancestors(options.ancestor).length ? "cross-origin" : "same-origin",
    "permissions-policy": PERMISSIONS,
  };
}

export const PERMISSIONS =
  "camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=(), payment=(), usb=(), display-capture=(), fullscreen=()";

/** Where a frame origin serves its offline cache. */
export const CACHE_PATH = "/__patchwork/cache";

export function cachePath(path: string = CACHE_PATH): string {
  if (!/^(\/[\w.-]+)+$/.test(path) || path.includes("..")) throw new Error(`Bad cache path: ${path}`);
  return path;
}

/** How every frame document begins. */
const HEAD = '<!doctype html><html><head><meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="';

const HEAD_END = `">
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>`;
const BODY = '\n</head><body><div id="root"></div>\n';
const END = "\n</body></html>";

// Built in parts, because this code is itself inlined in the cache page.
const OPEN = ["<", "script>"].join("");
const COMMENT = ["<", "!--"].join("");

/** Lays out a frame document. The last script runs after the body exists. */
export function layout(policy: string, css: string, scripts: readonly string[]): string {
  const tags = scripts.map((s) => `${OPEN}${s}</script>`);
  const boot = tags.pop();
  return `${HEAD}${policy}${HEAD_END}${css}</style>\n${tags.join("\n")}${BODY}${boot}${END}`;
}

/** The scripts of a document made by `layout`, or null for any other markup. */
export function scriptsOf(html: string, policy: string): string[] | null {
  const start = `${HEAD}${policy}${HEAD_END}`;
  if (!html.startsWith(start) || !html.endsWith(END)) return null;
  const styled = /<\/style/i.exec(html.slice(start.length));
  if (!styled) return null;
  const css = html.slice(start.length, start.length + styled.index);
  const rest = html.slice(start.length + css.length + "</style>\n".length);
  const scripts: string[] = [];
  let at = 0;
  for (;;) {
    if (!rest.startsWith(OPEN, at)) return null;
    const close = /<\/script/i.exec(rest.slice(at));
    if (!close) return null;
    const js = rest.slice(at + 8, at + close.index);
    if (js.includes(COMMENT)) return null;
    scripts.push(js);
    at += close.index + 9;
    if (rest.startsWith(BODY, at)) {
      at += BODY.length;
      if (!rest.startsWith(OPEN, at)) return null;
      const last = /<\/script/i.exec(rest.slice(at));
      if (!last) return null;
      const boot = rest.slice(at + 8, at + last.index);
      if (boot.includes(COMMENT)) return null;
      scripts.push(boot);
      break;
    }
    if (rest[at] !== "\n") return null;
    at++;
  }
  return layout(policy, css, scripts) === html ? scripts : null;
}
