/**
 * Service namespaces of Workspace apps. This module and `namespace-types.ts`
 * import nothing else, because the web client bundles them for its checker.
 */

/**
 * The first-party namespaces that are auto-partitioned per (app, app-user) and
 * therefore callable straight from an app session.
 */
export const NATIVE_APP_NAMESPACES = ["vfs", "keyvalue", "events", "notifications", "telemetry", "agents"] as const;

export type NativeAppNamespace = (typeof NATIVE_APP_NAMESPACES)[number];

/**
 * Extract unique namespace roots from a manifest's service entries
 * (`["vfs", "github.repos.list"]` → `["vfs", "github"]`).
 */
export function extractNamespaces(services: string[]): string[] {
  const namespaces = new Set<string>();
  for (const service of services) {
    const parts = service.split(".");
    if (parts[0]) {
      namespaces.add(parts[0]);
    }
  }
  return Array.from(namespaces);
}
