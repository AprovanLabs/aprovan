// node --test infra/aws/login/login.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { APPS } from "./apps.mjs";
import { favicon, lockup } from "./lockup.mjs";
import { parseArgs, plan, run } from "./login.mjs";
import { branding, CATEGORIES, settings, THEME } from "./style.mjs";

const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="5"/></svg>';
const shipped = (name) => readFileSync(new URL(`./logos/${name}`, import.meta.url), "utf8");
const image = (b, category) => Buffer.from(b.Assets.find((a) => a.Category === category).Bytes, "base64").toString();

const apps = {
  one: { title: "One", logo: "aprovan.svg", icon: "aprovan-icon.svg", pool: "us-east-2_a", clients: ["a"] },
  two: { title: "Two", logo: "laurelin.svg", pool: "us-east-2_a", clients: ["/two", "/later"] },
  three: { title: "Three", logo: "zolvery.svg", pool: "eu-west-1_b", clients: ["c"] },
};

function fake() {
  const style = (id) => ({ ManagedLoginBrandingId: id, UseCognitoProvidedValues: true });
  const w = { version: 2, params: { "/two": "b" }, styles: { a: style("s-a"), b: style("s-b"), c: style("s-c") }, writes: [] };
  w.aws = (service, command, input, region) => {
    if (input.UserPoolId) assert.equal(region, input.UserPoolId.split("_")[0]);
    switch (command) {
      case "get-parameter":
        if (!w.params[input.Name]) throw new Error("An error occurred (ParameterNotFound)");
        return { Parameter: { Value: w.params[input.Name] } };
      case "describe-user-pool": return { UserPool: { Name: "pool", Domain: "dom" } };
      case "describe-user-pool-domain": return { DomainDescription: { ManagedLoginVersion: w.version } };
      case "describe-user-pool-client":
        return { UserPoolClient: { ClientId: input.ClientId, ClientName: input.ClientId, AllowedOAuthFlowsUserPoolClient: input.ClientId !== "api" } };
      case "describe-managed-login-branding-by-client":
        if (!w.styles[input.ClientId]) throw new Error("An error occurred (ResourceNotFoundException)");
        return { ManagedLoginBranding: structuredClone(w.styles[input.ClientId]) };
      case "update-managed-login-branding": {
        w.writes.push(input.ManagedLoginBrandingId);
        const s = Object.values(w.styles).find((x) => x.ManagedLoginBrandingId === input.ManagedLoginBrandingId);
        // Cognito replaces settings, keeps assets, and reorders both.
        if (input.UseCognitoProvidedValues) {
          assert.ok(!input.Settings && !input.Assets);
          s.UseCognitoProvidedValues = true;
          delete s.Settings;
        } else {
          s.UseCognitoProvidedValues = false;
          s.Settings = Object.fromEntries(Object.entries(input.Settings).reverse());
          const held = new Map((s.Assets ?? []).map((a) => [a.Category, a]));
          for (const a of input.Assets) a.Bytes ? held.set(a.Category, a) : held.delete(a.Category);
          s.Assets = [...held.values()].reverse();
        }
        return {};
      }
      default: throw new Error(`unexpected ${command}`);
    }
  };
  w.go = (command, names = Object.keys(apps), options = {}, apply = true) => {
    const out = [];
    run(plan(w.aws, command, names, options, apps), apply, (l) => out.push(l));
    return out.join("\n");
  };
  return w;
}

test("every app builds, and apps differ only in logo and icon", () => {
  const built = Object.values(APPS).map((app) => {
    assert.match(app.pool, /^[a-z0-9-]+_[0-9a-zA-Z]+$/);
    assert.ok(app.clients.length);
    return branding({ title: app.title, logo: shipped(app.logo), icon: app.icon && shipped(app.icon) });
  });
  const shared = (b) => b.Assets.filter((a) => !["FORM_LOGO", "FAVICON_SVG"].includes(a.Category));
  for (const b of built) {
    assert.deepEqual(b.Settings, built[0].Settings);
    assert.deepEqual(shared(b), shared(built[0]));
  }
  assert.equal(new Set(built.map((b) => image(b, "FORM_LOGO"))).size, built.length);
  assert.deepEqual(built[0].Assets.map((a) => a.Category), CATEGORIES);
});

test("settings use Cognito's color format and leave sign-in methods alone", () => {
  const s = settings();
  assert.equal(s.categories.auth, undefined);
  const walk = (v, k = "") => {
    if (v && typeof v === "object") for (const [n, x] of Object.entries(v)) walk(x, n);
    else if (/color$/i.test(k)) assert.match(v, /^[0-9a-f]{8}$/, k);
  };
  walk(s);
});

test("the lockup fits the size Cognito accepts", () => {
  for (const title of ["A", "Café", "Aprovan Workspace", "A Somewhat Longer Name", "R&D"]) {
    const out = lockup(title, LOGO, THEME);
    const [, w, h] = /^<svg[^>]* width="(\d+)" height="(\d+)"/.exec(out).map(Number);
    assert.ok(w / h >= 1 && w / h <= 4);
    const x = Number(/<svg x="([\d.]+)"/.exec(out)[1]);
    assert.ok(x >= 0 && x < w / 2);
    assert.ok(!out.includes("<text"));
  }
  assert.match(lockup("R&D", LOGO, THEME), /<title>R&amp;D<\/title>/);
});

test("the lockup refuses what it can't draw", () => {
  assert.throws(() => lockup("  ", LOGO, THEME), /empty/);
  assert.throws(() => lockup("日本", LOGO, THEME), /"日"/);
  assert.throws(() => lockup("An extremely long application name indeed", LOGO, THEME), /too long/);
  assert.throws(() => lockup("A", "not svg", THEME), /SVG file/);
  assert.throws(() => lockup("A", "<svg><g/></svg>", THEME), /viewBox/);
});

test("logos keep their inherited paint and lose attributes Cognito refuses", () => {
  const file = `<?xml version="1.0"?><!-- x --><svg width="20" height="10" fill="none" stroke="red" role="img" aria-hidden="true" xmlns="http://www.w3.org/2000/svg"><title>old</title><path d="M0 0h5"/></svg>`;
  const out = lockup("A", file, THEME);
  assert.match(out, /viewBox="0 0 20 10" fill="none" stroke="red"><path/);
  assert.doesNotMatch(out, /role|aria|old|<!--/);
  assert.match(favicon(file), /viewBox="0 -5 20 20"><g fill="none" stroke="red">/);
});

test("apply previews, applies once, and reset undoes it", () => {
  const w = fake();
  assert.match(w.go("apply", undefined, {}, false), /Would: Style a[\s\S]*--yes/);
  assert.deepEqual(w.writes, []);
  w.go("apply");
  assert.deepEqual(w.writes, ["s-a", "s-b", "s-c"]);
  assert.equal(w.go("apply"), "Nothing to change");
  assert.match(w.go("apply", ["one"], { title: "Other" }), /Restyle a .*"Other"/);
  assert.match(image(w.styles.a, "FORM_LOGO"), /<title>Other<\/title>/);
  w.go("reset");
  assert.ok(Object.values(w.styles).every((s) => s.UseCognitoProvidedValues && !s.Assets.length));
  assert.equal(w.go("reset"), "Nothing to change");
  w.go("apply");
  assert.ok(Object.values(w.styles).every((s) => !s.UseCognitoProvidedValues));
});

test("--client and --logo replace the configured ones", () => {
  const dir = mkdtempSync(join(tmpdir(), "login-test-"));
  try {
    const file = join(dir, "l.svg");
    writeFileSync(file, LOGO);
    const w = fake();
    w.go("apply", ["one"], { client: "c", pool: "us-west-2_z", logo: file });
    assert.deepEqual(w.writes, ["s-c"]);
    assert.match(image(w.styles.c, "FORM_LOGO"), /<circle cx="5"/);
    assert.match(image(w.styles.c, "FAVICON_SVG"), /<circle cx="5"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a problem with any app stops the run before changes", () => {
  const w = fake();
  delete w.styles.c;
  assert.throws(() => w.go("apply"), /no sign-in style/);
  assert.deepEqual(w.writes, []);
  assert.throws(() => w.go("apply", ["one"], { client: "api" }), /no sign-in page/);
  assert.throws(() => w.go("apply", ["toString"]), /no app named/);
  assert.throws(() => w.go("apply", ["one"], { client: "a", pool: "nope" }), /not a user pool id/);
  w.params = {};
  assert.throws(() => w.go("apply", ["two"]), /no sign-in client/);
  w.styles.c = w.styles.a;
  assert.throws(() => w.go("apply", ["one", "three"]), /shares a style/);
  w.version = 1;
  assert.throws(() => w.go("apply", ["one"]), /managed login/);
});

test("arguments are checked", () => {
  assert.deepEqual(parseArgs(["apply", "one", "--yes", "--title", "Hi there"]), {
    command: "apply", apply: true, rest: ["one"], options: { title: "Hi there" },
  });
  for (const bad of [
    [], ["nope"], ["apply", "--title", "x"], ["apply", "one", "two", "--client", "a"],
    ["apply", "one", "--pool", "us-east-2_a"], ["apply", "one", "--client", ""],
    ["apply", "one", "--client", "a", "--pool", ""], ["apply", "one", "--pool"],
    ["reset", "one", "--title", "x"], ["preview", "one"], ["apply", "--force"],
  ]) assert.throws(() => parseArgs(bad), undefined, bad.join(" "));
});

test("preview needs no AWS", () => {
  const dir = mkdtempSync(join(tmpdir(), "login-test-"));
  try {
    const file = join(dir, "p.svg");
    const script = fileURLToPath(new URL("./login.mjs", import.meta.url));
    const r = spawnSync(process.execPath, [script, "preview", "zolvery", file, "--title", "Hello"], { env: { PATH: dir }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(file, "utf8"), /<title>Hello<\/title>/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
