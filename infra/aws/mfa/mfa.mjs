#!/usr/bin/env node
// Optional authenticator-app MFA in the shared Cognito pool, and a client of
// its own for Laurelin. See README.md. Needs Node 20+ and the AWS CLI.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";

const USAGE = `Usage: node infra/aws/mfa/mfa.mjs <command>
  setup [--yes]          Show, or apply, the pool and client changes
  invites [--yes]        Show, or create, the client for Laurelin's setup page
  enroll EMAIL           Set up an authenticator app for one person
  reset EMAIL --yes      Remove a lost authenticator
  rollback --yes         Return the sign-in pages to the classic hosted UI

  --client ID            With setup: also style this client
  --rehearse POOL        Work in a throwaway pool named mfa-rehearsal
  --origin URL           With --rehearse: where Laurelin is served`;

const CLIENT = "laurelin";
const TOTP = "SOFTWARE_TOKEN_MFA";
export const RECORD = "/aprovan/prd/laurelin/cognito-client-id";
export const SETUP_RECORD = "/aprovan/prd/laurelin/cognito-setup-client-id";
export const SETUP_SCOPE = "aws.cognito.signin.user.admin";

// Anyone can register a client in this pool under any name, so known clients
// are recognized only by id.
export const PRODUCTION = {
  pool: "us-east-2_UpYsoGwyU",
  origin: "https://laurelin.aprovan.com",
  record: RECORD,
  setupRecord: SETUP_RECORD,
  known: {
    "49ooe721dansgl0vjej2925al5": "aprovan-prd-use2-public-client",
    "51vehsmf7pvm26nusnjkaei1hk": "coordinator-workspace.aprovan.com",
    "7mmq63r7f4dvcnqh5f58ekf958": "coordinator-coordinator.aprovan.com",
  },
};

/** What Laurelin's client must look like. */
export const laurelinClient = (origin = PRODUCTION.origin) => ({
  ClientName: CLIENT,
  SupportedIdentityProviders: ["COGNITO"],
  AllowedOAuthFlowsUserPoolClient: true,
  AllowedOAuthFlows: ["code"],
  // Without aws.cognito.signin.user.admin, a token cannot change MFA settings.
  AllowedOAuthScopes: ["openid", "email"],
  CallbackURLs: [`${origin}/auth/callback`],
  LogoutURLs: [`${origin}/auth/signed-out`],
  ExplicitAuthFlows: ["ALLOW_USER_SRP_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"],
  AccessTokenValidity: 60,
  IdTokenValidity: 60,
  RefreshTokenValidity: 60,
  TokenValidityUnits: { AccessToken: "minutes", IdToken: "minutes", RefreshToken: "minutes" },
  EnableTokenRevocation: true,
  PreventUserExistenceErrors: "ENABLED",
});

/**
 * The client Laurelin's server uses to set up an authenticator for someone
 * an administrator invited. Only the holder of its secret gets its tokens.
 */
export const setupClient = (origin = PRODUCTION.origin) => ({
  ClientName: "laurelin-setup",
  SupportedIdentityProviders: ["COGNITO"],
  AllowedOAuthFlowsUserPoolClient: true,
  AllowedOAuthFlows: ["code"],
  // Cognito requires this scope to set up an authenticator.
  AllowedOAuthScopes: ["openid", "email", SETUP_SCOPE],
  CallbackURLs: [`${origin}/auth/setup/callback`],
  ExplicitAuthFlows: ["ALLOW_REFRESH_TOKEN_AUTH"],
  ReadAttributes: ["email", "email_verified"],
  // Cognito insists that required attributes stay writable.
  WriteAttributes: ["email"],
  AccessTokenValidity: 15,
  IdTokenValidity: 15,
  RefreshTokenValidity: 60,
  TokenValidityUnits: laurelinClient().TokenValidityUnits,
  EnableTokenRevocation: true,
  PreventUserExistenceErrors: "ENABLED",
});

const fail = (message) => {
  throw new Error(message);
};
const same = (a, b) =>
  Array.isArray(b)
    ? JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...b].sort())
    : b && typeof b === "object"
      ? Object.entries(b).every(([k, v]) => same(a?.[k], v))
      : a === b;

/** Finds the pool through the shared environment parameter. */
export function connect(aws, region, { production = PRODUCTION, rehearse, origin } = {}) {
  const shared = aws("ssm", "get-parameter", { Name: "/aprovan/prd/env" }, region).Parameter.Value;
  const live = /^COGNITO_USER_POOL_ID=(\S+)$/m.exec(shared)?.[1] ?? fail("no user pool in /aprovan/prd/env");
  let target = production;
  if (rehearse !== undefined) {
    if (!rehearse) fail("--rehearse needs a pool id");
    if (rehearse === live || rehearse === production.pool) fail("--rehearse needs a throwaway pool");
    const url = new URL(origin ?? production.origin);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "localhost"))
      fail("--origin must be https or http://localhost");
    target = {
      pool: rehearse,
      origin: url.origin,
      record: `/aprovan/rehearsal/${rehearse}/laurelin-client-id`,
      setupRecord: `/aprovan/rehearsal/${rehearse}/laurelin-setup-client-id`,
      known: {},
    };
  } else {
    if (origin !== undefined) fail("--origin works only with --rehearse");
    if (live !== production.pool) fail(`/aprovan/prd/env names pool ${live}, whose clients this script doesn't know`);
  }
  const { pool } = target;
  region = pool.split("_")[0];
  const ssm = (command, input) => aws("ssm", command, { Name: target.record, ...input }, region);
  const recorded = (Name = target.record) => {
    try {
      return ssm("get-parameter", { Name }).Parameter.Value;
    } catch (e) {
      if (/ParameterNotFound/.test(e.message)) return undefined;
      throw e;
    }
  };
  const record = (Value, Name = target.record) => ssm("put-parameter", { Name, Value, Type: "String", Overwrite: false });
  const call = (command, input = {}) => aws("cognito-idp", command, { UserPoolId: pool, ...input }, region);
  const { UserPool: info } = call("describe-user-pool");
  if (rehearse !== undefined && info.Name !== "mfa-rehearsal")
    fail(`--rehearse works only in a pool named mfa-rehearsal, and ${pool} is named ${info.Name}`);
  if (!info.Domain) fail("the user pool has no sign-in domain");
  if (info.CustomDomain) fail(`the user pool has a custom domain (${info.CustomDomain}); this script handles only a prefix domain`);
  const { DomainDescription: domain } = aws("cognito-idp", "describe-user-pool-domain", { Domain: info.Domain }, region);
  return { ...target, recordName: target.record, region, call, info, domain, recorded, record, mfa: call("get-user-pool-mfa-config") };
}

function clients({ call }) {
  const out = [];
  let NextToken;
  do {
    const page = call("list-user-pool-clients", { MaxResults: 60, ...(NextToken && { NextToken }) });
    out.push(...(page.UserPoolClients ?? []));
    NextToken = page.NextToken;
  } while (NextToken);
  return out;
}

function styled({ call }, ClientId) {
  try {
    call("describe-managed-login-branding-by-client", { ClientId });
    return true;
  } catch (e) {
    if (/ResourceNotFound/.test(e.message)) return false;
    throw e;
  }
}

export function setup(c, apply, log = console.log, extra = []) {
  const { call, info, domain, mfa } = c;
  if (info.UserPoolTier === "LITE") fail("managed login needs the Essentials or Plus plan");
  if (mfa.MfaConfiguration === "ON") fail("MFA is required for the whole pool; this script will not weaken that");
  if (info.DeviceConfiguration) fail("the pool remembers devices, which can skip MFA; turn that off first");

  const all = clients(c);
  const describe = (ClientId) => call("describe-user-pool-client", { ClientId }).UserPoolClient;
  const want = laurelinClient(c.origin);
  const id = c.recorded();
  let client;
  if (id) {
    if (!all.some((x) => x.ClientId === id)) fail(`client ${id} from ${c.recordName} is gone; delete that parameter to create another`);
    client = describe(id);
    const off = Object.keys(want).filter((k) => !same(client[k], want[k]));
    if (client.ClientSecret) off.push("ClientSecret");
    if (off.length) fail(`${CLIENT} differs in ${off.join(", ")}; fix or delete it`);
  }
  for (const x of extra) if (!all.some((y) => y.ClientId === x)) fail(`no client ${x} in this pool`);
  const second = c.recorded(c.setupRecord);
  const known = (x) => x.ClientId === id || x.ClientId === second || Object.hasOwn(c.known, x.ClientId) || extra.includes(x.ClientId);
  for (const x of all.filter((y) => !known(y)))
    log(`Skipping unknown client ${x.ClientId} ${JSON.stringify(x.ClientName)}. It has no sign-in page unless you pass --client ${x.ClientId}`);
  const bare = all
    .filter(known)
    .map((x) => (x.ClientId === id ? client : describe(x.ClientId)))
    .filter((x) => x.AllowedOAuthFlowsUserPoolClient && !styled(c, x.ClientId));
  const style = (ClientId) => call("create-managed-login-branding", { ClientId, UseCognitoProvidedValues: true });

  const steps = [];
  if (mfa.MfaConfiguration !== "OPTIONAL" || !mfa.SoftwareTokenMfaConfiguration?.Enabled) {
    const { SmsMfaConfiguration, EmailMfaConfiguration, WebAuthnConfiguration } = mfa;
    steps.push([
      "Make authenticator-app MFA optional in the pool",
      () =>
        call("set-user-pool-mfa-config", {
          MfaConfiguration: "OPTIONAL",
          SoftwareTokenMfaConfiguration: { Enabled: true },
          ...(SmsMfaConfiguration && { SmsMfaConfiguration }),
          ...(EmailMfaConfiguration && { EmailMfaConfiguration }),
          ...(WebAuthnConfiguration && { WebAuthnConfiguration }),
        }),
    ]);
  }
  if (!client)
    steps.push([
      `Create client ${CLIENT} for ${c.origin}`,
      () => {
        client = call("create-user-pool-client", { ...want, GenerateSecret: false }).UserPoolClient;
        try {
          c.record(client.ClientId);
        } catch (e) {
          call("delete-user-pool-client", { ClientId: client.ClientId });
          throw e;
        }
        style(client.ClientId);
      },
    ]);
  // A client without a style has no sign-in page once the domain switches.
  for (const x of bare)
    steps.push([`Give client ${x.ClientName} the default sign-in style`, () => style(x.ClientId)]);
  if (domain.ManagedLoginVersion !== 2)
    steps.push([
      `Switch sign-in domain ${info.Domain} to managed login for every app`,
      () => call("update-user-pool-domain", { Domain: info.Domain, ManagedLoginVersion: 2 }),
    ]);

  for (const [what, run] of steps) {
    log(`${apply ? "" : "Would: "}${what}`);
    if (apply) run();
  }
  if (!steps.length) log("Nothing to change");
  else if (!apply) return log("Run again with --yes to apply");
  log(`\nissuer    https://cognito-idp.${c.region}.amazonaws.com/${c.pool}`);
  log(`domain    https://${info.Domain}.auth.${c.region}.amazoncognito.com`);
  log(`clientId  ${client.ClientId}`);
}

/** Creates the client behind Laurelin's invitation-only setup page. */
export function invites(c, apply, log = console.log) {
  const { call, domain, mfa, setupRecord } = c;
  if (!mfa.SoftwareTokenMfaConfiguration?.Enabled || domain.ManagedLoginVersion !== 2 || !c.recorded())
    fail("run setup --yes first");
  const want = setupClient(c.origin);
  const style = (ClientId) => call("create-managed-login-branding", { ClientId, UseCognitoProvidedValues: true });
  let id = c.recorded(setupRecord);
  const steps = [];
  if (id) {
    if (!clients(c).some((x) => x.ClientId === id))
      fail(`client ${id} from ${setupRecord} is gone; delete that parameter to create another`);
    const client = call("describe-user-pool-client", { ClientId: id }).UserPoolClient;
    const off = Object.keys(want).filter((k) => !same(client[k], want[k]));
    if (!client.ClientSecret) off.push("ClientSecret");
    if (off.length) fail(`${want.ClientName} differs in ${off.join(", ")}; fix or delete it`);
    if (!styled(c, id)) steps.push([`Give client ${want.ClientName} the default sign-in style`, () => style(id)]);
  } else
    steps.push([
      `Create client ${want.ClientName} for ${c.origin}`,
      () => {
        id = call("create-user-pool-client", { ...want, GenerateSecret: true }).UserPoolClient.ClientId;
        try {
          c.record(id, setupRecord);
        } catch (e) {
          call("delete-user-pool-client", { ClientId: id });
          throw e;
        }
        style(id);
      },
    ]);
  for (const [what, run] of steps) {
    log(`${apply ? "" : "Would: "}${what}`);
    if (apply) run();
  }
  if (!steps.length) log("Nothing to change");
  else if (!apply) return log("Run again with --yes to apply");
  log(`\nsetup clientId  ${id}`);
  log("Laurelin's next deploy picks it up.");
}

export function rollback({ call, info, domain }, apply, log = console.log) {
  if (domain.ManagedLoginVersion !== 2) return log("The domain already uses the classic hosted UI");
  if (!apply) fail("this returns every app to the classic hosted UI and stops Laurelin sign-in; add --yes");
  call("update-user-pool-domain", { Domain: info.Domain, ManagedLoginVersion: 1 });
  log("Switched back to the classic hosted UI");
}

export function reset({ call }, Username, apply, log = console.log) {
  if (!apply) fail(`this removes the authenticator of ${Username}; add --yes`);
  call("admin-delete-software-token", { Username });
  call("admin-user-global-sign-out", { Username });
  log(`Removed the authenticator of ${Username}. Invite them again from Laurelin, or run enroll, to set up a new one`);
}

/** `io` asks questions and calls the token-authorized Cognito operations. */
export async function enroll({ call, mfa }, Username, io) {
  if (!mfa.SoftwareTokenMfaConfiguration?.Enabled) fail("run setup --yes first");
  const user = call("admin-get-user", { Username });
  if (!user.Enabled || user.UserStatus !== "CONFIRMED") fail(`${Username} must be enabled and have signed in once`);
  if (user.UserMFASettingList?.includes(TOTP)) fail(`${Username} already has an authenticator; run reset to replace it`);

  const Password = await io.secret(`Password for ${Username}: `);
  // Only AWS credentials can use this client, and it lasts for this run.
  const { ClientId } = call("create-user-pool-client", {
    ClientName: `mfa-enroll-${Date.now()}`,
    GenerateSecret: false,
    ExplicitAuthFlows: ["ALLOW_ADMIN_USER_PASSWORD_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"],
    AccessTokenValidity: 15,
    IdTokenValidity: 15,
    RefreshTokenValidity: 60,
    TokenValidityUnits: laurelinClient().TokenValidityUnits,
    EnableTokenRevocation: true,
  }).UserPoolClient;
  io.onInterrupt(() => call("delete-user-pool-client", { ClientId }));
  let tokens;
  try {
    const auth = call("admin-initiate-auth", {
      ClientId,
      AuthFlow: "ADMIN_USER_PASSWORD_AUTH",
      AuthParameters: { USERNAME: Username, PASSWORD: Password },
    });
    tokens = auth.AuthenticationResult ?? fail(`Cognito asked for ${auth.ChallengeName}; finish that in an Aprovan app or run reset first`);
    const AccessToken = tokens.AccessToken;
    const { SecretCode } = await io.cognito("AssociateSoftwareToken", { AccessToken });
    const label = encodeURIComponent(`Aprovan:${Username}`);
    const uri = `otpauth://totp/${label}?secret=${SecretCode}&issuer=Aprovan`;
    io.log("\nAdd this key to your authenticator app, choosing a time-based key:");
    io.log(`\n  ${SecretCode.match(/.{1,4}/g).join(" ")}\n`);
    io.log(`Or open this link on the device with the app:\n  ${uri}\n`);
    io.qr?.(uri);
    for (let tries = 1; ; tries += 1) {
      const UserCode = (await io.ask("Six-digit code from the app: ")).replace(/\s/g, "");
      let ok = false;
      if (/^\d{6}$/.test(UserCode)) {
        try {
          ok = (await io.cognito("VerifySoftwareToken", { AccessToken, UserCode, FriendlyDeviceName: "Authenticator" })).Status === "SUCCESS";
        } catch (e) {
          if (!/CodeMismatch|EnableSoftwareTokenMFA/.test(e.message)) throw e;
        }
      }
      if (ok) break;
      if (tries === 5) fail("too many wrong codes; nothing was enabled");
      io.log("That code didn't match. Try the next one.");
    }
    call("admin-set-user-mfa-preference", {
      Username,
      SoftwareTokenMfaSettings: { Enabled: true, PreferredMfa: true },
    });
    io.log(`MFA is on for ${Username}. Every Aprovan app now asks for a code at sign-in.`);
  } finally {
    io.onInterrupt(undefined);
    if (tokens?.RefreshToken)
      await io.cognito("RevokeToken", { ClientId, Token: tokens.RefreshToken }).catch(() => {});
    call("delete-user-pool-client", { ClientId });
  }
}

/** Runs one AWS CLI command. Input goes through a private file, off the command line. */
function aws(service, command, input, region) {
  const dir = mkdtempSync(join(tmpdir(), "mfa-"));
  try {
    const file = join(dir, "in.json");
    writeFileSync(file, JSON.stringify(input), { mode: 0o600 });
    const r = spawnSync(
      "aws",
      [service, command, "--cli-input-json", `file://${file}`, "--region", region, "--output", "json", "--no-cli-pager"],
      { encoding: "utf8", env: { ...process.env, AWS_PAGER: "" } },
    );
    if (r.error) fail(`could not run the AWS CLI: ${r.error.message}`);
    if (r.status !== 0) fail(`${command}: ${r.stderr.trim()}`);
    return r.stdout.trim() ? JSON.parse(r.stdout) : {};
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function terminal(region) {
  let cleanup;
  const stop = () => {
    try {
      cleanup?.();
    } finally {
      process.stderr.write("\nStopped\n");
      process.exit(130);
    }
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  return {
    log: console.log,
    onInterrupt: (f) => (cleanup = f),
    qr: (uri) => spawnSync("qrencode", ["-t", "ansiutf8"], { input: uri, stdio: ["pipe", "inherit", "ignore"] }),
    async ask(q) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      rl.on("SIGINT", stop);
      try {
        return await rl.question(q);
      } finally {
        rl.close();
      }
    },
    secret(q) {
      const { stdin, stdout } = process;
      if (!stdin.isTTY) fail("enroll needs an interactive terminal");
      stdout.write(q);
      stdin.setRawMode(true);
      stdin.setEncoding("utf8");
      stdin.resume();
      return new Promise((resolve) => {
        let value = "";
        const end = () => {
          stdin.off("data", read);
          stdin.setRawMode(false);
          stdin.pause();
          stdout.write("\n");
        };
        const read = (chunk) => {
          for (const ch of chunk) {
            if (ch === "\r" || ch === "\n") return end(), resolve(value);
            if (ch === "\u0003" || ch === "\u0004") return end(), stop();
            value = ch === "\u007f" || ch === "\b" ? value.slice(0, -1) : value + ch;
          }
        };
        stdin.on("data", read);
      });
    },
    // These operations are authorized by the token itself.
    async cognito(op, input) {
      const r = await fetch(`https://cognito-idp.${region}.amazonaws.com/`, {
        method: "POST",
        headers: {
          "content-type": "application/x-amz-json-1.1",
          "x-amz-target": `AWSCognitoIdentityProviderService.${op}`,
        },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(15000),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) fail(`${op}: ${body.__type ?? r.status} ${body.message ?? ""}`.trim());
      return body;
    },
  };
}

async function main([command, ...args]) {
  let apply = false;
  const rest = [];
  const extra = [];
  const options = {};
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "--yes") apply = true;
    else if (["--client", "--rehearse", "--origin"].includes(a)) {
      const v = args[(i += 1)];
      if (!v?.trim() || v.startsWith("-")) fail(`${a} needs a value`);
      if (a === "--client") extra.push(v);
      else options[a.slice(2)] = v;
    } else rest.push(a);
  }
  const wants = { setup: 0, invites: 0, rollback: 0, enroll: 1, reset: 1 }[command];
  if (typeof wants !== "number" || rest.length !== wants || rest.some((a) => a.startsWith("-"))) fail(USAGE);
  if (extra.length && command !== "setup") fail(USAGE);
  const c = connect(aws, process.env.COGNITO_REGION ?? "us-east-2", options);
  if (command === "setup") setup(c, apply, console.log, extra);
  else if (command === "invites") invites(c, apply);
  else if (command === "rollback") rollback(c, apply);
  else if (command === "reset") reset(c, rest[0], apply);
  else await enroll(c, rest[0], terminal(c.region));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
