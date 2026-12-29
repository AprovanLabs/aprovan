/**
 * Network access for a sandboxed widget. A list allows only those origins
 * (`[]` allows none). `"*"` turns the policy off.
 */
export type NetworkPolicy = readonly string[] | "*";

function originOf(url: string, base: string): string | null {
  try {
    const { protocol, origin } = new URL(url, base);
    return ["http:", "https:", "ws:", "wss:"].includes(protocol) ? origin : null;
  } catch {
    return null;
  }
}

/**
 * Build the Content-Security-Policy for one iframe, or null when disabled.
 * `runtimeUrls` (the CDN and the image's own modules) may serve scripts only.
 */
export function buildNetworkPolicy(
  policy: NetworkPolicy,
  runtimeUrls: string[],
  base: string,
): string | null {
  if (policy === "*") return null;
  const allowed = policy.map((entry) => {
    const origin = entry.includes("*") ? null : originOf(entry, base);
    if (!origin || !/^[a-z]+:\/\//i.test(entry)) {
      throw new Error(`Invalid network origin "${entry}". Use a form like https://example.com.`);
    }
    return origin;
  });
  const runtime = runtimeUrls.map((u) => (u ? originOf(u, base) : null)).filter((o) => o !== null);
  const list = (...sources: string[]) => [...new Set(sources)].join(" ") || "'none'";

  return [
    "default-src 'none'",
    `script-src ${list("'unsafe-inline'", "blob:", "data:", ...runtime, ...allowed)}`,
    `style-src ${list("'unsafe-inline'", ...allowed)}`,
    `img-src ${list("data:", "blob:", ...allowed)}`,
    `media-src ${list("data:", "blob:", ...allowed)}`,
    `font-src ${list("data:", ...allowed)}`,
    `connect-src ${list(...allowed)}`,
    `frame-src ${list(...allowed)}`,
    `form-action ${list(...allowed)}`,
  ].join("; ");
}
