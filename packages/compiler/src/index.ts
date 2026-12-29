/**
 * Patchwork compiles widget source, mounts it in a sandboxed iframe,
 * and forwards its service calls to a handler the host supplies.
 *
 * @example
 * ```typescript
 *  * const compiler = await createCompiler({
 *   call: (namespace, operation, args) => services(namespace, operation, args),
 * });
 * const widget = await compiler.compile(source, { services: ['store'] });
 * const mounted = await compiler.mount(widget, { target: element });
 * mounted.unmount();
 * ```
 */

// Core compiler
export { createCompiler } from "./compiler.js";

// Schemas (Zod validation)
export {
  // Schemas
  PlatformSchema,
  EsbuildConfigSchema,
  ImageConfigSchema,
  InputSpecSchema,
  ManifestSchema,
  CompileOptionsSchema,
  MountModeSchema,
  MountOptionsSchema,
  // Parsers
  parseImageConfig,
  safeParseImageConfig,
  parseManifest,
  safeParseManifest,
  // Defaults
  DEFAULT_IMAGE_CONFIG,
  DEFAULT_CLI_IMAGE_CONFIG,
} from "./schemas.js";

// Types
export type {
  // Core types
  Platform,
  Manifest,
  InputSpec,
  Checker,
  Diagnostic,
  CompileOptions,
  CompiledWidget,
  MountMode,
  MountOptions,
  MountedWidget,
  Compiler,
  CompilerOptions,
  // Image types
  ImageConfig,
  ImageMountFn,
  LoadedImage,
  // Service types
  ServiceCall,
  Proxy,
  BridgeMessage,
  BridgeMessageType,
  ServiceCallPayload,
  ServiceResultPayload,
  // Telemetry types
  WidgetCallMeta,
  WidgetRuntimeEvent,
  WidgetTelemetryHook,
} from "./types.js";

// Images
export {
  // Registry
  ImageRegistry,
  getImageRegistry,
  createImageRegistry,
  // Loader
  loadImage,
  loadImageDoc,
  parseImageSpec,
  fetchPackageJson,
  fetchPackageFile,
} from "./images/index.js";

// Transforms
export {
  cdnTransformPlugin,
  generateImportMap,
  // CDN utilities (shared with Vite plugins)
  toEsmShUrl,
  parseImportPath,
  isBareImport,
  parsePackageSpec,
  setCdnBaseUrl,
  getCdnBaseUrl,
  matchAlias,
  getCommonExports,
} from "./transforms/cdn.js";
export { DEFAULT_CDN_BASE, formatUnresolvedDependencyError } from "./cdn-config.js";
export type { CdnTransformOptions } from "./transforms/cdn.js";
export { vfsPlugin } from "./transforms/vfs.js";
export type { VFSPluginOptions } from "./transforms/vfs.js";

// Multi-file projects
export {
  createProjectFromFiles,
  createSingleFileProject,
  resolveEntry,
  detectMainFile,
} from "./vfs/project.js";
export type { VirtualFile, VirtualProject } from "./vfs/types.js";

// Lower-level mount and bridge helpers
export * from "./mount/index.js";
