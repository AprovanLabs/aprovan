/**
 * Lazy provider type acquisition for the script editor.
 *
 * The dependency scan is a type-loading hint (tools-addressing D3): aliases found
 * in source are resolved through the namespace catalog's `globalAlias` map, and
 * only those canonical providers are fetched. Unknown aliases are skipped (cache
 * miss) — the editor keeps its ambient fallback rather than erroring.
 */

import { scanToolsAccess } from "@utdk/remote/tools-scan";

/** Provider `.d.ts` bundle shape served by `/catalog/types/<provider>.json`. */
export interface ProviderTypesBundle {
  /** Import specifier the bundle types (e.g. `@utdk/github`). */
  module: string;
  /** Package-relative virtual file map (`index.d.ts`, `types/….d.ts`). */
  files: Record<string, string>;
}

export interface OnDemandProviderMountOptions {
  /** Providers referenced by the source (ids / catalog paths). */
  providers: readonly string[];
  /**
   * Fetch one provider's bundle. Callers must drive this from source
   * references — never pass the full catalogue here.
   */
  fetchBundle: (provider: string) => Promise<ProviderTypesBundle | null>;
  /** Skip network for first-party / inline namespaces. */
  builtins?: {
    has(provider: string): boolean;
    getTypes?(provider: string): string | undefined;
  };
}

/**
 * Mount provider declarations for exactly the providers the source references.
 * Returns the virtual file map and the list of providers that were fetched
 * (excluding builtins), so hosts can assert the catalogue was not prefetched.
 */
export async function resolveOnDemandProviderMounts(
  options: OnDemandProviderMountOptions,
): Promise<{
  files: Record<string, string>;
  fetchedProviders: string[];
}> {
  const files: Record<string, string> = {};
  const fetchedProviders: string[] = [];
  const unique = [...new Set(options.providers)];

  for (const provider of unique) {
    if (options.builtins?.has(provider)) {
      const types = options.builtins.getTypes?.(provider);
      if (types) {
        files[`/node_modules/${provider}/index.d.ts`] = types;
      }
      continue;
    }

    fetchedProviders.push(provider);
    const bundle = await options.fetchBundle(provider);
    if (!bundle) continue;

    for (const [relative, content] of Object.entries(bundle.files)) {
      files[`/node_modules/${bundle.module}/${relative}`] = content;
    }

    // Bare / short ids alias onto the `@utdk/…` package root.
    if (provider !== bundle.module) {
      files[`/node_modules/@utdk/${provider}/index.d.ts`] =
        `export * from "${bundle.module}";\n` +
        `export { default } from "${bundle.module}";\n`;
    }
  }

  return { files, fetchedProviders };
}

/** One row from `GET /tools/namespaces` (alias + canonical name). */
export interface NamespaceCatalogEntry {
  /** Canonical provider name, e.g. `google/drive`. */
  name: string;
  /** `tools.` binding, e.g. `googleDrive`. */
  globalAlias: string;
}

/** Scanned alias → canonical provider name. Built from catalog, not derived. */
export type ProviderAliasMap = ReadonlyMap<string, string>;

/** Build alias resolution map from catalog namespace entries. */
export function buildAliasMapFromCatalog(
  namespaces: readonly NamespaceCatalogEntry[],
): ProviderAliasMap {
  return new Map(namespaces.map((entry) => [entry.globalAlias, entry.name]));
}

/**
 * Resolve scanned aliases to canonical provider names.
 * Unknown aliases are omitted (cache miss per D3) — never throws.
 */
export function resolveScannedAliasesForTypes(
  aliases: readonly string[],
  catalog: ProviderAliasMap,
): string[] {
  const providers: string[] = [];
  const seen = new Set<string>();

  for (const alias of aliases) {
    const canonical = catalog.get(alias);
    if (canonical === undefined) continue;
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    providers.push(canonical);
  }

  return providers;
}

export interface LazyTypeMountOptions {
  /** Script source to scan for `tools.<alias>` member access. */
  source: string;
  /** Alias → canonical map from the namespace catalog (§2). */
  catalog: ProviderAliasMap;
  /** Fetch one provider's `.d.ts` bundle by canonical name. */
  fetchBundle: (canonicalProvider: string) => Promise<ProviderTypesBundle | null>;
  /** First-party namespaces with inline types — skip network fetch. */
  builtins?: OnDemandProviderMountOptions["builtins"];
}

/**
 * Mount provider `.d.ts` files for namespaces referenced in `source`.
 * Fetches are driven by scanned aliases only — the catalog's full type surface
 * is never loaded eagerly.
 */
export async function mountLazyProviderTypes(
  options: LazyTypeMountOptions,
): Promise<{
  files: Record<string, string>;
  fetchedProviders: string[];
  scannedAliases: string[];
}> {
  const { namespaces: scannedAliases } = scanToolsAccess(options.source);
  const providers = resolveScannedAliasesForTypes(
    scannedAliases,
    options.catalog,
  );

  const { files, fetchedProviders } = await resolveOnDemandProviderMounts({
    providers,
    fetchBundle: options.fetchBundle,
    builtins: options.builtins,
  });

  return { files, fetchedProviders, scannedAliases };
}
