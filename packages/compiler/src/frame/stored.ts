/** Checks and keeps public frames in Cache Storage on their own origin. */

import { cacheError, FrameCacheError, headersFor, IMMUTABLE, type Policy, readPolicy, scriptsOf } from "./shared.js";

export interface StoredFrame {
  src: string;
  bytes: number;
}

const SIZE = "x-patchwork-bytes";

async function sha(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return btoa(String.fromCharCode(...digest));
}

const refused = (message: string) => new FrameCacheError("refused", message);

function policyOf(csp: string): Policy {
  try {
    return readPolicy(csp);
  } catch (e) {
    throw cacheError(e);
  }
}

/** Refuses anything but an intact frame document whose own policy matches. */
export async function checkFrame(html: string, csp: string): Promise<void> {
  const policy = policyOf(csp);
  const scripts = scriptsOf(html, policy);
  if (!scripts) throw refused("This is not a frame document");
  const allowed = new Set(policy.hashes);
  for (const js of scripts) {
    if (!allowed.has(await sha(js))) throw refused("The frame does not match its policy");
  }
}

export function frameStore(
  cache: Cache,
  get: (url: string, init: RequestInit) => Promise<Response>,
  base: string,
  maxBytes: number,
  totalBytes = Infinity,
) {
  const key = (src: unknown): string => {
    let url: URL;
    try {
      url = new URL(String(src), base);
    } catch {
      throw refused("This is not a frame address");
    }
    if (url.origin !== new URL(base).origin) throw refused("This frame is not served from an allowed origin");
    url.hash = "";
    return url.href;
  };
  const size = (res: Response) => Number(res.headers.get(SIZE)) || 0;
  const large = () => new FrameCacheError("too-large", "The frame is too large to store");

  const list = async (): Promise<StoredFrame[]> => {
    const out: StoredFrame[] = [];
    for (const req of await cache.keys()) {
      const held = await cache.match(req);
      if (held) out.push({ src: req.url, bytes: size(held) });
    }
    return out;
  };

  // Writes take turns, so two saves can't pass the total together.
  let turn: Promise<unknown> = Promise.resolve();
  const serially = <T>(work: () => Promise<T>): Promise<T> => {
    const out = turn.then(work);
    turn = out.catch(() => undefined);
    return out;
  };

  return {
    list,
    async save(src: unknown, signal?: AbortSignal): Promise<StoredFrame> {
      const at = key(src);
      const held = await cache.match(at);
      if (held) return { src: at, bytes: size(held) };
      let res: Response;
      try {
        res = await get(at, { credentials: "omit", redirect: "error", signal });
      } catch (e) {
        throw cacheError(e, "unreachable");
      }
      const said = `The frame answered ${res.status}`;
      if (res.status === 404 || res.status === 410) throw new FrameCacheError("missing", said);
      if (res.status >= 500 || res.status === 429) throw new FrameCacheError("unreachable", said);
      if (res.status !== 200) throw refused(said);
      const control = (res.headers.get("cache-control") ?? "").toLowerCase().split(/\s*,\s*/);
      if (
        !control.includes("public") ||
        !control.includes("immutable") ||
        control.some((c) => /^(private|no-store|no-cache)/.test(c))
      ) {
        throw refused("Only public, immutable frames can be stored");
      }
      if (!/^text\/html\b/i.test(res.headers.get("content-type") ?? "")) throw refused("This is not a frame document");
      const csp = res.headers.get("content-security-policy") ?? "";
      const { hashes, options, format } = policyOf(csp);
      if (Number(res.headers.get("content-length")) > maxBytes) throw large();
      let body: ArrayBuffer;
      try {
        body = await res.arrayBuffer();
      } catch (e) {
        throw cacheError(e, "unreachable");
      }
      if (body.byteLength > maxBytes) throw large();
      await checkFrame(new TextDecoder().decode(body), csp);
      const headers = { ...headersFor(hashes, options, IMMUTABLE, format), [SIZE]: String(body.byteLength) };
      return serially(async () => {
        const used = (await list()).reduce((n, f) => (f.src === at ? n : n + f.bytes), 0);
        if (used + body.byteLength > totalBytes) throw new FrameCacheError("quota", "The frame cache is full");
        if (signal?.aborted) throw new FrameCacheError("unreachable", "Saving the frame took too long");
        try {
          await cache.put(at, new Response(body, { headers }));
        } catch (e) {
          throw cacheError(e);
        }
        return { src: at, bytes: body.byteLength };
      });
    },
    async read(src: unknown): Promise<string> {
      const held = await cache.match(key(src));
      if (!held) throw new FrameCacheError("missing", "This frame is not stored on this device");
      const html = await held.text();
      await checkFrame(html, held.headers.get("content-security-policy") ?? "");
      return html;
    },
    async remove(src: unknown): Promise<void> {
      await cache.delete(key(src));
    },
    /** Removes every frame not in `keep` and returns those left. */
    async prune(keep: unknown): Promise<StoredFrame[]> {
      if (!Array.isArray(keep)) throw refused("prune takes a list of addresses");
      const kept = new Set(keep.map(key));
      return serially(async () => {
        const left: StoredFrame[] = [];
        for (const f of await list()) {
          if (kept.has(f.src)) left.push(f);
          else await cache.delete(f.src);
        }
        return left;
      });
    },
  };
}
