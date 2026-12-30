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
  enroll EMAIL           Set up an authenticator app for one person
  reset EMAIL --yes      Remove a lost authenticator
  rollback --yes         Return the sign-in pages to the classic hosted UI`;

const HOST = "laurelin.aprovan.com";
const CLIENT = "laurelin";
const TOTP = "SOFTWARE_TOKEN_MFA";

/** What Laurelin's client must look like. */
export const laurelinClient = {
  ClientName: CLIENT,
  SupportedIdentityProviders: ["COGNITO"],
  AllowedOAuthFlowsUserPoolClient: true,
  AllowedOAuthFlows: ["code"],
  // Without aws.cognito.signin.user.admin, a token cannot change MFA settings.
  AllowedOAuthScopes: ["openid", "email"],
  CallbackURLs: [`https://${HOST}/auth/callback`],
  LogoutURLs: [`https://${HOST}/auth/signed-out`],
  ExplicitAuthFlows: ["ALLOW_USER_SRP_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"],
  AccessTokenValidity: 60,
  IdTokenValidity: 60,
  RefreshTokenValidity: 60,
  TokenValidityUnits: { AccessToken: "minutes", IdToken: "minutes", RefreshToken: "minutes" },
  EnableTokenRevocation: true,
  PreventUserExistenceErrors: "ENABLED",
};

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
export function connect(aws, region) {
  const shared = aws("ssm", "get-parameter", { Name: "/aprovan/prd/env" }, region).Parameter.Value;
  const pool = /^COGNITO_USER_POOL_ID=(\S+)$/m.exec(shared)?.[1] ?? fail("no user pool in /aprovan/prd/env");
  const call = (command, input = {}) => aws("cognito-idp", command, { UserPoolId: pool, ...input }, region);
  const { UserPool: info } = call("describe-user-pool");
  if (!info.Domain) fail("the user pool has no sign-in domain");
  if (info.CustomDomain) fail(`the user pool has a custom domain (${info.CustomDomain}); this script handles only a prefix domain`);
  const { DomainDescription: domain } = aws("cognito-idp", "describe-user-pool-domain", { Domain: info.Domain }, region);
  return { pool, region, call, info, domain, mfa: call("get-user-pool-mfa-config") };
}

function clients({ call }) {
  const out = [];
  let NextToken;
  do {
    const page = call("list-user-pool-clients", { MaxResults: 60, ...(NextToken && { NextToken }) });
    for (const c of page.UserPoolClients ?? [])
      out.push(call("describe-user-pool-client", { ClientId: c.ClientId }).UserPoolClient);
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

export function setup(c, apply, log = console.log) {
  const { call, info, domain, mfa } = c;
  if (info.UserPoolTier === "LITE") fail("managed login needs the Essentials or Plus plan");
  if (mfa.MfaConfiguration === "ON") fail("MFA is required for the whole pool; this script will not weaken that");
  if (info.DeviceConfiguration) fail("the pool remembers devices, which can skip MFA; turn that off first");
  const levels = info.AcrConfiguration;
  if (levels && [1, 4].some((n) => levels[`Level${n}`]?.AcrValue !== `urn:cognito:loa:${n}`))
    fail("the pool renamed its authentication levels, which Laurelin requests by their default names");

  const all = clients(c);
  const mine = all.filter((x) => x.ClientName === CLIENT);
  if (mine.length > 1) fail(`more than one client is named ${CLIENT}`);
  let client = mine[0];
  if (client) {
    const off = Object.keys(laurelinClient).filter((k) => !same(client[k], laurelinClient[k]));
    if (client.ClientSecret) off.push("ClientSecret");
    if (off.length) fail(`${CLIENT} differs in ${off.join(", ")}; fix or delete it`);
  }
  const bare = all.filter((x) => x.AllowedOAuthFlowsUserPoolClient && !styled(c, x.ClientId));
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
      `Create client ${CLIENT} for https://${HOST}`,
      () => {
        client = call("create-user-pool-client", { ...laurelinClient, GenerateSecret: false }).UserPoolClient;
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
  log(`Removed the authenticator of ${Username}. Run enroll to set up a new one`);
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
    TokenValidityUnits: laurelinClient.TokenValidityUnits,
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
  const apply = args.includes("--yes");
  const rest = args.filter((a) => a !== "--yes");
  const wants = { setup: 0, rollback: 0, enroll: 1, reset: 1 }[command];
  if (typeof wants !== "number" || rest.length !== wants || rest.some((a) => a.startsWith("-"))) fail(USAGE);
  const region = process.env.COGNITO_REGION ?? "us-east-2";
  const c = connect(aws, region);
  if (command === "setup") setup(c, apply);
  else if (command === "rollback") rollback(c, apply);
  else if (command === "reset") reset(c, rest[0], apply);
  else await enroll(c, rest[0], terminal(region));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
