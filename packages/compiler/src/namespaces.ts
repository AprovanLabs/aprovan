/**
 * Extract unique namespace roots from a manifest's service entries
 * (`["store", "github.repos.list"]` → `["store", "github"]`).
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
