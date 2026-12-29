import { describe, it, expect } from "vitest";
import { generateNamespaceTypes } from "../src/apps/namespace-types.js";
import { toPascalCase } from "../src/apps/identifier-case.js";

describe("toPascalCase", () => {
  it("matches the registry/bundler derivation", () => {
    expect(toPascalCase("github")).toBe("Github");
    expect(toPascalCase("google/books")).toBe("GoogleBooks");
    expect(toPascalCase("synthetic.new")).toBe("SyntheticNew");
    expect(toPascalCase("HTTPSConnection")).toBe("HttpsConnection");
  });
});

describe("generateNamespaceTypes", () => {
  it("emits hand-written signatures for a native namespace", () => {
    const dts = generateNamespaceTypes(["vfs", "keyvalue", "events"]);

    expect(dts).toContain('declare module "vfs"');
    expect(dts).toContain(
      "read(args: { path: string; hash?: string }): Promise<VfsFile>;",
    );
    expect(dts).toContain(
      "list(args?: { prefix?: string }): Promise<{ entries: VfsEntry[] }>;",
    );
    expect(dts).toContain("export default vfs;");
    expect(dts).toContain("export { vfs };");
    expect(dts).toContain(
      "get(args: { key: string }): Promise<{ key: string; value: unknown }>;",
    );
    expect(dts).toContain('declare module "events"');
    // Ambient declaration files must stay scripts, not modules.
    expect(dts).not.toMatch(/^import /m);
  });

  it("declares only the namespaces that were injected", () => {
    const dts = generateNamespaceTypes(["vfs"]);
    expect(dts).toContain('declare module "vfs"');
    expect(dts).not.toContain('declare module "keyvalue"');
  });

  it("falls back to a structural namespace for a provider", () => {
    const dts = generateNamespaceTypes(["github.repos.list"]);
    expect(dts).toContain('declare module "github"');
    expect(dts).toContain("(args?: Record<string, unknown>): Promise<unknown>;");
    expect(dts).toContain("[procedure: string]: Procedure | ProfileClient | GithubNamespace | ((...args: never[]) => unknown);");
    expect(dts).toContain("client: ProfileClient;");
    expect(dts).toContain("type ProfileClient = {");
    expect(dts).toContain("(name?: string): GithubNamespace;");
  });

  it("emits the service root as a global declaration", () => {
    const dts = generateNamespaceTypes(["vfs", "github.repos.list"]);
    expect(dts).toContain("declare const tools: {");
    expect(dts).toContain('vfs: typeof import("vfs").default;');
    expect(dts).toContain('github: typeof import("github").default;');
  });

  it("uses a single PascalCase derivation for structural type names", () => {
    const dts = generateNamespaceTypes(["openRouter.chat"]);
    // openRouter → open + Router → OpenRouter
    expect(dts).toContain("export interface OpenRouterNamespace");
  });

  it("incorporates plugin-carried declarations as a second input", () => {
    const plugin = `declare module "notify" {
  export interface Notify { ping(): Promise<void>; }
  const notify: Notify;
  export default notify;
  export { notify };
}`;
    const dts = generateNamespaceTypes(["vfs"], [], {
      pluginDeclarations: { notify: plugin },
    });
    expect(dts).toContain(plugin);
    expect(dts).toContain('notify: typeof import("notify").default;');
    expect(dts).toContain('vfs: typeof import("vfs").default;');
  });

  it("merges overrideTypes with pluginDeclarations", () => {
    const dts = generateNamespaceTypes([], [], {
      overrideTypes: {
        a: `declare module "a" { const a: { x: 1 }; export default a; }`,
      },
      pluginDeclarations: {
        b: `declare module "b" { const b: { y: 2 }; export default b; }`,
      },
    });
    expect(dts).toContain('declare module "a"');
    expect(dts).toContain('declare module "b"');
  });

  it("types a workflow from its JSON Schemas", () => {
    const dts = generateNamespaceTypes(["app"], [
      {
        name: "weekly-summary",
        description: "Summarize the last N weeks.",
        input: {
          type: "object",
          properties: {
            weeks: { type: "number" },
            channel: { type: "string", enum: ["email", "slack"] },
          },
          required: ["weeks"],
        },
        output: {
          type: "object",
          properties: {
            headline: { type: "string" },
            items: { type: "array", items: { type: "string" } },
          },
          required: ["headline"],
        },
      },
    ]);

    expect(dts).toContain('declare module "app"');
    expect(dts).toContain("/** Summarize the last N weeks. */");
    expect(dts).toContain("weeklySummary(input: {");
    // The published name stays callable too.
    expect(dts).toContain('"weekly-summary"(input: {');
    expect(dts).toContain("weeks: number;");
    expect(dts).toContain('channel?: "email" | "slack";');
    expect(dts).toContain("headline: string;");
    expect(dts).toContain("items?: Array<string>;");
  });

  it("widens an undeclared workflow schema to unknown", () => {
    const dts = generateNamespaceTypes(["app"], [{ name: "ping" }]);
    expect(dts).toContain(
      "ping(input?: Record<string, unknown>): Promise<unknown>;",
    );
  });

  it("declares app from workflows even when services omits it", () => {
    const dts = generateNamespaceTypes([], [{ name: "ping" }]);
    expect(dts).toContain('declare module "app"');
  });

  it("narrows a native namespace to the procedures a host permits", () => {
    // The gateway knows the app's `allowedTools`; generated types must not
    // advertise a call the tool proxy would reject.
    const dts = generateNamespaceTypes(["keyvalue"], [], {
      procedures: { keyvalue: ["get", "list"] },
    });

    expect(dts).toContain("get(args: { key: string })");
    expect(dts).toContain("list(args?: { prefix?: string })");
    expect(dts).not.toContain("set(args:");
    expect(dts).not.toContain("delete(args:");
  });

  it("renders a host's note as a doc comment above the module", () => {
    const dts = generateNamespaceTypes(["vfs"], [], {
      notes: { vfs: "The app's own folder.\nData: apps/demo/ (per-app-user)." },
    });

    expect(dts).toContain(
      "/**\n * The app's own folder.\n * Data: apps/demo/ (per-app-user).\n */\ndeclare module \"vfs\"",
    );
  });

  it("renders allOf as an intersection and a typeless object by its properties", () => {
    const dts = generateNamespaceTypes(
      [],
      [
        {
          name: "merge",
          input: {
            allOf: [
              { type: "object", properties: { a: { type: "string" } } },
              { properties: { b: { type: "number" } }, required: ["b"] },
            ],
          },
        },
      ],
    );

    expect(dts).toContain("a?: string;");
    expect(dts).toContain("b: number;");
    expect(dts).toMatch(/\}\s*&\s*\{/);
  });
});
