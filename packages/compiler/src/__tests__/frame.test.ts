import { createHash } from "node:crypto";
import { JSDOM, VirtualConsole } from "jsdom";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createFrameCompiler, FrameCompileError, reactRuntime } from "../frame/compile.js";
import {
  type FrameDocument,
  frameCacheFiles,
  frameDocument,
  type FrameDocumentOptions,
  frameHeaders,
  framePolicy,
  manifestFor,
} from "../frame/index.js";
import { FrameCacheError, mountFrame, openFrameCache, parseMessage } from "../frame/host.js";
import { frameStore } from "../frame/stored.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
const sha = (s: string) => createHash("sha256").update(s).digest("base64");
const view = (body: string) =>
  `var R = require("react"); module.exports = { __esModule: true, default: function (p) { ${body} } };`;
const make = (extra: Partial<FrameDocumentOptions> = {}) =>
  frameDocument({ runtime: reactRuntime(), code: view('return R.createElement("p", null, "hi");'), manifest: manifestFor("w", ["match"]), ...extra });
const csp = (d: FrameDocument) => d.headers["content-security-policy"]!;

describe("frameDocument", () => {
  it("sandboxes the document and denies the network", () => {
    const p = csp(make());
    expect(p).toMatch(/^sandbox allow-scripts; default-src 'none';/);
    for (const d of ["connect-src", "frame-src", "form-action", "base-uri", "worker-src"]) expect(p).toContain(`${d} 'none'`);
    expect(p).toContain("frame-ancestors 'self'");
    expect(p).not.toMatch(/allow-same-origin|unsafe-eval|https?:|script-src[^;]*unsafe-inline/);
    expect(() => framePolicy(["x' 'unsafe-inline"])).toThrow();
  });

  it("pins every script by hash and is deterministic", () => {
    const d = make({ code: 'exports.default = () => "</script><b><!--\r\n"' });
    const scripts = [...d.html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
    expect(scripts).toHaveLength(4);
    for (const s of scripts) expect(csp(d)).toContain(sha(s));
    expect(d.headers["cache-control"]).toBe("no-store");
    expect(make({ cache: true }).headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(make().hash).toBe(make().hash);
    expect(make({ code: "1" }).hash).not.toBe(make().hash);
    expect(() => make({ runtime: "</script>" })).toThrow();
    expect(csp(make({ scripts: ["window.x = 1"] }))).toContain(sha("window.x = 1"));
    expect(csp(make({ wasm: true }))).toContain("'wasm-unsafe-eval'");
  });

  it("supports a separate origin and later changes of terms", () => {
    const d = make({ ancestor: "https://app.test" });
    expect(csp(d)).toContain("frame-ancestors https://app.test");
    expect(d.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    expect(() => make({ ancestor: "https://app.test; script-src *" })).toThrow();
    expect(frameHeaders(make().headers, { ancestor: "https://app.test" })).toEqual(d.headers);
    expect(frameHeaders(d.headers, { ancestor: null })).toEqual(make().headers);
    expect(frameHeaders(d.headers, { ancestor: "*" })["content-security-policy"]).toContain("frame-ancestors *");
    const open = frameHeaders(d.headers, { cache: true });
    expect(open).toEqual(make({ ancestor: "https://app.test", cache: true }).headers);
    expect(frameHeaders(open)["cache-control"]).toContain("immutable");
    expect(frameHeaders(open, { cache: false })["cache-control"]).toBe("no-store");
    expect(() => frameHeaders({ "content-security-policy": "default-src *" })).toThrow();
  });
});

describe("createFrameCompiler", () => {
  const compiler = createFrameCompiler({ imports: ["react", "react/jsx-runtime", "kit"], maxBytes: 2000 });
  afterAll(() => compiler.stop());
  const refused = (src: string) => compiler.compile(src).then(() => null, (e: FrameCompileError) => e);

  it("compiles TSX and caches by content", async () => {
    const src = 'import { a } from "kit"; export const b: number = 1; export default () => <p>{a}</p>;';
    const first = compiler.compile(src);
    expect(compiler.compile(src)).toBe(first);
    const out = await first;
    expect(out.exports.sort()).toEqual(["b", "default"]);
    expect(out.imports.sort()).toEqual(["kit", "react/jsx-runtime"]);
    expect(out.code).toContain('require("kit")');
  });

  it("refuses other imports, bad syntax, and large source", async () => {
    for (const name of ["fs", "/etc/passwd", "./x", "https://x.test/m.js"]) {
      const e = await refused(`import x from "${name}"; export default () => x;`);
      expect(e?.kind).toBe("import");
      expect(e?.problems[0]?.import).toBe(name);
    }
    expect((await refused("export default ("))?.kind).toBe("syntax");
    expect((await refused("x".repeat(3000)))?.kind).toBe("size");
  });

  it("starts again after stopping", async () => {
    await compiler.stop();
    expect((await compiler.compile("export default () => null")).exports).toEqual(["default"]);
  });
});

const call = (payload: unknown, id: unknown = "1", limits = {}) => parseMessage({ type: "service-call", id, payload }, limits);

describe("parseMessage", () => {
  const ok = { namespace: "match", procedure: "move", args: [{ a: 1 }] };
  it("accepts only well-formed messages", () => {
    expect(call(ok)).toEqual({ type: "call", id: "1", namespace: "match", operation: "move", args: { a: 1 } });
    expect(call({ ...ok, args: [{}, {}] })).toBeNull();
    expect(call({ ...ok, args: ["x"] })).toBeNull();
    expect(call({ ...ok, namespace: "a/b" })).toBeNull();
    expect(call(ok, 5)).toBeNull();
    expect(parseMessage({ type: "widget-resize", height: NaN })).toBeNull();
    expect(parseMessage({ type: "widget-resize", height: 1e9 })).toEqual({ type: "resize", height: 4000 });
    expect(parseMessage({ type: "widget-log", message: "hi" })).toBeNull();
    expect(parseMessage("x")).toBeNull();
  });
  it("honors limits", () => {
    const big = { ...ok, args: [{ a: "x".repeat(50_000) }] };
    expect(call(big)).toBeNull();
    expect(call(big, "1", { messageChars: 64_000 })).not.toBeNull();
  });
});

function page(url = "https://app.test/") {
  const { window } = new JSDOM("<!doctype html><body></body>", { url });
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", window.document);
  vi.stubGlobal("location", window.location);
  return window as any;
}
afterEach(() => vi.unstubAllGlobals());

describe("mountFrame", () => {
  function mount(extra: object = {}) {
    const win = page();
    const frame = mountFrame({ target: win.document.body, src: "/f/1", manifest: manifestFor("w", ["match"]), ...extra });
    const sent: any[] = [];
    const child = frame.iframe.contentWindow!;
    child.postMessage = ((m: any) => sent.push(m)) as any;
    const from = (data: unknown, origin = "null") =>
      win.dispatchEvent(new win.MessageEvent("message", { data, origin, source: child }));
    return { frame, sent, from };
  }

  it("loads only from the expected origin", () => {
    expect(() => mount({ src: "https://f.test/1" })).toThrow(/origin/);
    expect(() => mount({ src: "javascript:alert(1)" })).toThrow(/origin/);
    expect(() => mount({ limits: { pending: 0 } })).toThrow(/pending/);
    const { frame } = mount({ src: "https://f.test/1", origin: "https://f.test" });
    expect(frame.iframe.getAttribute("sandbox")).toBe("allow-scripts");
    frame.unmount();
  });

  it("answers granted calls within limits", async () => {
    const calls: unknown[] = [];
    const { frame, sent, from } = mount({
      inputs: { n: 1 },
      limits: { callMs: Infinity, messageChars: 100 },
      call: (...a: unknown[]) => calls.push(a),
    });
    from({ type: "widget-ready" }, "https://app.test");
    expect(sent).toHaveLength(0);
    from({ type: "widget-ready" });
    expect(sent[0]).toEqual({ type: "widget-start", inputs: { n: 1 }, callMs: Infinity });
    from({ type: "widget-mounted" });
    await frame.ready;
    const ask = (id: string, namespace: string, arg: object) =>
      from({ type: "service-call", id, payload: { namespace, procedure: "go", args: [arg] } });
    ask("1", "match", { a: 1 });
    ask("2", "admin", {});
    ask("3", "match", { a: "x".repeat(200) });
    await vi.waitFor(() => expect(sent).toHaveLength(4));
    expect(calls).toEqual([["match", "go", { a: 1 }]]);
    const got = Object.fromEntries(sent.slice(1).map((m) => [m.id, m.payload]));
    expect(got["1"]).toEqual({ result: 1 });
    expect(got["2"].error).toMatch(/not declared/);
    expect(got["3"].error).toMatch(/100 characters/);
    frame.unmount();
  });

  it("removes a frame that floods or replays its handshake", async () => {
    const stops: string[] = [];
    const { frame, from } = mount({ limits: { perSecond: 2 }, onStop: (r: string) => stops.push(r) });
    from({ type: "widget-ready" });
    from({ type: "widget-mounted" });
    await frame.ready;
    for (let i = 0; i < 200; i++) from({ type: "x" });
    expect(stops).toHaveLength(1);
    expect(frame.iframe.isConnected).toBe(false);
  });
});

describe("offline cache", () => {
  const d = make({ cache: true, ancestor: "https://app.test", css: "a::after{content:'<script>x</script>'}" });
  function store(res: () => Response, max = 1e7, total?: number) {
    const held = new Map<string, Response>();
    const inits: RequestInit[] = [];
    const k = (r: any) => (typeof r === "string" ? r : r.url);
    const cache = {
      match: async (r: any) => held.get(k(r))?.clone(),
      put: async (r: any, v: Response) => void held.set(k(r), v),
      keys: async () => [...held.keys()].map((u) => new Request(u)),
      delete: async (r: any) => held.delete(k(r)),
    } as unknown as Cache;
    const s = frameStore(cache, async (_, i) => (inits.push(i), res()), "https://f.test/c", max, total);
    return { ...s, inits };
  }
  const good = () => new Response(d.html, { headers: d.headers });

  it("stores public frames once, without credentials", async () => {
    const s = store(good);
    const saved = await s.save("/f/1");
    expect(saved).toEqual({ src: "https://f.test/f/1", bytes: d.html.length });
    await s.save("/f/1");
    expect(s.inits).toEqual([{ credentials: "omit", redirect: "error" }]);
    expect(await s.list()).toEqual([saved]);
    expect(await s.read("/f/1")).toBe(d.html);
    await s.remove("/f/1");
    await expect(s.read("/f/1")).rejects.toMatchObject({ code: "missing" });
  });

  it("caps the total and prunes to a kept set", async () => {
    const s = store(good, 1e7, d.html.length * 2);
    await s.save("/f/1");
    await s.save("/f/2");
    await expect(s.save("/f/3")).rejects.toMatchObject({ code: "quota" });
    expect((await s.prune(["/f/2"])).map((f) => f.src)).toEqual(["https://f.test/f/2"]);
    await s.save("/f/3");
    expect(await s.prune([])).toEqual([]);
    expect(await s.list()).toEqual([]);
  });

  it("gives failures stable codes", async () => {
    const code = (res: () => Response, max?: number) => store(res, max).save("/f/1").catch((e) => e.code);
    expect(await code(() => new Response("", { status: 404 }))).toBe("missing");
    expect(await code(() => new Response("", { status: 503 }))).toBe("unreachable");
    expect(await code(() => { throw new TypeError("offline"); })).toBe("unreachable");
    expect(await code(() => new Response(d.html, { headers: frameHeaders(d.headers, { cache: false }) }))).toBe("refused");
    expect(await code(good, 100)).toBe("too-large");
  });

  it("times out and removes its hidden page", async () => {
    const win = page();
    const cache = openFrameCache({ origin: "https://f.test", timeoutMs: 30 });
    const asked = cache.list();
    expect(win.document.querySelectorAll("iframe")).toHaveLength(1);
    await expect(asked).rejects.toMatchObject({ code: "unreachable" });
    await vi.waitFor(() => expect(win.document.querySelectorAll("iframe")).toHaveLength(0));
  });

  it("refuses private, altered, large, and foreign documents", async () => {
    const no = (res: () => Response, why: RegExp, max?: number) => expect(store(res, max).save("/f/1")).rejects.toThrow(why);
    await no(() => new Response(d.html, { headers: frameHeaders(d.headers, { cache: false }) }), /public/);
    await no(() => new Response(d.html.replace('"hi"', '"yo"'), { headers: d.headers }), /match/);
    await no(() => new Response(d.html.replace("connect-src 'none'", "connect-src *"), { headers: d.headers }), /not a frame/);
    await no(() => new Response(d.html, { headers: { ...d.headers, "content-security-policy": "default-src *" } }), /policy/);
    for (const extra of ["<script src=/x.js></script>", "<img src=x onerror=y()>", '<meta http-equiv="refresh" content="0">']) {
      await no(() => new Response(d.html.replace('<div id="root">', `${extra}<div id="root">`), { headers: d.headers }), /not a frame/);
      await no(() => new Response(d.html.replace("</head>", `${extra}</head>`), { headers: d.headers }), /not a frame/);
    }
    await no(() => new Response("", { status: 404 }), /404/);
    await no(good, /too large/, 100);
    await expect(store(good).save("https://other.test/f/1")).rejects.toThrow(/origin/);
  });

  it("serves a cache page and worker for named hosts", () => {
    const files = frameCacheFiles({ ancestor: "https://app.test", path: "/f/cache" });
    expect(Object.keys(files)).toEqual(["/f/cache", "/f/cache.js"]);
    expect(files["/f/cache"]!.headers["content-security-policy"]).toMatch(/frame-ancestors https:\/\/app\.test$/);
    const inner = /<script>([\s\S]*)<\/script>/.exec(files["/f/cache"]!.body)![1]!;
    expect(inner).not.toMatch(/<\/?script|<!--/i);
    expect(() => frameCacheFiles({ ancestor: "*" })).toThrow();
    expect(() => frameCacheFiles({ ancestor: "https://app.test", path: "//x" })).toThrow();
  });

  it("mounts a stored frame through the cache page", async () => {
    const win = page();
    expect(() => openFrameCache({ origin: "https://app.test" })).toThrow(/separate origin/);
    expect(() => openFrameCache({} as any)).toThrow(/separate origin/);
    const cache = openFrameCache({ origin: "https://f.test" });
    expect(() =>
      mountFrame({ target: win.document.body, src: "/f/1", cache: { ...cache, origin: "https://app.test" }, manifest: manifestFor("w") }),
    ).toThrow(/separate origin/);
    await expect(cache.save("https://other.test/1")).rejects.toThrow(/origin/);
    const frame = mountFrame({ target: win.document.body, src: "https://f.test/f/1", cache, manifest: manifestFor("w") });
    expect(frame.iframe.src).toBe("https://f.test/__patchwork/cache?show=%2Ff%2F1");
    const sent: any[] = [];
    const child = frame.iframe.contentWindow!;
    child.postMessage = ((m: any, to: string) => sent.push([m.type, to])) as any;
    const from = (data: unknown, origin: string) =>
      win.dispatchEvent(new win.MessageEvent("message", { data, origin, source: child }));
    from({ type: "cache-hello" }, "https://f.test");
    from({ type: "widget-ready" }, "null");
    expect(sent).toEqual([["cache-hello", "https://f.test"]]);
    from({ type: "widget-ready" }, "https://f.test");
    from({ type: "widget-mounted" }, "https://f.test");
    await frame.ready;
    frame.unmount();

    const gone = mountFrame({ target: win.document.body, src: "https://f.test/f/2", cache, manifest: manifestFor("w") });
    win.dispatchEvent(new win.MessageEvent("message", { data: { type: "cache-error", code: "missing", error: "no" }, origin: "https://f.test", source: gone.iframe.contentWindow }));
    await expect(gone.ready).rejects.toBeInstanceOf(FrameCacheError);
    await expect(gone.ready).rejects.toMatchObject({ code: "missing" });
  });
});

describe("inside the frame", () => {
  function open(extra: Partial<FrameDocumentOptions>) {
    const sent: any[] = [];
    const dom = new JSDOM(make(extra).html, {
      runScripts: "dangerously",
      virtualConsole: new VirtualConsole(),
      beforeParse(w: any) {
        w.postMessage = (m: any) => sent.push(m);
        w.MessageChannel = MessageChannel;
      },
    });
    const w = dom.window as any;
    const to = (data: unknown) => w.dispatchEvent(new w.MessageEvent("message", { data, source: w }));
    const seen = (type: string) => vi.waitFor(() => {
      const m = sent.find((x) => x.type === type);
      if (!m) throw new Error(`no ${type}: ${JSON.stringify(sent)}`);
      return m;
    });
    return { w, sent, to, seen, text: () => w.document.body.textContent };
  }

  it("renders, updates early and late, and calls the host", async () => {
    const f = open({
      code: view(`var s = R.useState(0); R.useEffect(function () { tools.match.move({ n: 1 }).then(s[1]); }, []);
        return R.createElement("p", null, p.label + ":" + s[0]);`),
    });
    await f.seen("widget-ready");
    f.to({ type: "widget-start", inputs: { label: "a" } });
    f.to({ type: "widget-inputs", inputs: { label: "b" } });
    await f.seen("widget-mounted");
    const c = await f.seen("service-call");
    expect(c.payload).toEqual({ namespace: "match", procedure: "move", args: [{ n: 1 }] });
    f.to({ type: "service-result", id: c.id, payload: { result: 7 } });
    f.to({ type: "widget-inputs", inputs: { label: "c" } });
    await vi.waitFor(() => expect(f.text()).toContain("c:7"));
    f.w.close();
  });

  it("extends the runtime and limits imports", async () => {
    const kit = `var rt = window.__patchwork; rt.modules.kit = { v: "k" };
      rt.onReveal = function (id) { rt.call("match", "reveal", { id: id }, { callMs: Infinity }); };`;
    const f = open({
      runtime: [reactRuntime(), kit],
      inputs: { label: "fixed" },
      code: view(`return require("kit").v + p.label;`),
    });
    f.to({ type: "widget-start", inputs: { label: "host" } });
    await f.seen("widget-mounted");
    expect(f.text()).toContain("kfixed");
    f.to({ type: "widget-reveal", id: "s" });
    expect((await f.seen("service-call")).payload.args).toEqual([{ id: "s" }]);
    f.w.close();

    const g = open({ imports: [] });
    g.to({ type: "widget-start", inputs: {} });
    expect((await g.seen("widget-error")).error).toMatch(/Cannot import react/);
    g.w.close();
  });

  it("reports an empty first render and later React errors", async () => {
    const f = open({ code: view('if (p.bad) throw new Error("late"); return null;') });
    f.to({ type: "widget-start", inputs: {} });
    await f.seen("widget-mounted");
    expect((await f.seen("widget-resize")).height).toBe(0);
    f.to({ type: "widget-inputs", inputs: { bad: true } });
    expect((await f.seen("widget-error")).error).toBe("late");
    f.w.close();
  });

  it("decides link handling when built", async () => {
    const click = async (links: boolean) => {
      const f = open({ links, code: 'window.__patchwork.links = true;' + view('return R.createElement("a", { href: "https://x.test" }, "x");') });
      f.to({ type: "widget-start", inputs: {} });
      await f.seen("widget-mounted");
      const e = new f.w.MouseEvent("click", { bubbles: true, cancelable: true });
      f.w.document.querySelector("a").dispatchEvent(e);
      f.w.close();
      return e.defaultPrevented;
    };
    expect(await click(false)).toBe(true);
    expect(await click(true)).toBe(false);
  });

  it("times out calls after the host's limit", async () => {
    const f = open({});
    f.to({ type: "widget-start", inputs: {}, callMs: 10 });
    await expect(f.w.tools.match.slow({})).rejects.toThrow(/timeout/);
    f.w.close();
  });
});
