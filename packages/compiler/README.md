# Patchwork

Patchwork compiles a widget from source, mounts it in a sandboxed iframe, and forwards the widget's service calls to one function the host supplies: `call(namespace, operation, args)`.

The package knows nothing about the host. The host decides which services exist, who may call them, and where the credentials live.

## Use

Import `createCompiler` from this package.

```ts
const compiler = await createCompiler({
  // widget: await tools.store.get({ key: "count" })
  call: async (namespace, operation, args) => {
    if (namespace === "store" && operation === "get") return load(args.key);
    throw new Error(`Unknown operation ${namespace}.${operation}`);
  },
});

const widget = await compiler.compile(source, { name: "counter", services: ["store"] });
const mounted = await compiler.mount(widget, {
  target: document.getElementById("view")!,
  inputs: { title: "Counter" },
});

await compiler.reload(mounted, nextSource);
mounted.unmount();
```

### Compile

`compiler.compile(source, manifest?)` turns TSX, JSX, or JS into one ES module. The source is a string or a `VirtualProject` from `createProjectFromFiles`. Every manifest field is optional. The result, `{ code, hash, manifest }`, is plain data and can be cached.

React is available by default. Pass `createCompiler({ image })` with the name of an image package, such as the shadcn image, to add components, styles, and aliases. `cdnBaseUrl` sets where images load from and `widgetCdnBaseUrl` where widget imports load from. Both default to `https://esm.sh`.

In the browser, esbuild loads its WebAssembly from unpkg. Serve it yourself with `urlOverrides: { "esbuild-wasm/esbuild.wasm": "/esbuild.wasm" }`. `compile` also runs in Node.

### Mount

`compiler.mount(widget, { target, inputs?, call? })` creates an iframe with `sandbox="allow-scripts"`. The default export renders as a React component and receives `inputs` as props. A module may export `mount(root, inputs)` instead. The iframe grows to fit its content.

`mount` resolves once the first render is committed. It rejects and removes the iframe if the module fails to load, exports no component, or throws during the first render or its layout effects. Later errors reach `telemetry`.

Pass `sandbox: ["allow-scripts", "allow-forms"]` if the widget submits `<form>` elements. `mode: "embedded"` renders into the host page and is only for trusted code.

To change `inputs`, mount again or reload with new source.

### Call

Inside the widget, `tools.<namespace>.<operation>(args)` reaches the host as `call(namespace, operation, args)`. Nested paths join with dots: `tools.github.repos.list()` sends the operation `repos.list`.

- `args` is one object. It defaults to `{}`, and any other shape is refused.
- Only namespaces listed in the manifest's `services` reach `call`. The manifest is written by the host, so put grants there. A dotted entry grants the whole namespace; limit operations in `call`.
- Treat every argument as untrusted. Throwing or rejecting sends the error message to the widget.
- `call` on `mount` overrides `call` on `createCompiler`, so each widget can have its own handler.
- A call times out in the widget after 30 seconds. Results must be structured-cloneable.

### Optional hooks

- `telemetry(event)` on `createCompiler` observes logs, errors, and calls.
- `guestScript` on `mount` runs trusted source inside the iframe before the widget, for example to wrap part of `window.tools`.
- `proxyUrl` answers calls with `POST <proxyUrl>/<namespace>/<operation>` and body `{ args }` when you have no `call`. The server there is responsible for refusing calls.

### Network

The sandbox blocks network access by default. It still loads scripts from the CDN and from the image's own module URLs, and still shows `data:` and `blob:` media. List the origins a widget may reach:

```ts
await createCompiler({ network: ["https://api.example.com"] });
await compiler.mount(widget, { target, network: [] }); // per widget
```

`network: "*"` turns the policy off. The shadcn image loads Tailwind separately, so add `https://cdn.tailwindcss.com` when you use it.

### Limits

The sandbox is a `srcdoc` iframe with an opaque origin. Its policy is a Content-Security-Policy. That doesn't cover every channel: a widget can still navigate its own frame, use WebRTC, or put data in a script request to the CDN. Don't pass secrets through `inputs` or call results.

## Isolated frames

For untrusted code, build the frame on the server and serve it by URL. Each frame is one self-contained document. Its scripts are pinned by hash, it has no network access, and the same inputs always give the same document, so public frames can be cached forever. The `/frame` and `/compile` entries run in Node and `/host` runs in the browser. None loads the compiler above, and `/frame` carries no React or bundler.

```ts
// Server
import { createFrameCompiler, reactRuntime } from "@aprovan/patchwork/compile";
import { frameDocument, manifestFor } from "@aprovan/patchwork/frame";

const compiler = createFrameCompiler();
const { code } = await compiler.compile(source);
const manifest = manifestFor("counter", ["store"]);
const doc = frameDocument({ code, runtime: reactRuntime(), manifest, cache: true });
// Serve doc.html with doc.headers at /f/${doc.hash}.
```

```ts
// Browser
import { mountFrame } from "@aprovan/patchwork/host";

const frame = mountFrame({ target, src: `/f/${hash}`, manifest, inputs: { n: 1 }, call, onResize, onError, onStop });
await frame.ready;
frame.update({ n: 2 }); // keeps component state
frame.unmount();
```

Set `frame-src` on the host page to the frame's origin or path, so a frame can't navigate elsewhere. A preview is the same frame built from draft code.

### Compile

`createFrameCompiler({ imports?, esbuild?, maxBytes?, cacheSize?, queue?, timeoutMs?, idleMs? })` turns one TSX module into a CommonJS body. Only listed imports resolve, and nothing is read from disk. It compiles one module at a time, caches results by content, and ends esbuild when idle. Pass the native `esbuild` module to use it in place of `esbuild-wasm`. Failures reject with a `FrameCompileError` whose `kind` is `size`, `import`, `syntax`, `busy`, or `timeout`. Any other bundler that emits a CommonJS body works too.

### Document

`frameDocument({ code, runtime, manifest, ... })` returns `{ html, headers, hash }`.

- `runtime` is a classic script, or a list run in order, that fills in `window.__patchwork` (see `FrameRuntime`). Use `reactRuntime()` from `/compile`, extend it with `[reactRuntime(), myKit]`, or bring your own.
- `imports` limits which runtime modules the code may require.
- `css` adds styles, and `inputs` fixes the first inputs in the document.
- `cache: true` serves the document as public and immutable. Use it only for public content. The default is `no-store`.
- `links: true` leaves links that point outside the frame to the runtime. Otherwise the frame blocks them.
- `wasm: true` lets the frame compile WebAssembly embedded in its code.
- `scripts` lists exact script text the content may insert and run later, for HTML pages.

### Stored frames

Later releases keep serving, storing, and hosting frames built by earlier ones. Policies and layouts are only added to `src/frame/formats.ts`, messages are only added, and `src/__tests__/fixtures` keeps a frame from each release.

### Separate origin

Serve frames from their own origin and name the host: `frameDocument({ ..., ancestor: "https://app.example.com" })`. The host passes `origin: "https://frames.example.com"` to `mountFrame`. `frameHeaders(doc.headers, { ancestor, cache })` changes these terms for a stored document. `ancestor: "*"` admits any site, which nested embeds need.

### Offline

Chromium doesn't send navigations of sandboxed iframes through service workers. To keep frames offline, serve the two files from `frameCacheFiles({ ancestor })` on a separate frame origin. They provide a small trusted page there that stores frames built with `cache: true` and shows one inside a sandboxed iframe.

```ts
import { openFrameCache, mountFrame } from "@aprovan/patchwork/host";

const cache = openFrameCache({ origin: "https://frames.example.com" });
await cache.save(src); // also list(), remove(src)
await cache.prune([src]); // removes the rest; [] clears
mountFrame({ target, src, cache, manifest, call }); // works without a connection
```

Failures reject with a `FrameCacheError` whose `code` is `missing`, `too-large`, `refused`, `quota`, or `unreachable`. `frame.ready` rejects the same way when a stored frame can't be opened. `timeoutMs` bounds each operation. `frameCacheFiles` takes `maxBytes` (4 MiB), `totalBytes` (64 MiB), and `persist`.

WebKit doesn't move focus into a stored frame from `frame.iframe.focus()` unless the person just clicked or pressed a key.

The cache page runs outside the sandbox and allows inline scripts, which the stored frame inherits and narrows. `openFrameCache` therefore refuses the host's own origin. Serve only frames from that origin. A subdomain of the app's site is the safer choice, since some browsers restrict storage in cross-site iframes.

### Limits and real-time content

`limits` on `mountFrame` overrides `messageChars` (16,384), `perSecond` (60), `pending` (8), `maxHeight` (4000), `readyMs` (10,000), and `callMs` (30,000, or `Infinity`). Content that runs every frame, such as a game, should simulate inside the frame and call the host only at the start and end. Raise `messageChars` to send a whole input log in one call and `callMs` when the host takes long to check it.

Inside the frame, calls use `tools.<namespace>.<operation>(args)`. Console output stays in the frame.

## Migrating to 0.3

`createCompiler`, `compile`, `mount`, `unmount`, `reload`, project helpers, and `proxyUrl` work as before. Code written for the older `patchwork-compiler` package or for 0.2 of this one usually only needs the new package name and version.

Behavior changes:

- A React error on the first render, or a missing default component, now rejects an iframe mount.
- Compilers created without `proxyUrl` block network access in the sandbox. Compilers that set `proxyUrl`, and direct `mountIframe` callers, keep open access unless they pass `network`.

- Omitting `mode` now mounts in the sandbox. Pass `mode: "embedded"` for the old behavior.
- Each mount uses its own compiler's handler. Before, every iframe on a page used the first one.
- A failed mount removes its iframe.
- Widgets written for 0.1 that called a bare global now call `tools.<namespace>.<operation>()`.

Removed exports:

| Removed | Use instead |
| --- | --- |
| `NATIVE_APP_NAMESPACES`, `./namespace-core` | Your host's own list. `extractNamespaces` is still exported from the root. |
| `generateNamespaceTypes`, `WorkflowTypeSpec`, `./namespace-types`, provider type-bundle helpers | Declare `tools` in your host. The `/ts` entry of the Patchwork editor accepts it as `sdkDts`. |
| `runScriptInSandbox`, `answerServiceCall` | A script runner such as the QuickJS sandbox in the Registry server. |
| `createPluginRegistry`, `PluginRegistry`, `plugins` | Wrap `call`, or pass `guestScript`. |
| `reloadIframe`, `reloadEmbedded` | `compiler.reload`. |
| `helperEsmBaseUrl` | Pass the URL as `widgetCdnBaseUrl`. |
| `ChangeRecord`, `WatchCallback`, `WatchEventType`, `ServiceCallHandler`, `GlobalInterfaceDefinition` | `ServiceCall`, or your own types. |

Version 0.3 of the Patchwork editor replaces the `plugins` prop of `WidgetPreview` with `guestScript`, and no longer knows Workspace's native namespaces in `createProjectChecker`.

## Develop

```sh
pnpm check   # typecheck, test, build
pnpm release # check, then build and try an installable tarball in release/
```

The "Patchwork release tarball" workflow builds that tarball and, when asked on `main`, attaches it to a GitHub release.

This package, the editor (`packages/editor`), and the shadcn image (`packages/images/shadcn`) have self-contained configs and depend on no other package in this repository. Copy those three directories to move Patchwork elsewhere.
