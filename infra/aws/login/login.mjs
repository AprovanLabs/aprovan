#!/usr/bin/env node
// Gives Cognito's managed sign-in pages the Aprovan look, with each app's own
// logo and title. Changes only sign-in styles. See README.md.
// Needs Node 20+ and the AWS CLI.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { APPS } from "./apps.mjs";
import { lockup } from "./lockup.mjs";
import { branding, CATEGORIES, THEME } from "./style.mjs";

const USAGE = `Usage: node infra/aws/login/login.mjs <command>
  apply [APP...]          Give every app, or the named ones, this style
  reset [APP...]          Return them to Cognito's default style
  preview APP FILE.svg    Write the app's logo and title to a file

  --yes                   Apply the change. Without it, only show it
  --title TEXT            With one app: show this title
  --logo FILE.svg         With one app: show this logo
  --client ID             With one app: style only this client
  --pool POOL             With --client: the pool that holds it

Apps: ${Object.keys(APPS).join(", ")}`;

const fail = (message) => {
  throw new Error(message);
};
const unless = (pattern, run) => {
  try {
    return run();
  } catch (e) {
    if (pattern.test(e.message)) return undefined;
    throw e;
  }
};

const shipped = (name) => readFileSync(new URL(`./logos/${name}`, import.meta.url), "utf8");

function brand(app, { title, logo } = {}) {
  if (logo) return { title: title ?? app.title, logo: readFileSync(logo, "utf8") };
  return { title: title ?? app.title, logo: shipped(app.logo), icon: app.icon && shipped(app.icon) };
}

const key = (a) => `${a.Category}/${a.ColorMode}/${a.ResourceId ?? ""}`;
const canonical = (v) =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === "object"
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]))
      : v;

function matches(have, want) {
  if (have.UseCognitoProvidedValues) return false;
  if (JSON.stringify(canonical(have.Settings ?? {})) !== JSON.stringify(canonical(want.Settings))) return false;
  const held = new Map((have.Assets ?? []).map((a) => [key(a), a]));
  return want.Assets.every((a) => held.get(key(a))?.Bytes === a.Bytes && held.get(key(a)).Extension === a.Extension);
}

/** Works out every change before making any. */
export function plan(aws, command, names, options = {}, apps = APPS) {
  const steps = [];
  const seen = new Map();
  for (const name of names) {
    const app = Object.hasOwn(apps, name) ? apps[name] : fail(`no app named ${name}\n${USAGE}`);
    const pool = options.pool ?? app.pool;
    if (!/^[a-z0-9-]+_[0-9a-zA-Z]+$/.test(pool)) fail(`${pool} is not a user pool id`);
    const region = pool.split("_")[0];
    const call = (op, input = {}) => aws("cognito-idp", op, { UserPoolId: pool, ...input }, region);
    const want = command === "apply" ? branding(brand(app, options)) : undefined;

    const { UserPool: info } = call("describe-user-pool");
    const domain = info.CustomDomain ?? info.Domain ?? fail(`pool ${pool} has no sign-in domain`);
    const { DomainDescription: d } = aws("cognito-idp", "describe-user-pool-domain", { Domain: domain }, region);
    if (d?.ManagedLoginVersion !== 2) fail(`sign-in domain ${domain} doesn't use managed login`);

    const ids = (options.client ? [options.client] : app.clients)
      .map((id) =>
        id.startsWith("/") ? unless(/ParameterNotFound/, () => aws("ssm", "get-parameter", { Name: id }, region).Parameter.Value) : id,
      )
      .filter(Boolean);
    if (!ids.length) fail(`${name} has no sign-in client yet`);

    for (const ClientId of ids) {
      const client = call("describe-user-pool-client", { ClientId }).UserPoolClient;
      const label = `${client.ClientName} (${ClientId}) in ${info.Name}`;
      if (!client.AllowedOAuthFlowsUserPoolClient) fail(`${label} has no sign-in page`);
      // Creating a style would open a sign-in page, so only existing ones change.
      const have =
        unless(/ResourceNotFound/, () => call("describe-managed-login-branding-by-client", { ClientId }).ManagedLoginBranding) ??
        fail(`${label} has no sign-in style; see "A new client" in README.md`);
      const { ManagedLoginBrandingId } = have;
      if (seen.has(ManagedLoginBrandingId)) {
        if (seen.get(ManagedLoginBrandingId) !== name)
          fail(`${label} shares a style with ${seen.get(ManagedLoginBrandingId)}; give it its own in the Cognito console`);
        continue;
      }
      seen.set(ManagedLoginBrandingId, name);
      const update = (input) => () => call("update-managed-login-branding", { ManagedLoginBrandingId, ...input });
      if (want && !matches(have, want)) {
        const what = have.UseCognitoProvidedValues ? "Style" : "Restyle";
        steps.push([`${what} ${label} as "${options.title ?? app.title}"`, update(want)]);
      } else if (!want) {
        // Cognito keeps images after a reset and goes on showing the tab icon.
        // Sending an image without bytes removes it.
        const ours = (have.Assets ?? [])
          .filter((a) => a.ColorMode === "LIGHT" && CATEGORIES.includes(a.Category))
          .map(({ Category, ColorMode, Extension }) => ({ Category, ColorMode, Extension }));
        if (have.UseCognitoProvidedValues && !ours.length) continue;
        steps.push([
          `Return ${label} to Cognito's default style`,
          () => {
            if (ours.length) update({ Settings: have.Settings ?? {}, Assets: ours })();
            update({ UseCognitoProvidedValues: true })();
          },
        ]);
      }
    }
  }
  return steps;
}

export function run(steps, apply, log = console.log) {
  for (const [what, act] of steps) {
    log(`${apply ? "" : "Would: "}${what}`);
    if (apply) act();
  }
  if (!steps.length) log("Nothing to change");
  else if (!apply) log("Run again with --yes to apply");
}

/** Runs one AWS CLI command. */
function aws(service, command, input, region) {
  const dir = mkdtempSync(join(tmpdir(), "login-"));
  try {
    const file = join(dir, "in.json");
    writeFileSync(file, JSON.stringify(input), { mode: 0o600 });
    const r = spawnSync(
      "aws",
      [service, command, "--cli-input-json", `file://${file}`, "--region", region, "--output", "json", "--no-cli-pager"],
      { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, env: { ...process.env, AWS_PAGER: "" } },
    );
    if (r.error) fail(`could not run the AWS CLI: ${r.error.message}`);
    if (r.status !== 0) fail(`${command}: ${r.stderr.trim()}`);
    return r.stdout.trim() ? JSON.parse(r.stdout) : {};
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function parseArgs([command, ...args]) {
  const allowed = { apply: ["title", "logo", "client", "pool"], reset: ["client", "pool"], preview: ["title", "logo"] };
  if (!Object.hasOwn(allowed, command)) fail(USAGE);
  let apply = false;
  const rest = [];
  const options = {};
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "--yes" && command !== "preview") apply = true;
    else if (a.startsWith("--") && allowed[command].includes(a.slice(2))) {
      const v = args[(i += 1)];
      // An empty value, say from a failed command, must not fall back to production.
      if (!v?.trim() || v.startsWith("--")) fail(`${a} needs a value`);
      options[a.slice(2)] = v;
    } else if (a.startsWith("-") || !a.trim()) fail(USAGE);
    else rest.push(a);
  }
  if (command === "preview") {
    if (rest.length !== 2) fail(USAGE);
  } else if (Object.keys(options).length && rest.length !== 1) fail(`those options work with exactly one app\n${USAGE}`);
  if (options.pool && !options.client) fail("--pool needs --client");
  return { command, apply, rest, options };
}

function main(argv) {
  const { command, apply, rest, options } = parseArgs(argv);
  if (command === "preview") {
    const [name, file] = rest;
    const app = Object.hasOwn(APPS, name) ? APPS[name] : fail(`no app named ${name}\n${USAGE}`);
    const { title, logo } = brand(app, options);
    writeFileSync(file, lockup(title, logo, THEME));
    return console.log(`Wrote ${file}`);
  }
  run(plan(aws, command, rest.length ? [...new Set(rest)] : Object.keys(APPS), options), apply);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
