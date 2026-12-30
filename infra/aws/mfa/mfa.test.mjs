// node --test infra/aws/mfa/mfa.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { connect, enroll, laurelinClient, reset, rollback, setup } from "./mfa.mjs";

const quiet = () => {};

function fake() {
  const w = {
    pool: { Domain: "aprovan", UserPoolTier: "ESSENTIALS" },
    version: 1,
    mfa: { MfaConfiguration: "OFF" },
    clients: [
      { ClientId: "a", ClientName: "public", AllowedOAuthFlowsUserPoolClient: true },
      { ClientId: "b", ClientName: "api-only" },
    ],
    styles: new Set(),
    user: { Enabled: true, UserStatus: "CONFIRMED" },
    writes: [],
    inputs: [],
  };
  const find = (id) => w.clients.find((c) => c.ClientId === id);
  w.aws = (service, command, input) => {
    w.inputs.push([service, command, input]);
    if (!/^(get|list|describe)-/.test(command)) w.writes.push(command);
    switch (command) {
      case "get-parameter": return { Parameter: { Value: "A=1\nCOGNITO_USER_POOL_ID=us-east-2_x\n" } };
      case "describe-user-pool": return { UserPool: w.pool };
      case "describe-user-pool-domain": return { DomainDescription: { ManagedLoginVersion: w.version } };
      case "get-user-pool-mfa-config": return w.mfa;
      case "list-user-pool-clients": return { UserPoolClients: w.clients };
      case "describe-user-pool-client": return { UserPoolClient: find(input.ClientId) };
      case "describe-managed-login-branding-by-client":
        if (!w.styles.has(input.ClientId)) throw new Error("An error occurred (ResourceNotFoundException)");
        return {};
      case "set-user-pool-mfa-config": w.mfa = input; return {};
      case "create-user-pool-client": {
        const c = { ...input, ClientId: `c${w.clients.length}` };
        w.clients.push(c);
        return { UserPoolClient: c };
      }
      case "delete-user-pool-client": w.clients = w.clients.filter((c) => c.ClientId !== input.ClientId); return {};
      case "create-managed-login-branding": w.styles.add(input.ClientId); return {};
      case "update-user-pool-domain":
        if (input.ManagedLoginVersion === 2)
          for (const c of w.clients) if (c.AllowedOAuthFlowsUserPoolClient) assert.ok(w.styles.has(c.ClientId));
        w.version = input.ManagedLoginVersion;
        return {};
      case "admin-get-user": return w.user;
      case "admin-initiate-auth":
        if (input.AuthParameters.PASSWORD !== "right") throw new Error("NotAuthorizedException");
        return { AuthenticationResult: { AccessToken: "at", RefreshToken: "rt" } };
      case "admin-set-user-mfa-preference": w.user.UserMFASettingList = ["SOFTWARE_TOKEN_MFA"]; return {};
      case "admin-delete-software-token":
      case "admin-user-global-sign-out": return {};
      default: throw new Error(`unexpected ${command}`);
    }
  };
  w.c = () => connect(w.aws, "us-east-2");
  return w;
}

function person(password, codes) {
  const io = {
    out: [],
    ops: [],
    log: (s) => io.out.push(s),
    onInterrupt: () => {},
    secret: async () => password,
    ask: async () => codes.shift() ?? "000000",
    cognito: async (op, input) => {
      io.ops.push(op);
      if (op === "AssociateSoftwareToken") return { SecretCode: "ABCDEFGH" };
      if (op === "VerifySoftwareToken") {
        if (input.UserCode !== "123456") throw new Error("EnableSoftwareTokenMFAException");
        return { Status: "SUCCESS" };
      }
      return {};
    },
  };
  return io;
}

test("setup previews, applies once, and styles clients before switching", () => {
  const w = fake();
  setup(w.c(), false, quiet);
  assert.deepEqual(w.writes, []);
  const out = [];
  setup(w.c(), true, (s) => out.push(s));
  assert.equal(w.mfa.MfaConfiguration, "OPTIONAL");
  assert.equal(w.version, 2);
  assert.deepEqual([...w.styles].sort(), ["a", "c2"]);
  assert.match(out.join("\n"), /clientId {2}c2/);
  w.writes = [];
  setup(w.c(), true, quiet);
  assert.deepEqual(w.writes, []);
  assert.throws(() => rollback(w.c(), false, quiet), /--yes/);
  rollback(w.c(), true, quiet);
  assert.equal(w.version, 1);
});

test("setup refuses unsafe or unexpected settings", () => {
  const cases = [
    (w) => (w.mfa.MfaConfiguration = "ON"),
    (w) => (w.pool.UserPoolTier = "LITE"),
    (w) => (w.pool.DeviceConfiguration = {}),
    (w) => (w.pool.AcrConfiguration = { Level1: { AcrValue: "x" } }),
    (w) => w.clients.push({ ...laurelinClient, ClientId: "z", CallbackURLs: ["https://evil.example/cb"] }),
  ];
  for (const change of cases) {
    const w = fake();
    change(w);
    assert.throws(() => setup(w.c(), true, quiet));
    assert.deepEqual(w.writes, []);
  }
});

test("enroll enables MFA and removes its temporary client", async () => {
  const w = fake();
  await assert.rejects(enroll(w.c(), "me@example.com", person("right", [])), /setup/);
  setup(w.c(), true, quiet);
  await assert.rejects(enroll(w.c(), "me@example.com", person("wrong", [])), /NotAuthorized/);
  await assert.rejects(enroll(w.c(), "me@example.com", person("right", [])), /too many/);
  assert.equal(w.user.UserMFASettingList, undefined);
  const io = person("right", ["abc", "111111", "123 456"]);
  await enroll(w.c(), "me@example.com", io);
  assert.deepEqual(w.user.UserMFASettingList, ["SOFTWARE_TOKEN_MFA"]);
  assert.equal(io.ops.at(-1), "RevokeToken");
  assert.equal(w.clients.length, 3);
  await assert.rejects(enroll(w.c(), "me@example.com", io), /already/);
  assert.throws(() => reset(w.c(), "me@example.com", false, quiet), /--yes/);
  reset(w.c(), "me@example.com", true, quiet);
  assert.equal(w.writes.at(-2), "admin-delete-software-token");
});
