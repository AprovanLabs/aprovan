import * as esbuild from "esbuild-wasm";
import { setCdnBaseUrl as setImageCdnBaseUrl } from "./images/loader.js";
import { reactImage } from "./images/react.js";
import { getImageRegistry } from "./images/registry.js";
import { createHttpProxy } from "./mount/bridge.js";
import { mountEmbedded } from "./mount/embedded.js";
import { mountIframe } from "./mount/iframe.js";
import type { NetworkPolicy } from "./mount/network-policy.js";
import { callAsProxy, limitToServices } from "./mount/service-call.js";
import {
  setCdnBaseUrl as setTransformCdnBaseUrl,
  cdnTransformPlugin,
  ALIAS_MODULE_NAMESPACE,
} from "./transforms/cdn.js";
import { vfsPlugin } from "./transforms/vfs.js";
import { createSingleFileProject } from "./vfs/project.js";
import type {
  Compiler,
  CompilerOptions,
  CompileOptions,
  CompiledWidget,
  Diagnostic,
  LoadedImage,
  Manifest,
  MountedWidget,
  MountOptions,
  Proxy,
  ServiceCall,
  WidgetCallMeta,
  WidgetTelemetryHook,
} from "./types.js";
import type { VirtualProject } from "./vfs/types.js";

/** Format typecheck diagnostics into the message body of a thrown Error. */
export function formatTypeDiagnostics(diagnostics: Diagnostic[]): string {
  return diagnostics
    .map((d) => `${d.file}:${d.line}:${d.column}: ${d.message}`)
    .join("\n");
}

/**
 * Run the injected checker when both `typescript` and `checker` are set.
 * Error-severity findings abort the compile; warnings are ignored for now.
 */
export async function runTypecheck(
  project: VirtualProject,
  options: Pick<CompileOptions, "typescript" | "checker">,
): Promise<void> {
  if (!options.typescript || !options.checker) return;
  const diagnostics = await options.checker.check(project, project.entry);
  const errors = diagnostics.filter((d) => d.severity === "error");
  if (errors.length > 0) {
    throw new Error(formatTypeDiagnostics(errors));
  }
}

// Track esbuild initialization
let esbuildInitialized = false;
let esbuildInitPromise: Promise<void> | null = null;

// Pin the wasm binary to the installed host version. An unpinned URL lets
// unpkg serve a newer "latest" binary than the host JS, which crashes the
// esbuild service with "Host version does not match binary version" and makes
// esbuild.build() hang forever (widgets stuck on "Rendering preview...").
const DEFAULT_ESBUILD_WASM_URL = `https://unpkg.com/esbuild-wasm@${esbuild.version}/esbuild.wasm`;

/**
 * Initialize esbuild-wasm (must be called before using esbuild)
 * @param urlOverrides - Optional URL overrides for bundled assets
 */
async function initEsbuild(
  urlOverrides?: Record<string, string>,
): Promise<void> {
  if (esbuildInitialized) return;
  if (esbuildInitPromise) return esbuildInitPromise;

  const wasmUrl =
    urlOverrides?.["esbuild-wasm/esbuild.wasm"] || DEFAULT_ESBUILD_WASM_URL;

  esbuildInitPromise = (async () => {
    try {
      try {
        await esbuild.initialize({ wasmURL: wasmUrl });
      } catch (error) {
        // The Node build of esbuild-wasm rejects wasmURL and loads its own copy.
        if (!(error instanceof Error && error.message.includes("only works in the browser"))) throw error;
        await esbuild.initialize({});
      }
      esbuildInitialized = true;
    } catch (error) {
      // If already initialized (e.g., HMR or multiple compiler instances)
      if (error instanceof Error && error.message.includes("initialize")) {
        esbuildInitialized = true;
      } else {
        throw error;
      }
    }
  })();

  return esbuildInitPromise;
}

const MIN_ES_TARGET = 2022;

/**
 * Upgrade es20xx targets below es2022 so top-level await always compiles.
 * Non-es targets (node20, esnext, ...) pass through untouched.
 */
function floorTarget(target: string): string {
  const match = /^es(\d{4})$/i.exec(target);
  if (match && Number(match[1]) < MIN_ES_TARGET) {
    return `es${MIN_ES_TARGET}`;
  }
  return target;
}

/**
 * The available names closest to one that does not exist.
 *
 * Prefix and substring matches first — a wrong component name is usually the
 * right family under a wrong noun (`Spinner` → `Skeleton`/`Slider` is weak,
 * but `TableHeaderCell` → `TableHead` is exact), and case-insensitive
 * containment catches those without an edit-distance table. Falls back to a
 * shared-prefix ranking so there is always something to try.
 */
function nearestNames(missing: string, available: readonly string[], limit = 4): string[] {
  const needle = missing.toLowerCase();
  const scored = available
    .map((name) => {
      const candidate = name.toLowerCase();
      if (candidate === needle) return { name, score: 0 };
      if (candidate.startsWith(needle) || needle.startsWith(candidate)) return { name, score: 1 };
      if (candidate.includes(needle) || needle.includes(candidate)) return { name, score: 2 };
      let shared = 0;
      while (shared < candidate.length && candidate[shared] === needle[shared]) shared += 1;
      return { name, score: shared >= 3 ? 3 : Number.POSITIVE_INFINITY };
    })
    .filter((entry) => Number.isFinite(entry.score))
    .sort((a, b) => a.score - b.score || a.name.length - b.name.length);
  return scored.slice(0, limit).map((entry) => entry.name);
}

/**
 * Generate a content hash for caching
 */
function hashContent(content: string): string {
  // Use Web Crypto API for browser compatibility
  const encoder = new TextEncoder();
  const data = encoder.encode(content);
  // Simple hash for cache key (not cryptographic)
  let hash = 0;
  for (let i = 0; i < data.length; i++) {
    hash = ((hash << 5) - hash + (data[i] ?? 0)) | 0;
  }
  return Math.abs(hash).toString(16).padStart(8, "0");
}

/** Report each call to the telemetry hook. */
function observeCalls(proxy: Proxy, hook?: WidgetTelemetryHook): Proxy {
  if (!hook) return proxy;
  return {
    async call(namespace, procedure, args, meta?: WidgetCallMeta) {
      const startedAt = Date.now();
      const emit = (ok: boolean, error?: string) =>
        hook({
          kind: "service-call",
          at: new Date(startedAt).toISOString(),
          ...(meta ?? {}),
          namespace,
          procedure,
          durationMs: Date.now() - startedAt,
          ok,
          ...(error ? { error } : {}),
        });
      try {
        const result = await proxy.call(namespace, procedure, args, meta);
        emit(true);
        return result;
      } catch (error) {
        emit(false, error instanceof Error ? error.message : String(error));
        throw error;
      }
    },
  };
}

const NO_SERVICES: Proxy = {
  async call(namespace, operation) {
    throw new Error(`No service handler for ${namespace}.${operation}; pass \`call\` to the host`);
  },
};

/**
 * Create a compiler instance
 */
export async function createCompiler(
  options: CompilerOptions = {},
): Promise<Compiler> {
  // Initialize esbuild-wasm
  await initEsbuild(options.urlOverrides);

  const { image: imageSpec, proxyUrl, cdnBaseUrl, widgetCdnBaseUrl } = options;
  if (options.call && proxyUrl !== undefined) {
    throw new Error("createCompiler: pass either `call` or `proxyUrl`, not both");
  }

  // Set CDN base URLs (can be different for image loading vs widget imports)
  if (cdnBaseUrl) {
    setImageCdnBaseUrl(cdnBaseUrl);
  }
  // Widget imports use widgetCdnBaseUrl if provided, otherwise fall back to cdnBaseUrl or default
  if (widgetCdnBaseUrl) {
    setTransformCdnBaseUrl(widgetCdnBaseUrl);
  } else if (cdnBaseUrl) {
    setTransformCdnBaseUrl(cdnBaseUrl);
  }

  const registry = getImageRegistry();

  const defaultImage = imageSpec ? undefined : reactImage();
  if (imageSpec) await registry.preload(imageSpec);

  const fallback =
    proxyUrl === undefined
      ? NO_SERVICES
      : createHttpProxy(proxyUrl, options.proxyFetch, {
          hook: options.telemetry,
          sessionId: options.telemetrySessionId,
        });

  return new PatchworkCompiler(
    fallback,
    options.call,
    registry,
    imageSpec ?? defaultImage!.name,
    defaultImage,
    options.network ?? (proxyUrl === undefined ? [] : "*"),
    options.telemetry,
  );
}

/**
 * Patchwork compiler implementation
 */
class PatchworkCompiler implements Compiler {
  private fallback: Proxy;
  private defaultCall?: ServiceCall;
  private registry: ReturnType<typeof getImageRegistry>;
  private imageSpec: string;
  private defaultImage?: LoadedImage;
  private network: NetworkPolicy;
  private telemetry?: WidgetTelemetryHook;
  /** The exact handle behind each live mount, replaced on reload. */
  private live = new WeakMap<MountedWidget, { inner: MountedWidget; options: MountOptions }>();

  constructor(
    fallback: Proxy,
    defaultCall: ServiceCall | undefined,
    registry: ReturnType<typeof getImageRegistry>,
    imageSpec: string,
    defaultImage: LoadedImage | undefined,
    network: NetworkPolicy,
    telemetry?: WidgetTelemetryHook,
  ) {
    this.fallback = fallback;
    this.defaultCall = defaultCall;
    this.registry = registry;
    this.imageSpec = imageSpec;
    this.defaultImage = defaultImage;
    this.network = network;
    this.telemetry = telemetry;
  }

  /**
   * Pre-load an image package
   */
  async preloadImage(spec: string): Promise<void> {
    await this.registry.preload(spec);
  }

  /**
   * Check if an image is loaded
   */
  isImageLoaded(spec: string): boolean {
    return this.imageFor(spec) !== null;
  }

  /**
   * Get a loaded image (manifest config, runtime prompt, …)
   */
  getImage(spec: string): LoadedImage | undefined {
    return this.imageFor(spec) ?? undefined;
  }

  private imageFor(spec: string): LoadedImage | null {
    if (this.defaultImage && spec === this.defaultImage.name) return this.defaultImage;
    return this.registry.get(spec) || null;
  }

  private withDefaults(manifest: Partial<Manifest> = {}): Manifest {
    return {
      name: "widget",
      version: "0.0.0",
      platform: this.imageFor(manifest.image ?? this.imageSpec)?.config.platform ?? "browser",
      image: this.imageSpec,
      ...Object.fromEntries(Object.entries(manifest).filter(([, v]) => v !== undefined)),
    };
  }

  /**
   * Handlers receive calls only for declared namespaces. The older `proxyUrl`
   * transport leaves that decision entirely to the server behind it.
   */
  private proxyFor(widget: CompiledWidget, call = this.defaultCall): Proxy {
    if (!call) return this.fallback;
    return observeCalls(limitToServices(callAsProxy(call), widget.manifest.services ?? []), this.telemetry);
  }

  /**
   * Compile widget source to ESM
   */
  async compile(
    source: string | VirtualProject,
    manifest?: Partial<Manifest>,
    options: CompileOptions = {},
  ): Promise<CompiledWidget> {
    try {
      return await this.buildWidget(source, this.withDefaults(manifest), options);
    } catch (error) {
      // Record failed compiles so hosts see them alongside runtime events.
      this.telemetry?.({
        kind: "error",
        at: new Date().toISOString(),
        level: "error",
        ...(options.sourcePath ? { path: options.sourcePath } : {}),
        message: `Compile failed: ${error instanceof Error ? error.message : String(error)}`,
        ...(error instanceof Error && error.stack ? { stack: error.stack } : {}),
      });
      throw error;
    }
  }

  private async buildWidget(
    source: string | VirtualProject,
    manifest: Manifest,
    options: CompileOptions = {},
  ): Promise<CompiledWidget> {
    // Normalize input to VirtualProject (entry defined by project, defaults to main.tsx)
    const project =
      typeof source === "string" ? createSingleFileProject(source) : source;

    // Typecheck before bundling when a checker is injected and the flag is on.
    // Failures throw into compile()'s catch, which emits the existing
    // `Compile failed:` telemetry shape.
    await runTypecheck(project, options);

    // Infer loader from entry file extension
    const entryExt = project.entry.split(".").pop();
    const loader = entryExt === "ts" || entryExt === "tsx" ? "tsx" : "jsx";

    // Get image from registry based on manifest
    const image = this.imageFor(manifest.image);

    // Get config from image (with proper typing)
    const esbuildConfig = image?.config.esbuild || {};
    const frameworkConfig = image?.config.framework || {};

    // Floor the target at es2022 so top-level await compiles; older published
    // image configs still pin es2020.
    const target = floorTarget(esbuildConfig.target || "es2022");
    const format = esbuildConfig.format || "esm";
    const jsx = esbuildConfig.jsx ?? "automatic";

    // Collect all packages (image deps + manifest packages)
    const packages: Record<string, string> = {
      ...(image?.dependencies || {}),
      ...(manifest.packages || {}),
    };

    const globals = frameworkConfig.globals || {};

    // Get dependency version overrides from image config (e.g., { react: '18' })
    const deps = frameworkConfig.deps || {};

    // Get import path aliases from image config (e.g., { '@/components/ui/*': '@packagedcn/react' })
    const aliases = image?.config.aliases || {};

    // What those alias targets actually export, so an unknown component name
    // fails here with a file and line instead of in the browser at link time.
    const aliasExports = image?.config.aliasExports || {};

    // Get entry file content
    const entryFile = project.files.get(project.entry);
    if (!entryFile) {
      throw new Error(`Entry file not found: ${project.entry}`);
    }

    // Build with esbuild using image-provided configuration
    const result = await this.withAliasHints(aliasExports, () => esbuild.build({
      stdin: {
        contents: entryFile.content,
        loader,
        sourcefile: project.entry,
      },
      bundle: true,
      format,
      target,
      platform: manifest.platform === "cli" ? "node" : "browser",
      jsx,
      ...(esbuildConfig.jsxFactory
        ? { jsxFactory: esbuildConfig.jsxFactory }
        : {}),
      ...(esbuildConfig.jsxFragment
        ? { jsxFragment: esbuildConfig.jsxFragment }
        : {}),
      write: false,
      sourcemap: "inline",
      plugins: [
        vfsPlugin(project, { aliases }),
        cdnTransformPlugin({
          packages,
          globals,
          deps,
          aliases,
          aliasExports,
        }),
      ],
    }));

    const code = result.outputFiles?.[0]?.text || "";
    const hash = hashContent(code);

    return {
      code,
      hash,
      manifest,
    };
  }

  /**
   * Turn esbuild's "No matching export" into advice.
   *
   * esbuild says what is wrong and where, which is most of the job. What it
   * cannot know is that the module in question is an image's fixed component
   * inventory, so the fix is never "install it" — it is "use a different
   * component, or write the markup by hand". Whoever reads this next is
   * usually a model iterating on its own widget, and the nearest valid names
   * are the difference between a fix and another guess.
   */
  private async withAliasHints<T>(
    aliasExports: Record<string, string[]>,
    build: () => Promise<T>,
  ): Promise<T> {
    try {
      return await build();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const missing = [
        ...message.matchAll(
          new RegExp(
            `No matching export in "${ALIAS_MODULE_NAMESPACE}:([^"]+)" for import "([^"]+)"`,
            "g",
          ),
        ),
      ];
      if (missing.length === 0) throw error;

      const hints = missing.map(([, pkg, name]) => {
        const available = aliasExports[pkg ?? ""] ?? [];
        const near = nearestNames(name ?? "", available);
        return (
          `"${name}" is not one of the ${available.length} components this image provides` +
          (near.length > 0 ? `. Closest available: ${near.join(", ")}` : "") +
          `. There is no way to add one — use an available component or plain markup.`
        );
      });
      throw new Error(`${message}\n\n${hints.join("\n")}`);
    }
  }

  /**
   * Mount a compiled widget to the DOM
   */
  async mount(
    widget: CompiledWidget,
    options: MountOptions,
  ): Promise<MountedWidget> {
    let inner: MountedWidget;
    try {
      inner = await this.attach(widget, options);
    } catch (error) {
      // Mount is where a CDN module that compiled fine fails to link.
      this.telemetry?.({
        kind: "error",
        at: new Date().toISOString(),
        level: "error",
        ...(options.sourcePath ? { path: options.sourcePath } : {}),
        message: `Mount failed: ${error instanceof Error ? error.message : String(error)}`,
        ...(error instanceof Error && error.stack ? { stack: error.stack } : {}),
      });
      throw error;
    }
    // One stable handle for the host, even after a reload replaces the frame.
    const handle: MountedWidget = { ...inner, unmount: () => this.live.get(handle)?.inner.unmount() };
    this.live.set(handle, { inner, options });
    return handle;
  }

  private attach(widget: CompiledWidget, options: MountOptions): Promise<MountedWidget> {
    const image = this.imageFor(widget.manifest.image);
    const proxy = this.proxyFor(widget, options.call);
    return (options.mode ?? "iframe") === "iframe"
      ? mountIframe(widget, { ...options, network: options.network ?? this.network }, image, proxy, this.telemetry)
      : mountEmbedded(widget, options, image, proxy);
  }

  /**
   * Unmount a mounted widget
   */
  unmount(mounted: MountedWidget): void {
    mounted.unmount();
  }

  /**
   * Recompile and remount a widget with its original options and, unless a
   * new one is given, its original manifest.
   */
  async reload(
    mounted: MountedWidget,
    source: string | VirtualProject,
    manifest?: Partial<Manifest>,
  ): Promise<void> {
    const entry = this.live.get(mounted);
    if (!entry) throw new Error("reload: this widget was not mounted by this compiler");
    const widget = await this.compile(source, manifest ?? mounted.widget.manifest);
    entry.inner.unmount();
    entry.inner = await this.attach(widget, entry.options);
    Object.assign(mounted, { ...entry.inner, unmount: mounted.unmount });
  }
}
