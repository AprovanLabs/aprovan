/** Checks and keeps public frames in Cache Storage on their own origin. */

import { HEAD, headersFor, IMMUTABLE, innerPolicy, readPolicy } from "./shared.js";

export interface StoredFrame {
  src: string;
  bytes: number;
}

const SIZE = "x-patchwork-bytes";

async function sha(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return btoa(String.fromCharCode(...digest));
}

/** Refuses anything but an intact frame document whose own policy matches. */
export async function checkFrame(html: string, csp: string): Promise<void> {
  const { hashes, options } = readPolicy(csp);
  const start = `${HEAD}${innerPolicy(hashes, options.wasm)}">`;
  const head = html.indexOf("</style>");
  if (!html.startsWith(start) || head < 0) throw new Error("This is not a frame document");
  const scripts = [...html.slice(head).matchAll(/<script>([\s\S]*?)<\/script>/g)];
  if (!scripts.length) throw new Error("This is not a frame document");
  const allowed = new Set(hashes);
  for (const [, js] of scripts) {
    if (!allowed.has(await sha(js!))) throw new Error("The frame does not match its policy");
  }
}

export function frameStore(
  cache: Cache,
  get: (url: string, init: RequestInit) => Promise<Response>,
  base: string,
  maxBytes: number,
) {
  const key = (src: unknown): string => {
    const url = new URL(String(src), base);
    if (url.origin !== new URL(base).origin) throw new Error("This frame is not served from an allowed origin");
    url.hash = "";
    return url.href;
  };
  const size = (res: Response) => Number(res.headers.get(SIZE)) || 0;

  return {
    async save(src: unknown): Promise<StoredFrame> {
      const at = key(src);
      const held = await cache.match(at);
      if (held) return { src: at, bytes: size(held) };
      const res = await get(at, { credentials: "omit", redirect: "error" });
      if (res.status !== 200) throw new Error(`The frame answered ${res.status}`);
      const control = (res.headers.get("cache-control") ?? "").toLowerCase().split(/\s*,\s*/);
      if (
        !control.includes("public") ||
        !control.includes("immutable") ||
        control.some((c) => /^(private|no-store|no-cache)/.test(c))
      ) {
        throw new Error("Only public, immutable frames can be stored");
      }
      if (!/^text\/html\b/i.test(res.headers.get("content-type") ?? "")) throw new Error("This is not a frame document");
      const csp = res.headers.get("content-security-policy") ?? "";
      const { hashes, options } = readPolicy(csp);
      const body = await res.arrayBuffer();
      if (body.byteLength > maxBytes) throw new Error("The frame is too large to store");
      await checkFrame(new TextDecoder().decode(body), csp);
      const headers = { ...headersFor(hashes, options, IMMUTABLE), [SIZE]: String(body.byteLength) };
      await cache.put(at, new Response(body, { headers }));
      return { src: at, bytes: body.byteLength };
    },
    async read(src: unknown): Promise<string> {
      const held = await cache.match(key(src));
      if (!held) throw new Error("This frame is not stored on this device");
      const html = await held.text();
      await checkFrame(html, held.headers.get("content-security-policy") ?? "");
      return html;
    },
    async list(): Promise<StoredFrame[]> {
      const out: StoredFrame[] = [];
      for (const req of await cache.keys()) {
        const held = await cache.match(req);
        if (held) out.push({ src: req.url, bytes: size(held) });
      }
      return out;
    },
    async remove(src: unknown): Promise<void> {
      await cache.delete(key(src));
    },
  };
}
