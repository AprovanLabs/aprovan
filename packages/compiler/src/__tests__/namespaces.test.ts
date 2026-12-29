/**
 * `tools` assembly and mount installation.
 */

import { runInNewContext } from "node:vm";
import * as esbuild from "esbuild-wasm";
import { describe, it, expect } from "vitest";
import {
  assembleTools,
  installTools,
} from "../mount/assemble-tools.js";
import { generateIframeBridgeScript } from "../mount/bridge.js";
import { cdnTransformPlugin } from "../transforms/cdn.js";
import type { Proxy as ServiceProxy } from "../types.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
interface BuildOptions {
  format?: "esm" | "iife";
}

async function build(
  source: string,
  { format = "esm" }: BuildOptions = {},
): Promise<string> {
  const result = await esbuild.build({
    stdin: { contents: source, loader: "tsx", sourcefile: "main.tsx" },
    bundle: true,
    write: false,
    format,
    target: "es2022",
    platform: "browser",
    ...(format === "iife" ? { globalName: "Widget" } : {}),
    plugins: [cdnTransformPlugin({})],
  });
  return result.outputFiles?.[0]?.text ?? "";
}

/** A recording proxy plus transport for assembleTools. */
function recordingProxy(): {
  proxy: ServiceProxy;
  calls: Array<[string, string, unknown[]]>;
} {
  const calls: Array<[string, string, unknown[]]> = [];
  return {
    calls,
    proxy: {
      async call(namespace, procedure, args) {
        calls.push([namespace, procedure, args]);
        return { ok: true };
      },
    },
  };
}

function installToolsInSandbox(
  sandbox: Record<string, unknown>,
  services: string[],
  proxy: ServiceProxy,
): void {
  const tools: any = assembleTools({
    namespaces: services,
    transport: (namespace, procedure, args) =>
      proxy.call(namespace, procedure, args),
  });
  installTools(sandbox as typeof globalThis, tools);
}

describe("assembleTools", () => {
  it("dispatches root-anchored calls through transport", async () => {
    const { proxy, calls } = recordingProxy();
    const tools: any = assembleTools({
      namespaces: ["vfs"],
      transport: (namespace, procedure, args) =>
        proxy.call(namespace, procedure, args),
    });

    await tools.vfs.read({ path: "notes.md" });

    expect(calls).toEqual([["vfs", "read", [{ path: "notes.md" }]]]);
  });

  it("returns a configured node without dispatching at depth 0", () => {
    const { proxy, calls } = recordingProxy();
    const tools: any = assembleTools({
      namespaces: ["github"],
      transport: (namespace, procedure, args) =>
        proxy.call(namespace, procedure, args),
    });

    const configured = tools.github({ name: "work" });
    expect(configured).toBeDefined();
    expect(calls).toEqual([]);
  });

  it("dispatches from a configured node at depth >= 1", async () => {
    const { proxy, calls } = recordingProxy();
    const tools: any = assembleTools({
      namespaces: ["github"],
      transport: (namespace, procedure, args) =>
        proxy.call(namespace, procedure, args),
    });

    await tools.github({ name: "work" }).repos.get({ owner: "x" });

    expect(calls).toEqual([["github", "repos.get", [{ owner: "x" }]]]);
  });

  it("runs widget code against the installed tools root (embedded path)", async () => {
    const code = await build(
      `export const read = () => tools.vfs.read({ path: "notes.md" });`,
      { format: "iife" },
    );

    const { proxy, calls } = recordingProxy();
    const sandbox: Record<string, unknown> = {};
    installToolsInSandbox(sandbox, ["vfs"], proxy);
    runInNewContext(code, sandbox);

    const widget = sandbox["Widget"] as { read: () => Promise<unknown> };
    await widget.read();

    expect(calls).toEqual([["vfs", "read", [{ path: "notes.md" }]]]);
  });

  it("uses the same tools root the iframe bridge installs (iframe path)", async () => {
    const code = await build(
      `export const read = () => tools.vfs.read({ path: "a" });`,
      { format: "iife" },
    );

    const posted: Array<Record<string, unknown>> = [];
    const context: Record<string, unknown> = { setTimeout: () => 0, posted };
    runInNewContext(
      `var window = globalThis;
       window.addEventListener = function () {};
       window.parent = { postMessage: function (message) { posted.push(message); } };
       ${generateIframeBridgeScript(["vfs"])}
       ${code}`,
      context,
    );

    const widget = context["Widget"] as { read: () => Promise<unknown> };
    void widget.read();
    const call = posted.at(-1) as { type: string; payload: unknown };
    expect(call.type).toBe("service-call");
    expect(call.payload).toEqual({
      namespace: "vfs",
      procedure: "read",
      args: [{ path: "a" }],
    });
  });
});

describe("tools-namespace-root", () => {
  it("fails with ReferenceError when a bare global is referenced", async () => {
    const code = await build(
      `export const read = () => vfs.read({ path: "a" });`,
      { format: "iife" },
    );

    const { proxy } = recordingProxy();
    const sandbox: Record<string, unknown> = {};
    installToolsInSandbox(sandbox, ["vfs"], proxy);
    runInNewContext(code, sandbox);

    const widget = sandbox["Widget"] as { read: () => Promise<unknown> };
    expect(() => widget.read()).toThrow(/vfs is not defined/);
  });

  it("does not intercept a bare vfs import — it resolves via the CDN", async () => {
    const code = await build(`import vfs from "vfs"; export default vfs;`);
    expect(code).toContain('from "https://esm.sh/vfs"');
  });

  it("still sends other bare imports to the CDN", async () => {
    const code = await build(
      `import { clsx } from "clsx";
       export default () => clsx("a");`,
    );
    expect(code).toContain('from "https://esm.sh/clsx"');
  });
});
