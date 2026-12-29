import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NATIVE_APP_NAMESPACES } from "../src/apps/native-namespaces.js";

describe("NATIVE_APP_NAMESPACES", () => {
  it("lists the six auto-partitioned first-party namespaces", () => {
    expect([...NATIVE_APP_NAMESPACES]).toEqual(["vfs", "keyvalue", "events", "notifications", "telemetry", "agents"]);
  });

  it("matches the fallback list in the apps store", () => {
    const wire = readFileSync(new URL("../../../packages/ui/src/apps-store/wire.ts", import.meta.url), "utf8");
    const list = /const NATIVE_APP_NAMESPACES = \[([^\]]*)\]/.exec(wire)?.[1] ?? "";
    expect([...list.matchAll(/"([^"]+)"/g)].map((m) => m[1])).toEqual([...NATIVE_APP_NAMESPACES]);
  });
});
