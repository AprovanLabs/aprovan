// node --test infra/aws/google/google.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { connect, laurelinClient, setup as mfaSetup } from "../mfa/mfa.mjs";
import { allow, credentials, off, revoke, setup, status } from "./google.mjs";
import { gate } from "./trigger/index.mjs";

const quiet = () => {};
const URI = "https://aprovan.auth.us-east-2.amazoncognito.com/oauth2/idpresponse";
const file = (o = {}) =>
  JSON.stringify({ web: { client_id: "1-a.apps.googleusercontent.com", client_secret: "s3cret-value", redirect_uris: [URI], ...o } });
const google = credentials(file());
const production = { pool: "us-east-2_x", origin: "https://laurelin.aprovan.com", record: "/rec", known: {} };
const attrs = (o) => Object.entries(o).map(([Name, Value]) => ({ Name, Value }));
const user = (Username, email, o = {}) => ({
  Username,
  Enabled: true,
  UserStatus: "CONFIRMED",
  Attributes: attrs({ email, email_verified: "true", sub: Username }),
  ...o,
});
const web = { AllowedOAuthFlowsUserPoolClient: true, AllowedOAuthScopes: ["openid", "email"], SupportedIdentityProviders: ["COGNITO"], TokenValidityUnits: {}, CreationDate: "x", ClientType: "REGULAR" };

function fake() {
  const w = {
    pool: { Domain: "aprovan", UserPoolTier: "ESSENTIALS", LambdaConfig: { PreSignUp: "arn:aws:lambda:us-east-2:1:function:aprovan-prd-use2-google-gate" } },
    clients: {
      l: { ...laurelinClient(), ClientId: "l" },
      w: { ...web, ClientId: "w", ClientName: "workspace" },
      s: { ...web, ClientId: "s", ClientName: "shared" },
    },
    users: [user("u1", "a@example.com"), user("u2", "b@example.com")],
    members: new Set(),
    writes: [],
  };
  const find = (n) => w.users.find((u) => u.Username === n || u.Attributes.some((a) => a.Name === "email" && a.Value === n));
  const gone = () => {
    throw new Error("An error occurred (ResourceNotFoundException)");
  };
  const aws = (service, command, i) => {
    if (!/^(get|list|describe|admin-get)-/.test(command)) w.writes.push(command);
    switch (command) {
      case "get-parameter": return { Parameter: { Value: i.Name === "/rec" ? "l" : "COGNITO_USER_POOL_ID=us-east-2_x" } };
      case "describe-user-pool": return { UserPool: w.pool };
      case "describe-user-pool-domain": return { DomainDescription: { ManagedLoginVersion: 2 } };
      case "get-user-pool-mfa-config": return { MfaConfiguration: "OPTIONAL", SoftwareTokenMfaConfiguration: { Enabled: true } };
      case "describe-managed-login-branding-by-client": return {};
      case "list-user-pool-clients": return { UserPoolClients: Object.values(w.clients) };
      case "describe-user-pool-client": return { UserPoolClient: w.clients[i.ClientId] ?? gone() };
      case "update-user-pool-client":
        assert.ok(!("CreationDate" in i) && !("ClientType" in i));
        w.clients[i.ClientId] = i;
        return {};
      case "describe-identity-provider": return { IdentityProvider: w.idp ?? gone() };
      case "create-identity-provider": w.idp = i; return {};
      case "update-identity-provider": w.idp = { ...w.idp, ...i }; return {};
      case "get-group": return { Group: w.group ?? gone() };
      case "create-group": w.group = i; return {};
      case "list-users": return { Users: w.users };
      case "list-users-in-group": return { Users: w.users.filter((u) => w.members.has(u.Username)) };
      case "admin-get-user": {
        const u = find(i.Username) ?? gone();
        return { ...u, UserAttributes: u.Attributes };
      }
      case "admin-add-user-to-group": w.members.add(i.Username); return {};
      case "admin-remove-user-from-group": w.members.delete(i.Username); return {};
      case "admin-link-provider-for-user":
        find(i.DestinationUser.ProviderAttributeValue).Attributes.push({
          Name: "identities",
          Value: JSON.stringify([{ userId: i.SourceUser.ProviderAttributeValue, providerName: "Google", primary: "false" }]),
        });
        return {};
      case "admin-disable-provider-for-user":
        for (const u of w.users) u.Attributes = u.Attributes.filter((a) => a.Name !== "identities");
        return {};
      case "admin-user-global-sign-out": return {};
      default: throw new Error(`unexpected ${command}`);
    }
  };
  w.c = () => connect(aws, "us-east-2", { production });
  w.setup = (apply, o = { google }, log = quiet) => setup(w.c(), apply, log, { clients: ["w"], ...o });
  w.gate = gate({
    members: async (i) => aws("cognito-idp", "list-users-in-group", i),
    link: async (i) => aws("cognito-idp", "admin-link-provider-for-user", i),
  }, quiet);
  return w;
}
const event = (o = {}, userName = "Google_123") => ({
  triggerSource: "PreSignUp_ExternalProvider",
  userPoolId: "us-east-2_x",
  userName,
  request: { userAttributes: { email: "a@example.com", email_verified: "true", ...o } },
});

test("setup previews, applies to chosen clients only, and is safe to rerun", () => {
  const w = fake();
  const out = [];
  w.setup(false, undefined, (s) => out.push(s));
  assert.deepEqual(w.writes, []);
  w.setup(true, undefined, (s) => out.push(s));
  assert.deepEqual(w.clients.l.SupportedIdentityProviders, ["COGNITO", "Google"]);
  assert.deepEqual(w.clients.w.SupportedIdentityProviders, ["COGNITO", "Google"]);
  assert.deepEqual(w.clients.s.SupportedIdentityProviders, ["COGNITO"]);
  assert.equal(w.idp.AttributeMapping.email_verified, "email_verified");
  assert.doesNotMatch(out.join("\n"), /s3cret/);
  w.writes = [];
  w.setup(true);
  w.setup(true, {});
  mfaSetup(w.c(), true, quiet);
  assert.deepEqual(w.writes, []);
  w.setup(true, { google: credentials(file({ client_secret: "another-secret" })) });
  assert.deepEqual(w.writes, ["update-identity-provider"]);
  off(w.c(), true, quiet);
  assert.deepEqual(w.clients.l, { ...laurelinClient(), ClientId: "l", UserPoolId: "us-east-2_x" });
});

test("setup refuses unsafe or unexpected settings", () => {
  const cases = [
    [(w) => (w.pool.LambdaConfig = {}), {}],
    [(w) => (w.pool.LambdaConfig.PreSignUp = "arn:function:other"), {}],
    [(w) => (w.pool.LastModifiedDate = new Date().toISOString()), {}],
    [() => {}, { google: undefined }],
    [() => {}, { google: credentials(file({ redirect_uris: [] })) }],
    [(w) => (w.clients.w.SomethingNew = 1), {}],
    [(w) => (w.clients.w.AllowedOAuthScopes = ["openid", "aws.cognito.signin.user.admin"]), {}],
    [(w) => (w.clients.w.SupportedIdentityProviders = ["COGNITO", "Other"]), {}],
    [(w) => (w.idp = { ProviderType: "OIDC" }), {}],
  ];
  for (const [change, o] of cases) {
    const w = fake();
    change(w);
    assert.throws(() => w.setup(true, { google, ...o }));
    assert.deepEqual(w.writes, []);
  }
  const w = fake();
  w.pool.LambdaConfig = {};
  const out = [];
  w.setup(false, undefined, (s) => out.push(s));
  assert.match(out.join("\n"), /First: .*trigger/);
  w.clients.l.SupportedIdentityProviders = ["COGNITO", "Other"];
  assert.throws(() => mfaSetup(w.c(), true, quiet), /SupportedIdentityProviders/);
});

test("credentials are checked without quoting the file", () => {
  assert.throws(() => credentials('{"web": s3cret'), (e) => !/s3cret/.test(e.message));
  assert.throws(() => credentials('{"installed":{}}'), /Web application/);
  assert.throws(() => credentials(file({ client_secret: "" })), /secret/);
});

test("the trigger links only allowed accounts, once", async () => {
  const w = fake();
  assert.throws(() => allow(w.c(), "a@example.com", true, quiet), /setup/);
  w.setup(true);
  await assert.rejects(w.gate(event()));
  allow(w.c(), "a@example.com", false, quiet);
  assert.equal(w.members.size, 0);
  allow(w.c(), "a@example.com", true, quiet);
  await assert.rejects(w.gate(event({ email: "b@example.com" })));
  await assert.rejects(w.gate(event({ email_verified: "false" })));
  await assert.rejects(w.gate(event({}, "Facebook_123")));
  await assert.rejects(w.gate({ ...event(), triggerSource: "Other" }));
  w.users[0].Enabled = false;
  await assert.rejects(w.gate(event()));
  w.users[0].Enabled = true;
  await w.gate(event({ email: "A@example.com" }));
  w.writes = [];
  await w.gate(event());
  assert.deepEqual(w.writes, []);
  await assert.rejects(w.gate(event({}, "Google_456")));
  const admin = { triggerSource: "PreSignUp_AdminCreateUser" };
  assert.equal(await w.gate(admin), admin);

  const out = [];
  status(w.c(), (s) => out.push(s));
  assert.match(out.join("\n"), /a@example.com \(linked\)/);
  w.writes = [];
  revoke(w.c(), "a@example.com", true, quiet);
  assert.deepEqual(w.writes, ["admin-remove-user-from-group", "admin-disable-provider-for-user", "admin-user-global-sign-out"]);
  await assert.rejects(w.gate(event()));
});

test("allow refuses inactive, unverified, and ambiguous accounts", () => {
  const w = fake();
  w.setup(true);
  w.users.push(user("u3", "c@example.com", { UserStatus: "FORCE_CHANGE_PASSWORD" }));
  w.users.push(user("u4", "d@example.com", { Attributes: attrs({ email: "d@example.com", email_verified: "false" }) }));
  w.users.push(user("u5", "A@example.com"));
  allow(w.c(), "a@example.com", true, quiet);
  for (const e of ["c@example.com", "d@example.com", "A@example.com", "nobody@example.com"])
    assert.throws(() => allow(w.c(), e, true, quiet));
  w.members.add("u5");
  return assert.rejects(w.gate(event()));
});

test("bad arguments are refused before anything runs", () => {
  const script = fileURLToPath(new URL("./google.mjs", import.meta.url));
  for (const args of [[], ["setup", "--google"], ["allow"], ["toString"], ["off", "--client", "x"]]) {
    const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { PATH: "" } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Usage/);
  }
});
