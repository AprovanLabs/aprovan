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
```

This package, the editor (`packages/editor`), and the shadcn image (`packages/images/shadcn`) have self-contained configs and depend on no other package in this repository. Copy those three directories to move Patchwork elsewhere.
