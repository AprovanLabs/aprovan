#!/usr/bin/env node
// Google sign-in for chosen accounts in the shared Cognito pool.
// See README.md. Needs Node 20+ and the AWS CLI.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { aws, connect } from "../mfa/mfa.mjs";
import { GROUP } from "./trigger/index.mjs";

const USAGE = `Usage: node infra/aws/google/google.mjs <command>
  status                     Show what is set up and who may use it
  setup [--google FILE]      Add Google to the pool and to the sign-in pages
  allow EMAIL                Let one existing account sign in with Google
  revoke EMAIL               Take that away again
  off                        Remove Google from every sign-in page

  --yes                      Apply the change. Without it, only show it
  --client ID                With setup: also offer Google on this client`;

const GOOGLE = "Google";
const GATE = /:function:aprovan-prd-use2-google-gate$/;
/** Besides Laurelin's recorded client. */
export const CLIENTS = ["51vehsmf7pvm26nusnjkaei1hk"]; // Workspace

const MAPPING = { email: "email", email_verified: "email_verified", username: "sub" };
const SCOPES = "openid email";

// update-user-pool-client resets whatever it isn't given.
const KEPT = [
  "ClientId", "ClientName", "RefreshTokenValidity", "AccessTokenValidity", "IdTokenValidity",
  "TokenValidityUnits", "ReadAttributes", "WriteAttributes", "ExplicitAuthFlows",
  "SupportedIdentityProviders", "CallbackURLs", "LogoutURLs", "DefaultRedirectURI",
  "AllowedOAuthFlows", "AllowedOAuthFlowsUserPoolClient", "AllowedOAuthScopes",
  "AnalyticsConfiguration", "PreventUserExistenceErrors", "EnableTokenRevocation",
  "EnablePropagateAdditionalUserContextData", "AuthSessionValidity", "RefreshTokenRotation",
];
const READ_ONLY = ["UserPoolId", "ClientSecret", "LastModifiedDate", "CreationDate", "ClientType"];

const fail = (message) => {
  throw new Error(message);
};
const same = (a = [], b = []) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const attr = (list, name) => list?.find((a) => a.Name === name)?.Value;
const links = (list) => JSON.parse(attr(list, "identities") ?? "[]");

function missing(run) {
  try {
    return run();
  } catch (e) {
    if (/ResourceNotFound/.test(e.message)) return undefined;
    throw e;
  }
}

function all(c, command, key, input = {}, token = "NextToken", limit = { MaxResults: 60 }) {
  const out = [];
  let next;
  do {
    const page = c.call(command, { ...input, ...limit, ...(next && { [token]: next }) });
    out.push(...(page[key] ?? []));
    next = page[token];
  } while (next);
  return out;
}

const redirectUri = (c) => `https://${c.info.Domain}.auth.${c.region}.amazoncognito.com/oauth2/idpresponse`;
const guarded = (c) => GATE.test(c.info.LambdaConfig?.PreSignUp ?? "");
const provider = (c) => missing(() => c.call("describe-identity-provider", { ProviderName: GOOGLE }).IdentityProvider);
const group = (c) => missing(() => c.call("get-group", { GroupName: GROUP }).Group);
const members = (c) =>
  group(c) ? all(c, "list-users-in-group", "Users", { GroupName: GROUP }, "NextToken", { Limit: 60 }) : [];
const describe = (c, ClientId) => c.call("describe-user-pool-client", { ClientId }).UserPoolClient;
const offers = (client) => (client.SupportedIdentityProviders ?? []).includes(GOOGLE);

function withProviders(client, providers) {
  const odd = Object.keys(client).filter((k) => !KEPT.includes(k) && !READ_ONLY.includes(k));
  if (odd.length) fail(`client ${client.ClientName} has settings this script would drop: ${odd.join(", ")}`);
  const kept = Object.fromEntries(KEPT.filter((k) => client[k] !== undefined).map((k) => [k, client[k]]));
  return { ...kept, SupportedIdentityProviders: providers };
}

function run(steps, apply, log) {
  for (const [what, act] of steps) {
    log(`${apply ? "" : "Would: "}${what}`);
    if (apply) act();
  }
  if (!steps.length) log("Nothing to change");
  else if (!apply) log("Run again with --yes to apply");
  return apply || !steps.length;
}

/** Reads the JSON file Google Cloud downloads for a web client. */
export function credentials(text) {
  let web;
  try {
    web = JSON.parse(text).web;
  } catch {
    // The parser's message can quote the file.
    fail("that file is not JSON");
  }
  if (!web) fail("that file is not for a Google OAuth client of type Web application");
  if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(web.client_id ?? "")) fail("that file has no Google client id");
  if (!/^[\w-]{10,128}$/.test(web.client_secret ?? "")) fail("that file has no client secret");
  return { id: web.client_id, secret: web.client_secret, redirects: web.redirect_uris ?? [] };
}

export function setup(c, apply, log = console.log, { google, extra = [], clients = CLIENTS } = {}) {
  const uri = redirectUri(c);
  log(`Google redirect URI: ${uri}`);
  if (!guarded(c)) {
    const why = "the pool lacks the trigger that keeps strangers out; deploy the main stack first (infra/aws/core.sh deploy main)";
    if (apply) fail(why);
    log(`First: ${why}`);
  }
  // Cognito can take 70 seconds to start calling a new trigger.
  if (guarded(c) && Date.now() - Date.parse(c.info.LastModifiedDate) < 75_000) {
    const why = "the pool changed moments ago; wait a minute so the trigger is in effect";
    if (apply) fail(why);
    log(`First: ${why}`);
  }
  if (c.domain.ManagedLoginVersion !== 2) fail("run infra/aws/mfa/mfa.mjs setup --yes first");
  if (google && !google.redirects.includes(uri)) fail(`the Google client does not list the redirect URI ${uri}`);

  const steps = [];
  if (!group(c))
    steps.push([
      `Create group ${GROUP} for the accounts allowed to use Google`,
      () => c.call("create-group", { GroupName: GROUP, Description: "May sign in with Google" }),
    ]);

  const have = provider(c);
  const settings = google && {
    ProviderName: GOOGLE,
    ProviderDetails: { client_id: google.id, client_secret: google.secret, authorize_scopes: SCOPES },
    AttributeMapping: MAPPING,
  };
  if (!have) {
    if (!google) fail("give the file downloaded from Google Cloud with --google FILE");
    steps.push([
      `Add Google sign-in with client ${google.id}`,
      () => c.call("create-identity-provider", { ...settings, ProviderType: GOOGLE }),
    ]);
  } else {
    if (have.ProviderType !== GOOGLE) fail(`the provider named ${GOOGLE} is of type ${have.ProviderType}`);
    if (Object.keys(have.AcrMapping ?? {}).length) fail("the Google provider maps authentication levels; remove that first");
    const d = have.ProviderDetails ?? {};
    const m = have.AttributeMapping ?? {};
    const drift =
      !same(Object.keys(m), Object.keys(MAPPING)) ||
      Object.entries(MAPPING).some(([k, v]) => m[k] !== v) ||
      !same((d.authorize_scopes ?? "").split(" "), SCOPES.split(" "));
    const changed = google && (d.client_id !== google.id || d.client_secret !== google.secret);
    if (drift && !google) fail("the Google provider's settings differ; give --google FILE to restore them");
    if (drift || changed)
      steps.push([
        `Update Google sign-in to client ${google.id}`,
        () => c.call("update-identity-provider", settings),
      ]);
  }

  const laurelin = c.recorded() ?? fail("no recorded Laurelin client; run infra/aws/mfa/mfa.mjs setup --yes first");
  for (const id of new Set([laurelin, ...clients, ...extra])) {
    const client = describe(c, id);
    if (!client.AllowedOAuthFlowsUserPoolClient) fail(`client ${client.ClientName} has no sign-in page`);
    // Such clients, like the one for Laurelin's MFA setup, need a password sign-in.
    if ((client.AllowedOAuthScopes ?? []).includes("aws.cognito.signin.user.admin") || !client.AllowedOAuthScopes?.length)
      fail(`client ${client.ClientName} can change accounts, so it stays password only`);
    if (same(client.SupportedIdentityProviders, ["COGNITO", GOOGLE])) continue;
    if (!same(client.SupportedIdentityProviders, ["COGNITO"]))
      fail(`client ${client.ClientName} uses other providers: ${(client.SupportedIdentityProviders ?? []).join(", ")}`);
    const update = withProviders(client, ["COGNITO", GOOGLE]);
    steps.push([`Offer Google on ${client.ClientName}`, () => c.call("update-user-pool-client", update)]);
  }
  if (run(steps, apply, log) && steps.length) log("Now allow someone with: allow EMAIL --yes");
}

function account(c, Username) {
  return missing(() => c.call("admin-get-user", { Username })) ?? fail(`no account for ${Username}`);
}

export function allow(c, email, apply, log = console.log) {
  if (!guarded(c) || !provider(c) || !group(c)) fail("run setup --yes first");
  const user = account(c, email);
  if (!user.Enabled || user.UserStatus !== "CONFIRMED") fail(`${email} must be enabled and have signed in once`);
  if (attr(user.UserAttributes, "email_verified") !== "true") fail(`${email} is not verified`);
  const linked = links(user.UserAttributes);
  if (linked.some((l) => l.providerName !== GOOGLE)) fail(`${email} is linked to another provider`);
  const list = members(c);
  const mine = list.some((u) => u.Username === user.Username);
  const twin = list.find(
    (u) => u.Username !== user.Username && attr(u.Attributes, "email")?.toLowerCase() === email.toLowerCase(),
  );
  if (twin) fail(`${attr(twin.Attributes, "email")} differs only in case and is already allowed`);
  const steps = mine
    ? []
    : [[
        `Let ${email} sign in with the Google account of that address, without a Cognito code`,
        () => c.call("admin-add-user-to-group", { Username: user.Username, GroupName: GROUP }),
      ]];
  if (run(steps, apply, log) && !linked.length) log("The link is made the first time they sign in with Google.");
}

export function revoke(c, email, apply, log = console.log) {
  const user = account(c, email);
  const { Username } = user;
  const steps = [];
  // Leaving the group first stops the trigger from linking again.
  if (members(c).some((u) => u.Username === Username))
    steps.push([
      `Take ${email} out of group ${GROUP}`,
      () => c.call("admin-remove-user-from-group", { Username, GroupName: GROUP }),
    ]);
  for (const l of links(user.UserAttributes).filter((l) => l.providerName === GOOGLE))
    steps.push([
      `Unlink the Google account of ${email}`,
      () =>
        c.call("admin-disable-provider-for-user", {
          User: { ProviderName: GOOGLE, ProviderAttributeName: "Cognito_Subject", ProviderAttributeValue: l.userId },
        }),
    ]);
  if (steps.length)
    steps.push([`Sign ${email} out of Cognito`, () => c.call("admin-user-global-sign-out", { Username })]);
  run(steps, apply, log);
}

export function off(c, apply, log = console.log) {
  const steps = [];
  for (const { ClientId } of all(c, "list-user-pool-clients", "UserPoolClients")) {
    const client = describe(c, ClientId);
    if (!offers(client)) continue;
    const rest = client.SupportedIdentityProviders.filter((p) => p !== GOOGLE);
    if (!rest.length) fail(`client ${client.ClientName} offers only Google`);
    const update = withProviders(client, rest);
    steps.push([`Stop offering Google on ${client.ClientName}`, () => c.call("update-user-pool-client", update)]);
  }
  run(steps, apply, log);
}

export function status(c, log = console.log) {
  const have = provider(c);
  log(`Redirect URI  ${redirectUri(c)}`);
  log(`Trigger       ${guarded(c) ? "in place" : "missing"}`);
  log(`Google        ${have ? have.ProviderDetails?.client_id : "not set up"}`);
  const on = all(c, "list-user-pool-clients", "UserPoolClients")
    .map((x) => describe(c, x.ClientId))
    .filter(offers)
    .map((x) => x.ClientName);
  log(`Offered on    ${on.join(", ") || "nothing"}`);
  for (const u of members(c))
    log(`Allowed       ${attr(u.Attributes, "email")} (${links(u.Attributes).length ? "linked" : "waiting for first sign-in"})`);
  for (const u of all(c, "list-users", "Users", {}, "PaginationToken", { Limit: 60 }))
    if (u.UserStatus === "EXTERNAL_PROVIDER") log(`Unexpected    ${u.Username} was created by a provider`);
}

function main([command, ...args]) {
  let apply = false;
  let file;
  const rest = [];
  const extra = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "--yes") apply = true;
    else if (a === "--google" || a === "--client") {
      const v = args[(i += 1)];
      if (!v?.trim() || v.startsWith("-") || command !== "setup") fail(USAGE);
      if (a === "--client") extra.push(v);
      else file = v;
    } else if (a.startsWith("-")) fail(USAGE);
    else rest.push(a);
  }
  const wants = { status: 0, setup: 0, allow: 1, revoke: 1, off: 0 };
  if (!Object.hasOwn(wants, command) || rest.length !== wants[command]) fail(USAGE);
  const google = file && credentials(readFileSync(file, "utf8"));
  const c = connect(aws, "us-east-2");
  if (command === "status") status(c);
  else if (command === "setup") setup(c, apply, console.log, { google, extra });
  else if (command === "allow") allow(c, rest[0], apply);
  else if (command === "revoke") revoke(c, rest[0], apply);
  else off(c, apply);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
