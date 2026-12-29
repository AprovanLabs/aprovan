import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCompiler } from "../compiler.js";
import { disposeIframeBridge } from "../mount/iframe.js";
import type { Compiler, MountedWidget, MountOptions } from "../types.js";

type Reply = { id: string; type: string; payload: { result?: unknown; error?: string } };

let dom: JSDOM;
let target: HTMLElement;
const replies = new Map<HTMLIFrameElement, Reply[]>();

const toHost = (frame: HTMLIFrameElement, data: unknown) => {
  const event = new dom.window.MessageEvent("message", { data });
  Object.defineProperty(event, "source", { value: frame.contentWindow });
  dom.window.dispatchEvent(event);
};

beforeEach(() => {
  dom = new JSDOM("<!doctype html><body><div id='t'></div></body>", { url: "https://host.test/" });
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.window.document);
  target = dom.window.document.getElementById("t")!;
  // jsdom runs neither the srcdoc scripts nor implements iframe.sandbox.
  new dom.window.MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        const frame = node as HTMLIFrameElement;
        if (frame.tagName !== "IFRAME") continue;
        const box: Reply[] = [];
        replies.set(frame, box);
        frame.contentWindow!.postMessage = ((m: Reply) => {
          if (m.type === "widget-code") queueMicrotask(() => toHost(frame, { type: "widget-mounted" }));
          else box.push(m);
        }) as Window["postMessage"];
        toHost(frame, { type: "widget-ready" });
      }
    }
  }).observe(target, { childList: true });
  const create = dom.window.document.createElement.bind(dom.window.document);
  dom.window.document.createElement = ((tag: string) => {
    const el = create(tag);
    if (tag === "iframe") Object.defineProperty(el, "sandbox", { value: dom.window.document.body.classList });
    return el;
  }) as typeof document.createElement;
});

afterEach(() => {
  disposeIframeBridge();
  replies.clear();
  vi.unstubAllGlobals();
});

const SOURCE = 'import { useState } from "react";\nexport default () => <p>{useState(0)[0]}</p>;';

async function mount(c: Compiler, services: string[], extra: Partial<MountOptions> = {}) {
  return c.mount(await c.compile(SOURCE, { services }), { target, ...extra });
}

async function send(m: MountedWidget, namespace: string, procedure: string, args: unknown[] = []) {
  toHost(m.iframe!, { type: "service-call", id: "1", payload: { namespace, procedure, args } });
  await vi.waitFor(() => expect(replies.get(m.iframe!)!.length).toBeGreaterThan(0));
  return replies.get(m.iframe!)!.shift()!.payload;
}

describe("compiler", () => {
  it("fills in a default manifest and compiles against the built-in React image", async () => {
    const c = await createCompiler();
    const widget = await c.compile(SOURCE);
    expect(widget.manifest).toEqual({ name: "widget", version: "0.0.0", platform: "browser", image: "react" });
    expect(widget.code).toContain("window.React");
  });

  it("mounts in a scripts-only sandbox by default", async () => {
    const m = await mount(await createCompiler(), []);
    expect(m.mode).toBe("iframe");
    expect(m.sandbox).toEqual(["allow-scripts"]);
    m.unmount();
    expect(target.children).toHaveLength(0);
  });

  it("answers calls through call(namespace, operation, args)", async () => {
    const call = vi.fn(async () => 42);
    const m = await mount(await createCompiler({ call }), ["store"]);
    expect(await send(m, "store", "kv.get", [{ key: "a" }])).toEqual({ result: 42 });
    await send(m, "store", "clear");
    expect(call.mock.calls).toEqual([
      ["store", "kv.get", { key: "a" }],
      ["store", "clear", {}],
    ]);
  });

  it("refuses undeclared namespaces, bad arguments, and reports host errors", async () => {
    const call = vi.fn(() => { throw new Error("nope"); });
    const m = await mount(await createCompiler({ call }), ["store"]);
    expect((await send(m, "admin", "wipe")).error).toMatch(/not declared/);
    expect((await send(m, "store", "get", ["a"])).error).toMatch(/one arguments object/);
    expect(call).not.toHaveBeenCalled();
    expect(await send(m, "store", "get")).toEqual({ error: "nope" });
  });

  it("gives each mount its own handler", async () => {
    const a = await createCompiler({ call: () => "a" });
    const first = await mount(a, ["s"]);
    const second = await mount(a, ["s"], { call: () => "b" });
    const third = await mount(await createCompiler({ call: () => "c" }), ["s"]);
    expect(await send(first, "s", "x")).toEqual({ result: "a" });
    expect(await send(second, "s", "x")).toEqual({ result: "b" });
    expect(await send(third, "s", "x")).toEqual({ result: "c" });
  });

  it("explains when no handler is configured", async () => {
    const m = await mount(await createCompiler(), ["s"]);
    expect((await send(m, "s", "x")).error).toMatch(/No service handler/);
  });

  it("keeps the handler and the handle across reload", async () => {
    const c = await createCompiler();
    const m = await mount(c, ["s"], { call: () => "kept" });
    const before = m.iframe;
    await c.reload(m, SOURCE);
    expect(m.iframe).not.toBe(before);
    expect(await send(m, "s", "x")).toEqual({ result: "kept" });
    c.unmount(m);
    expect(target.children).toHaveLength(0);
  });

  it("reports calls to telemetry", async () => {
    const telemetry = vi.fn();
    const m = await mount(await createCompiler({ call: () => 1, telemetry }), ["s"]);
    await send(m, "s", "x");
    expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({ kind: "service-call", namespace: "s", procedure: "x", ok: true }));
  });

  it("injects guestScript and escapes inputs", async () => {
    const m = await mount(await createCompiler(), [], { guestScript: "window.marker = 1;", inputs: { html: "</script>" } });
    expect(m.iframe!.srcdoc).toContain("window.marker = 1;");
    expect(m.iframe!.srcdoc).toContain("\\u003c/script>");
  });

  it("removes the frame when mounting fails", async () => {
    const c = await createCompiler();
    const widget = await c.compile(SOURCE);
    const other = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(other);
    const pending = c.mount(widget, { target: other });
    const frame = other.querySelector("iframe")!;
    toHost(frame, { type: "widget-error", error: "broken" });
    await expect(pending).rejects.toThrow("broken");
    expect(other.children).toHaveLength(0);
  });

  it("still supports proxyUrl", async () => {
    const proxyFetch = vi.fn(async () => new Response(JSON.stringify({ data: 5, meta: {} })));
    const c = await createCompiler({ proxyUrl: "https://api.test/tools", proxyFetch: proxyFetch as typeof fetch });
    const m = await mount(c, ["s"]);
    expect(await send(m, "s", "x", [{ a: 1 }])).toEqual({ result: 5 });
    expect(proxyFetch).toHaveBeenCalledWith("https://api.test/tools/s/x", expect.objectContaining({ body: '{"args":{"a":1}}' }));
    await expect(createCompiler({ call: () => 1, proxyUrl: "x" })).rejects.toThrow(/not both/);
  });
});

it("loads images from cdnBaseUrl and widget imports from widgetCdnBaseUrl", async () => {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify({ name: "@x/image", version: "1.0.0", patchwork: { platform: "browser" } }));
  });
  const c = await createCompiler({ image: "@x/image", cdnBaseUrl: "https://images.test", widgetCdnBaseUrl: "https://esm.sh" });
  expect(urls).toEqual(["https://images.test/@x/image/package.json"]);
  const w = await c.compile('import clsx from "clsx"; export default clsx;');
  expect(w.code).toContain("https://esm.sh/clsx");
  expect(w.manifest.image).toBe("@x/image");
});

describe("network policy", () => {
  const csp = (m: MountedWidget) =>
    new JSDOM(m.iframe!.srcdoc.split("<body>")[0]).window.document.head.firstElementChild!.getAttribute("content");

  it("denies by default and keeps the runtime CDN for scripts", async () => {
    const policy = csp(await mount(await createCompiler(), []));
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("script-src 'unsafe-inline' blob: data: https://esm.sh;");
    expect(policy).toContain("connect-src 'none'");
  });

  it("allows listed origins, per compiler or per mount", async () => {
    const c = await createCompiler({ network: ["https://api.test/v1"] });
    expect(csp(await mount(c, []))).toContain("connect-src https://api.test;");
    expect(csp(await mount(c, [], { network: [] }))).toContain("connect-src 'none'");
    expect(csp(await mount(c, [], { network: "*" }))).toBeNull();
  });

  it("rejects malformed origins", async () => {
    await expect(mount(await createCompiler(), [], { network: ["https://*.test"] })).rejects.toThrow(/Invalid network origin/);
    await expect(mount(await createCompiler(), [], { network: ["api.test"] })).rejects.toThrow(/Invalid network origin/);
  });

  it("stays off for proxyUrl unless requested", async () => {
    expect(csp(await mount(await createCompiler({ proxyUrl: "https://api.test" }), []))).toBeNull();
    expect(csp(await mount(await createCompiler({ proxyUrl: "https://api.test", network: [] }), []))).toContain("connect-src 'none'");
  });
});
