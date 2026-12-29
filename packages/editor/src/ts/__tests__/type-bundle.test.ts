import { describe, expect, it, vi } from "vitest";
import { resolveOnDemandProviderMounts } from "../lazy-types";

describe("resolveOnDemandProviderMounts", () => {
  it("fetches only referenced providers — not the full catalogue", async () => {
    const catalogue = ["github", "stripe", "slack", "openai", "twilio"];
    const fetchBundle = vi.fn(async (provider: string) => ({
      module: `@utdk/${provider}`,
      files: { "index.d.ts": `declare const c: unknown; export default c;\n` },
    }));

    const { files, fetchedProviders } = await resolveOnDemandProviderMounts({
      providers: ["github"],
      fetchBundle,
    });

    expect(fetchedProviders).toEqual(["github"]);
    expect(fetchBundle).toHaveBeenCalledTimes(1);
    expect(fetchBundle).toHaveBeenCalledWith("github");
    // Full catalogue must not be fetched ahead of time.
    expect(fetchedProviders.length).toBe(1);
    for (const unused of catalogue.filter((p) => p !== "github")) {
      expect(fetchBundle).not.toHaveBeenCalledWith(unused);
    }

    expect(files["/node_modules/@utdk/github/index.d.ts"]).toBeDefined();
  });

  it("skips builtins without fetching", async () => {
    const fetchBundle = vi.fn(async () => null);
    const { fetchedProviders, files } = await resolveOnDemandProviderMounts({
      providers: ["vfs", "github"],
      fetchBundle,
      builtins: {
        has: (p) => p === "vfs",
        getTypes: () => `declare const client: {}; export default client;\n`,
      },
    });

    expect(fetchedProviders).toEqual(["github"]);
    expect(fetchBundle).toHaveBeenCalledTimes(1);
    expect(files["/node_modules/vfs/index.d.ts"]).toContain("declare const client");
  });
});
