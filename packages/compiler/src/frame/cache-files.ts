/** The two files a frame origin serves to keep frames for offline use. */

import { createHash } from "node:crypto";
import { inlineJson } from "../mount/bridge.js";
import { SHELL_SCRIPT } from "./react-runtime.generated.js";
import { type Ancestor, ancestors, cachePath, PERMISSIONS } from "./shared.js";

export interface FrameCacheFilesOptions {
  /** Host origins that may store and show frames. */
  ancestor: Ancestor;
  /** Path of the cache page. Its worker is at the same path plus `.js`. */
  path?: string;
  /** Largest document stored. Default 4 MiB. */
  maxBytes?: number;
  /** Most one host may store. Default 64 MiB. */
  totalBytes?: number;
  /** Asks the browser to keep stored frames. Browsers may decline. */
  persist?: boolean;
}

export interface FrameFile {
  body: string;
  headers: Record<string, string>;
}

// Answers when the cache page is gone and can't be fetched, so the host fails at once.
const LOST = `<script>parent.postMessage({type:'cache-error',code:'unreachable',error:'The frame cache is out of reach'},'*')</script>`;

/**
 * Returns each file by its path. Serve them from a frame origin of its own,
 * which should serve nothing else that runs outside a sandbox.
 */
export function frameCacheFiles(o: FrameCacheFilesOptions): Record<string, FrameFile> {
  const who = ancestors(o.ancestor);
  if (!who.length || who.includes("*")) throw new Error("A frame cache needs named host origins");
  const path = cachePath(o.path);
  const worker = `${path}.js`;
  const config = inlineJson({
    ancestors: who,
    worker,
    maxBytes: o.maxBytes ?? 4 * 1024 * 1024,
    totalBytes: o.totalBytes ?? 64 * 1024 * 1024,
    persist: o.persist === true,
  });
  const body = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}iframe{display:block;border:0;width:100%;height:100%}</style>
</head><body><script>var SHELL=${config};${SHELL_SCRIPT}</script></body></html>`;
  // A stored frame inherits this policy and narrows it with its own.
  const csp = [
    "default-src 'none'",
    "script-src 'unsafe-inline' 'wasm-unsafe-eval'",
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "media-src data: blob:",
    "font-src data:",
    "connect-src 'self'",
    "worker-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${who.join(" ")}`,
  ].join("; ");
  const name = JSON.stringify(`patchwork-shell ${path} ${createHash("sha256").update(csp).update(body).digest("hex").slice(0, 16)}`);
  const prefix = JSON.stringify(`patchwork-shell ${path} `);
  const at = JSON.stringify(path);
  const script = `const NAME=${name},AT=${at},LOST=${JSON.stringify(LOST)},LOST_CSP=${JSON.stringify(`default-src 'none'; script-src 'unsafe-inline'; frame-ancestors ${who.join(" ")}`)};
const keep=async()=>{
const c=await caches.open(NAME);
const held=await c.match(AT);
if(held)return held;
const r=await fetch(AT,{credentials:'omit',redirect:'error',cache:'reload'});
if(r.status!==200)throw new Error('The cache page answered '+r.status);
await c.put(AT,r.clone());
return r;
};
self.addEventListener('install',(e)=>e.waitUntil(keep().then(()=>self.skipWaiting())));
self.addEventListener('activate',(e)=>e.waitUntil((async()=>{
for(const k of await caches.keys())if(k.startsWith(${prefix})&&k!==NAME)await caches.delete(k);
})()));
self.addEventListener('message',(e)=>{
const port=e.ports[0];
if(e.data!=='keep'||!port)return;
e.waitUntil(keep().then(()=>port.postMessage({}),(err)=>port.postMessage({error:String(err&&err.message||err),name:err&&err.name})));
});
self.addEventListener('fetch',(e)=>{
const u=new URL(e.request.url);
if(e.request.method!=='GET'||u.origin!==location.origin||u.pathname!==AT)return;
e.respondWith(keep().catch(()=>new Response(LOST,{status:503,headers:{'content-type':'text/html','content-security-policy':LOST_CSP}})));
});`;
  const common = { "cache-control": "no-cache", "x-content-type-options": "nosniff" };
  return {
    [path]: {
      body,
      headers: {
        ...common,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": csp,
        "referrer-policy": "no-referrer",
        "permissions-policy": PERMISSIONS,
      },
    },
    [worker]: { body: script, headers: { ...common, "content-type": "text/javascript; charset=utf-8" } },
  };
}
