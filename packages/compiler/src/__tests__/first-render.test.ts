import { JSDOM } from "jsdom";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { generateIframeMountHelpers } from "../mount/mount-default-export.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
let React: any, ReactDOM: any, doc: Document;
let mount: (mod: unknown, root: HTMLElement, inputs: object, globals: unknown[]) => Promise<void>;
const later: unknown[] = [];

beforeAll(async () => {
  const { window } = new JSDOM("<!doctype html><body></body>");
  doc = window.document;
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", doc);
  React = await import("react" as string);
  ReactDOM = await import("react-dom/client" as string);
  const timer = (fn: () => void, ms: number) => setTimeout(() => { try { fn(); } catch (e) { later.push(e); } }, ms);
  mount = new Function("setTimeout", `${generateIframeMountHelpers()}; return mountDefaultExport;`)(timer);
});

async function run(Component: unknown) {
  const root = doc.body.appendChild(doc.createElement("div"));
  await mount({ default: Component }, root, {}, [React, ReactDOM]);
  return root;
}
const h = (...a: unknown[]) => React.createElement(...a);
const Bad = () => { throw new Error("bad render"); };

describe("first render in the iframe", () => {
  it("resolves after the content is committed", async () => {
    expect((await run(() => h("p", null, "hello"))).textContent).toBe("hello");
  });
  it("accepts memo components, null output, and suspense fallbacks", async () => {
    expect((await run(React.memo(() => h("i", null, "m")))).textContent).toBe("m");
    await run(() => null);
    const Lazy = React.lazy(() => new Promise(() => {}));
    expect((await run(() => h(React.Suspense, { fallback: "wait" }, h(Lazy)))).textContent).toBe("wait");
  });
  it("rejects when a child throws during render", async () => {
    await expect(run(() => h(Bad))).rejects.toThrow("bad render");
  });
  it("rejects when a layout effect throws", async () => {
    await expect(run(() => { React.useLayoutEffect(() => { throw new Error("bad effect"); }); return null; })).rejects.toThrow("bad effect");
  });
  it("reports later errors without touching the settled mount", async () => {
    let set!: (v: boolean) => void;
    const root = await run(() => { const [x, s] = React.useState(false); set = s; return x ? h(Bad) : "ok"; });
    set(true);
    await vi.waitFor(() => expect(later).toHaveLength(1));
    expect(root.textContent).toBe("");
  });
  it("rejects a module with no component", async () => {
    await expect(run(undefined)).rejects.toThrow(/default component/);
  });
});
