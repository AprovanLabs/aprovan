// Stored frames outlive the release that built them. Each fixture holds a
// document and the messages it exchanged. frame-interim.json comes from the
// copy Zolvery used before 0.4. Never edit or delete one. When the
// output changes, bump the version and record another:
//   RECORD_FRAME_FIXTURE=1 pnpm test
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FORMATS } from "../frame/formats.js";
import { frameDocument, frameHeaders, manifestFor } from "../frame/index.js";
import { mountFrame } from "../frame/host.js";
import { checkFrame } from "../frame/stored.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
interface Fixture {
  html: string;
  headers: Record<string, string>;
  /** What the frame sent, in order. */
  sent: any[];
  /** What the host sent, in order. */
  received: any[];
}

const dir = new URL("./fixtures/", import.meta.url);
const pkg = JSON.parse(readFileSync(new URL("../../../package.json", dir), "utf8"));
const runtime = readFileSync(new URL("mini-react.txt", dir), "utf8");
const manifest = manifestFor("fixture", ["match"]);
const current = () =>
  frameDocument({
    runtime,
    code: 'module.exports = { __esModule: true, default: function (i) { tools.match.move({ n: 1 }); return i.label; } };',
    css: "p{color:red}",
    manifest,
    cache: true,
  });

const CSP = "content-security-policy";

function guest(html: string) {
  const sent: any[] = [];
  const dom = new JSDOM(html, {
    runScripts: "dangerously",
    virtualConsole: new VirtualConsole(),
    beforeParse(w: any) {
      w.postMessage = (m: any) => sent.push(JSON.parse(JSON.stringify(m)));
      w.ResizeObserver = class { observe() {} };
    },
  });
  const w = dom.window as any;
  const to = (data: unknown) => w.dispatchEvent(new w.MessageEvent("message", { data, source: w }));
  return { w, sent, to };
}

function host() {
  const { window: win } = new JSDOM("<!doctype html><body></body>", { url: "https://app.test/" }) as any;
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", win.document);
  vi.stubGlobal("location", win.location);
  const seen: any[] = [];
  const sent: any[] = [];
  const frame = mountFrame({
    target: win.document.body,
    src: "/f/1",
    manifest,
    inputs: { label: "hello" },
    call: (...a) => (seen.push(["call", ...a]), 7),
    onResize: (h) => seen.push(["resize", h]),
    onError: (e) => seen.push(["error", e]),
  });
  const child = frame.iframe.contentWindow!;
  child.postMessage = ((m: any) => sent.push(JSON.parse(JSON.stringify(m)))) as any;
  const from = (data: unknown) => win.dispatchEvent(new win.MessageEvent("message", { data, origin: "null", source: child }));
  return { frame, seen, sent, from };
}

const settle = () => new Promise((r) => setTimeout(r, 50));
const has = (list: any[], type: string) => list.find((m) => m.type === type);

async function record(doc: { html: string; headers: Record<string, string> }): Promise<Fixture> {
  const g = guest(doc.html);
  const h = host();
  let a = 0;
  let b = 0;
  const pump = async () => {
    for (let i = 0; i < 4; i++) {
      while (a < g.sent.length) h.from(g.sent[a++]);
      while (b < h.sent.length) g.to(h.sent[b++]);
      await settle();
    }
  };
  await pump();
  await h.frame.ready;
  if (!has(g.sent, "service-call")) void g.w.tools.match.move({ n: 1 });
  h.frame.update({ label: "again" });
  await pump();
  g.w.dispatchEvent(new g.w.ErrorEvent("error", { message: "late", error: new Error("late") }));
  await pump();
  g.w.close();
  h.frame.unmount();
  vi.unstubAllGlobals();
  return { html: doc.html, headers: doc.headers, sent: g.sent, received: h.sent };
}

afterEach(() => vi.unstubAllGlobals());

  const mine = new URL(`frame-${pkg.version}.json`, dir);
if (process.env.RECORD_FRAME_FIXTURE) {
  // Recorded before the tests below list the fixtures.
  writeFileSync(mine, `${JSON.stringify(await record(current()), null, 1)}\n`);
}
const names = readdirSync(dir).filter((n) => n.endsWith(".json")).sort();

it("has a fixture for the current output", () => {
  const f: Fixture = JSON.parse(readFileSync(mine, "utf8"));
  expect(current().html, "Frame output changed. Bump the version and record a new fixture.").toBe(f.html);
  expect(current().headers).toEqual(f.headers);
});

describe.each(names)("%s", (name) => {
  const f: Fixture = JSON.parse(readFileSync(new URL(name, dir), "utf8"));

  it("can still be served and stored", async () => {
    await checkFrame(f.html, f.headers[CSP]!);
    const moved = frameHeaders(f.headers, { ancestor: "https://app.test", cache: true });
    await checkFrame(f.html, moved[CSP]!);
  });

  it("is still understood by the host", async () => {
    const h = host();
    for (const m of f.sent) h.from(m);
    await h.frame.ready;
    await settle();
    for (const kind of ["call", "resize", "error"]) {
      if (kind !== "resize" || has(f.sent, "widget-resize")) expect(h.seen.map((s) => s[0])).toContain(kind);
    }
    expect(has(h.sent, "service-result").payload).toEqual({ result: 7 });
    h.frame.unmount();
  });

  it("still understands the host", async () => {
    const g = guest(f.html);
    const h = host();
    h.from({ type: "widget-ready" });
    g.to(has(h.sent, "widget-start"));
    await vi.waitFor(() => expect(has(g.sent, "widget-mounted")).toBeTruthy());
    expect(g.w.document.getElementById("root").textContent).toBe("hello");
    const answer = g.w.tools.match.move({});
    const id = g.sent.at(-1).id;
    g.to({ ...has(f.received, "service-result"), id });
    expect(await answer).toBe(7);
    g.w.close();
    h.frame.unmount();
  });
});

it("keeps reading an older format after a newer one exists", async () => {
  const f: Fixture = JSON.parse(readFileSync(new URL(names[0]!, dir), "utf8"));
  const formats = FORMATS as (typeof FORMATS)[number][];
  const old = formats[0]!;
  formats.unshift({
    policy: (h, w) => `${old.policy(h, w)}; webrtc 'block'`,
    layout: (p, c, s) => `${old.layout(p, c, s)}\n`,
    scripts: () => null,
  });
  try {
    const moved = frameHeaders(f.headers, { ancestor: "https://app.test" });
    expect(moved[CSP]).not.toContain("webrtc");
    await checkFrame(f.html, moved[CSP]!);
  } finally {
    formats.shift();
  }
});
