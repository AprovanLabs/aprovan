// node --test infra/aws/mfa/mfa.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { connect, enroll, invites, laurelinClient, reset, rollback, setup } from "./mfa.mjs";

const quiet = () => {};
const production = { pool: "us-east-2_x", origin: "https://laurelin.aprovan.com", record: "/rec", setupRecord: "/rec2", known: { a: "public", b: "api-only" } };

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
    params: {},
    inputs: [],
  };
  const find = (id) => w.clients.find((c) => c.ClientId === id);
  w.aws = (service, command, input) => {
    w.inputs.push([service, command, input]);
    if (!/^(get|list|describe)-/.test(command)) w.writes.push(command);
    switch (command) {
      case "get-parameter":
        if (input.Name === "/aprovan/prd/env") return { Parameter: { Value: "A=1\nCOGNITO_USER_POOL_ID=us-east-2_x\n" } };
        if (!w.params[input.Name]) throw new Error("An error occurred (ParameterNotFound)");
        return { Parameter: { Value: w.params[input.Name] } };
      case "put-parameter":
        if (w.deny) throw new Error("AccessDenied");
        w.params[input.Name] = input.Value;
        return {};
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
        const c = { ...input, ClientId: `c${w.clients.length}`, ...(input.GenerateSecret && { ClientSecret: "s3cret" }) };
        w.clients.push(c);
        return { UserPoolClient: c };
      }
      case "delete-user-pool-client": w.clients = w.clients.filter((c) => c.ClientId !== input.ClientId); return {};
      case "create-managed-login-branding": w.styles.add(input.ClientId); return {};
      case "update-user-pool-domain":
        if (input.ManagedLoginVersion === 2)
          for (const c of w.clients) if (c.AllowedOAuthFlowsUserPoolClient && !c.rogue) assert.ok(w.styles.has(c.ClientId));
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
  w.c = (o = {}) => connect(w.aws, "us-east-2", { production, ...o });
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
    (w) => {
      w.params["/rec"] = "z";
      w.clients.push({ ...laurelinClient(), ClientId: "z", CallbackURLs: ["https://evil.example/cb"] });
    },
    (w) => (w.params["/rec"] = "gone"),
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

test("setup leaves unknown clients alone, even lookalikes", () => {
  const w = fake();
  w.clients.push({ ...laurelinClient(), ClientId: "r1", rogue: true });
  w.clients.push({ ClientId: "r2", ClientName: "public", AllowedOAuthFlowsUserPoolClient: true, rogue: true });
  const out = [];
  setup(w.c(), true, (s) => out.push(s));
  assert.deepEqual([...w.styles].sort(), ["a", "c4"]);
  assert.equal(w.params["/rec"], "c4");
  assert.equal(out.filter((s) => s.startsWith("Skipping unknown client")).length, 2);
  setup(w.c(), true, quiet);
  assert.equal(w.styles.size, 2);
  assert.throws(() => setup(w.c(), true, quiet, ["nope"]), /no client/);
  setup(w.c(), true, quiet, ["r2"]);
  assert.ok(w.styles.has("r2"));
});

test("invites creates one confidential client and keeps its secret private", () => {
  const w = fake();
  assert.throws(() => invites(w.c(), true, quiet), /setup/);
  setup(w.c(), true, quiet);
  w.writes = [];
  invites(w.c(), false, quiet);
  assert.deepEqual(w.writes, []);
  w.deny = true;
  assert.throws(() => invites(w.c(), true, quiet), /AccessDenied/);
  assert.equal(w.clients.length, 3);
  w.deny = false;
  const out = [];
  invites(w.c(), true, (s) => out.push(s));
  const c = w.clients.at(-1);
  assert.equal(w.params["/rec2"], c.ClientId);
  assert.equal(w.params["/rec"], "c2");
  assert.ok(c.ClientSecret && w.styles.has(c.ClientId));
  assert.deepEqual(c.CallbackURLs, ["https://laurelin.aprovan.com/auth/setup/callback"]);
  assert.deepEqual(c.ExplicitAuthFlows, ["ALLOW_REFRESH_TOKEN_AUTH"]);
  w.writes = [];
  invites(w.c(), true, (s) => out.push(s));
  setup(w.c(), true, (s) => out.push(s));
  assert.deepEqual(w.writes, []);
  assert.doesNotMatch(out.join("\n"), /s3cret|unknown client/);
  delete c.ClientSecret;
  assert.throws(() => invites(w.c(), true, quiet), /ClientSecret/);
});

test("a client that cannot be recorded is removed", () => {
  const w = fake();
  w.deny = true;
  assert.throws(() => setup(w.c(), true, quiet), /AccessDenied/);
  assert.equal(w.clients.length, 2);
  assert.equal(w.version, 1);
});

test("rehearsal stays out of production", () => {
  const w = fake();
  assert.throws(() => w.c({ rehearse: "us-east-2_x" }), /throwaway/);
  assert.throws(() => w.c({ origin: "http://localhost:3000" }), /--rehearse/);
  assert.throws(() => w.c({ rehearse: "us-east-2_y", origin: "http://example.com" }), /origin/);
  assert.throws(() => connect(w.aws, "us-east-2"), /doesn't know/);
  assert.throws(() => w.c({ rehearse: "" }), /needs a pool id/);
  assert.throws(() => w.c({ rehearse: "us-east-2_y" }), /mfa-rehearsal/);
  w.pool.Name = "mfa-rehearsal";
  setup(w.c({ rehearse: "us-east-2_y", origin: "http://localhost:3000" }), true, quiet, ["a"]);
  assert.deepEqual(Object.keys(w.params), ["/aprovan/rehearsal/us-east-2_y/laurelin-client-id"]);
  assert.deepEqual(w.clients.at(-1).CallbackURLs, ["http://localhost:3000/auth/callback"]);
});

test("an option without a value is refused before anything runs", () => {
  const script = fileURLToPath(new URL("./mfa.mjs", import.meta.url));
  for (const args of [["--rehearse", ""], ["--rehearse"], ["--rehearse", "--yes"], ["--origin", ""], ["--client", ""]]) {
    const r = spawnSync(process.execPath, [script, "setup", "--yes", ...args], { encoding: "utf8", env: { PATH: "" } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /needs a value/);
  }
});
