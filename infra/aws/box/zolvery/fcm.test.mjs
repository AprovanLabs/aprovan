// Runs deploy.sh and host.sh against stand-ins for AWS, Docker, and the box,
// and checks how --fcm on|off handles the Firebase settings.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "zolvery-fcm-"));
const at = (...p) => join(root, ...p);
const read = (...p) => readFileSync(at(...p), "utf8");
const put = (p, text, mode = 0o644) => writeFileSync(at(p), text, { mode });

const pem = (type, opts) => generateKeyPairSync(type, opts).privateKey.export({ type: "pkcs8", format: "pem" });
const RSA = pem("rsa", { modulusLength: 2048 });
const EC = pem("ec", { namedCurve: "prime256v1" });
const EMAIL = "firebase-adminsdk-abcde@zolvery-test.iam.gserviceaccount.com";
const ACCOUNT = {
  type: "service_account",
  project_id: "zolvery-test",
  private_key_id: "0123456789abcdef0123456789abcdef01234567",
  private_key: RSA,
  client_email: EMAIL,
  client_id: "112233445566778899001",
  auth_uri: "https://accounts.google.com/o/oauth2/auth",
  token_uri: "https://oauth2.googleapis.com/token",
  auth_provider_x509_cert_url: "https://www.googleapis.com/oauth2/v1/certs",
  client_x509_cert_url: `https://www.googleapis.com/robot/v1/metadata/x509/${encodeURIComponent(EMAIL)}`,
  universe_domain: "googleapis.com",
};
const b64 = (v) => Buffer.from(typeof v === "string" ? v : `${JSON.stringify(v, null, 2)}\n`).toString("base64");
/** The account as base64 that ends in padding. */
function padded(o) {
  let text = `${JSON.stringify(o, null, 2)}\n`;
  if (Buffer.byteLength(text) % 3 === 0) text += "\n";
  return b64(text);
}
const SA = padded(ACCOUNT);
const APP = "1:123456789012:android:0123456789abcdef012345";
const API = `AIza${"Sy0_-".repeat(7)}`;
const NAMES = ["FCM_SERVICE_ACCOUNT", "FCM_ANDROID_APP_ID", "FCM_ANDROID_API_KEY"];
const ON = `FCM_SERVICE_ACCOUNT=${SA}\nFCM_ANDROID_APP_ID=${APP}\nFCM_ANDROID_API_KEY=${API}\n`;
const BASE = "ORIGIN=https://zolvery.com\nAPPLE_TEAM_ID=ABCDE12345\n";

const [P_SA, P_APP, P_API] = ["firebase-service-account", "firebase-android-app-id", "firebase-android-api-key"];
const secure = (Value, Tier = "Standard") => ({ Type: "SecureString", Tier, Value });
const PARAMS = {
  [P_SA]: secure(SA),
  [P_APP]: secure(APP),
  [P_API]: secure(API),
  "apns-key-id": secure("ABCDE12345"),
  "apns-private-key": secure(EC),
};
function store(changes = {}) {
  rmSync(at("ssm"), { recursive: true, force: true });
  mkdirSync(at("ssm"));
  for (const [name, p] of Object.entries({ ...PARAMS, ...changes }))
    if (p) put(`ssm/${name}`, JSON.stringify({ Name: `/aprovan/prd/zolvery/${name}`, ...p }));
}

const STUBS = {
  aws: `
name=""; for a; do case "$a" in /aprovan/*|Key=Name*) name=\${a##*/} ;; esac; done
echo "$*" >>"$ROOT/calls"
f="$ROOT/ssm/$name"
case "$2" in
  describe-parameters) if [ -f "$f" ]; then jq '{Parameters: [del(.Value)]}' "$f"; else echo '{"Parameters":[]}'; fi ;;
  get-parameter) jq '{Parameter: .}' "$f" ;;
  *) exit 1 ;;
esac`,
  docker: `
echo "docker $*" >>"$ROOT/calls"
case "$1 $*" in
  "compose "*" config "*)
    echo '{"networks":{"t":{"external":true,"name":"zolvery"}},"volumes":{"data":{"name":"zolvery_data"}},
      "services":{"zolvery":{"read_only":true,"user":"1000:1000","cap_drop":["ALL"],"mem_limit":"209715200",
      "cpus":0.5,"environment":{"ORIGIN":"https://zolvery.com"}}}}' ;;
  "compose "*" up "*) if [ -f "$ROOT/fail" ]; then rm "$ROOT/fail"; exit 1; fi ;;
  "run "*" create") echo backup ;;
  "run "*) cat >/dev/null ;;
  "volume "*) exit 1 ;;
  "inspect "*) echo 10.0.0.2 ;;
esac`,
  curl: `case "$*" in *http_code*) printf 200 ;; esac`,
  sudo: `exec "$@"`,
  "box-router": ":",
  systemctl: `[ "$1" != is-failed ]`,
};

const env = { PATH: `${at("bin")}:${process.env.PATH}`, HOME: root, ROOT: root, TMPDIR: at("tmp") };
let output = "";
function run(cmd, ...args) {
  // Two backups in one second would wait for the next.
  rmSync(at("srv", "backups"), { recursive: true, force: true });
  put("calls", "");
  const r = spawnSync(cmd, args, { env, encoding: "utf8" });
  const out = r.stdout + r.stderr;
  output += out + read("calls");
  return { ok: r.status === 0, out, calls: read("calls") };
}
const deploy = (...args) => run(at("box/zolvery/deploy.sh"), "deploy", at("src"), ...args);
const passes = (r) => (assert.ok(r.ok, r.out), r.out);
const refuses = (r, why) => (assert.ok(!r.ok, r.out), assert.match(r.out, why));
const status = () => passes(run(at("box/zolvery/deploy.sh"), "status"));
const fcm = (file = "zolvery.env") =>
  read("srv", file).split("\n").filter((l) => l.includes("FCM_")).map((l) => `${l}\n`).join("");
const envfile = (text) => (put("env", text), at("env"));

function checkout(dir, source) {
  mkdirSync(at(dir, "deploy"), { recursive: true });
  mkdirSync(at(dir, "apps/server/src"), { recursive: true });
  put(`${dir}/deploy/Dockerfile`, "");
  put(`${dir}/deploy/compose.yml`, "");
  put(`${dir}/apps/server/src/config.ts`, source);
  const git = (...a) => passes(run("git", "-C", at(dir), "-c", "user.name=t", "-c", "user.email=t@t", ...a));
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "init");
}

before(() => {
  for (const d of ["bin", "tmp", "srv", "box/zolvery"]) mkdirSync(at(d), { recursive: true });
  for (const [name, body] of Object.entries(STUBS)) put(`bin/${name}`, `#!/bin/bash\n${body}\n`, 0o755);
  for (const f of ["deploy.sh", "host.sh"])
    put(`box/zolvery/${f}`, readFileSync(join(HERE, f), "utf8").replaceAll("/srv/zolvery", at("srv")), 0o755);
  cpSync(join(HERE, "storage.env"), at("box/zolvery/storage.env"));
  put("box/ssh.sh", `#!/bin/bash\necho "$1" >>"$ROOT/calls"\nexec bash -c "$1"\n`, 0o755);
  put("srv/backup.conf", "BUCKET=b\nREGION=r\n");
  put("srv/backup.curl", "x\n");
  checkout("src", ["APNS_PRIVATE_KEY", ...NAMES].join("\n"));
  checkout("old", "APNS_PRIVATE_KEY\n");
  NAMES.forEach((n, i) => checkout(`without${i}`, NAMES.filter((m) => m !== n).join("\n")));
  store();
});
after(() => rmSync(root, { recursive: true, force: true }));

test("a service account key file fits the Standard tier as base64", () => {
  assert.ok(SA.length > 3000 && SA.length <= 4096, `${SA.length} characters`);
});

test("FCM is off by default", () => {
  const r = deploy("--env", envfile(BASE), "--yes");
  passes(r);
  assert.doesNotMatch(r.calls, /ssm/);
  assert.equal(fcm(), "");
  assert.match(status(), /^Android notifications \(FCM\): off$/m);
});

test("the flag takes on or off, and only with deploy", () => {
  refuses(deploy("--fcm", "yes"), /--fcm needs on or off/);
  refuses(deploy("--fcm"), /--fcm needs on or off/);
  refuses(run(at("box/zolvery/deploy.sh"), "status", "--fcm", "on"), /--fcm goes with deploy/);
});

test("a dry run checks that all three are stored as intended and reads none", () => {
  const r = deploy("--fcm", "on");
  assert.match(passes(r), /turning on Android notifications.*\nDry run/);
  assert.equal(r.calls.match(/describe-parameters --region us-east-2/g).length, 3);
  assert.doesNotMatch(r.calls, /get-parameter/);
  assert.equal(fcm(), "");

  refuses(run(at("box/zolvery/deploy.sh"), "deploy", at("old"), "--fcm", "on"), /predates FCM_SERVICE_ACCOUNT/);
  NAMES.forEach((n, i) =>
    refuses(run(at("box/zolvery/deploy.sh"), "deploy", at(`without${i}`), "--fcm", "on"), new RegExp(`predates ${n}`)));
  for (const name of [P_SA, P_APP, P_API]) {
    store({ [name]: null });
    refuses(deploy("--fcm", "on", "--yes"), new RegExp(`${name} is not in SSM`));
  }
  store({ [P_SA]: { ...secure(SA), Type: "String" } });
  refuses(deploy("--fcm", "on"), /must be a SecureString/);
  store({ [P_SA]: secure(SA, "Advanced") });
  refuses(deploy("--fcm", "on"), /in the Standard tier/);
  for (const name of [P_APP, P_API]) {
    store({ [name]: { ...PARAMS[name], Type: "String" } });
    refuses(deploy("--fcm", "on"), new RegExp(`${name} must be a SecureString`));
  }
  store();
});

test("--env files may not set any of them", () => {
  for (const line of [...ON.trim().split("\n"), `export FCM_ANDROID_APP_ID=${APP}`, `  FCM_ANDROID_API_KEY: ${API}`])
    refuses(deploy("--env", envfile(`${BASE}${line}\n`), "--yes"), /leave the FCM_ settings out/);
});

test("malformed values are refused before anything is sent", () => {
  const bad = (changes) => b64({ ...ACCOUNT, ...changes });
  const cases = [
    [P_APP, secure("1:123:ios:abcdef"), /not a Firebase Android app id/],
    [P_APP, secure(`${APP}\nX=1`), /not a Firebase Android app id/],
    [P_API, secure("AIzaShort"), /not a 39-character/],
    [P_API, secure(`${API.slice(0, -1)}$`), /not a 39-character/],
    [P_SA, secure(JSON.stringify(ACCOUNT)), /not one line of padded base64/],
    [P_SA, secure(SA.replace(/(.{76})/g, "$1\n")), /not one line of padded base64/],
    [P_SA, secure(SA.replace(/=+$/, "")), /not one line of padded base64/],
    [P_SA, secure(bad({ padding: "x".repeat(1000) })), /longer than the 4096/],
    [P_SA, secure(b64("not json")), /does not decode to JSON/],
    [P_SA, secure(b64("null")), /not a service account/],
    [P_SA, secure(bad({ type: "authorized_user" })), /not a service account/],
    [P_SA, secure(bad({ project_id: undefined })), /no valid project_id/],
    [P_SA, secure(bad({ project_id: "../x" })), /no valid project_id/],
    ...[
      undefined,
      "someone@example.com",
      "zolvery-test.iam.gserviceaccount.com",
      "a@b@zolvery-test.iam.gserviceaccount.com",
      "push y@zolvery-test.iam.gserviceaccount.com",
      "push@zolvery test.iam.gserviceaccount.com",
      `${EMAIL}\n`,
    ].map((client_email) => [P_SA, secure(bad({ client_email })), /has no client_email/]),
    [P_SA, secure(bad({ token_uri: "https://example.com/token" })), /token_uri/],
    [P_SA, secure(bad({ private_key: "-----BEGIN PRIVATE KEY-----\nnope\n" })), /no RSA private_key/],
    [P_SA, secure(bad({ private_key: undefined })), /no RSA private_key/],
    [P_SA, secure(bad({ private_key: EC })), /no RSA private_key/],
    [P_SA, secure(bad({ private_key: pem("rsa", { modulusLength: 1024 }) })), /no RSA private_key/],
  ];
  for (const [name, param, why] of cases) {
    store({ [name]: param });
    const r = deploy("--fcm", "on", "--yes");
    refuses(r, why);
    assert.doesNotMatch(r.calls, /docker|host\.sh/);
  }
  store();
  assert.equal(fcm(), "");
});

test("the box refuses a partial or malformed set", () => {
  const lines = ON.trim().split("\n");
  const host = (text) => {
    mkdirSync(at("in"), { recursive: true });
    put("in/compose.yml", "");
    put("in/fcm", text);
    return run("bash", at("srv/host.sh"), "deploy", at("in"), "zolvery:x");
  };
  for (let i = 0; i < 3; i++) {
    refuses(host(`${lines[i]}\n`), /together\. Nothing changed/);
    refuses(host(`${lines.filter((_, j) => j !== i).join("\n")}\n`), /together\. Nothing changed/);
    refuses(host(`${lines.map((l, j) => (j === i ? `${l}$X` : l)).join("\n")}\n`), /bad settings for --fcm/);
  }
  refuses(host(ON.replace(SA, "A".repeat(4100))), /bad settings for --fcm/);
  refuses(host(ON.replace(SA, SA.replace(/=+$/, ""))), /bad settings for --fcm/);
  assert.equal(fcm(), "");
});

test("--fcm on sets all three, and later deploys keep them", () => {
  const r = deploy("--fcm", "on", "--apns", "on", "--yes");
  assert.match(passes(r), /Android notifications \(FCM\): on/);
  for (const name of [P_SA, P_APP, P_API])
    assert.match(r.calls, new RegExp(`get-parameter --region us-east-2 --name /aprovan/prd/zolvery/${name} --with-decryption`));
  assert.equal(fcm(), ON);
  assert.match(status(), /^Android notifications \(FCM\): on$/m);
  assert.match(status(), /^iPhone notifications: on$/m);

  passes(deploy("--yes"));
  assert.equal(fcm(), ON);
  passes(deploy("--env", envfile(`${BASE}FCM_SERVICE_ACCOUNT=\nTRUSTED_PROXIES=private`), "--yes"));
  assert.equal(fcm(), ON);
  assert.match(read("srv/zolvery.env"), /^TRUSTED_PROXIES=private\n/m);
  assert.match(read("srv/zolvery.env"), /^APNS_KEY_ID=ABCDE12345$/m);
});

test("a failed start puts back what was there", () => {
  put("fail", "");
  refuses(deploy("--fcm", "off", "--yes"), /is running again/);
  assert.equal(fcm(), ON);
});

test("replacing them leaves no earlier copy, up to the full 4096 characters", () => {
  const json = JSON.stringify({ ...ACCOUNT, padding: "" });
  const full = b64(json.replace('"padding":""', `"padding":"${"x".repeat(3072 - json.length)}"`));
  assert.equal(full.length, 4096);
  store({ [P_SA]: secure(`${full}\n`) });
  passes(deploy("--fcm", "on", "--yes"));
  assert.equal(fcm(), ON.replace(SA, full));
  assert.equal(fcm("previous/zolvery.env"), "");
  store();
});

test("they survive a deploy on remote storage, which runs detached", () => {
  put("srv/storage.env", "ZOLVERY_DB=dsql\n");
  put("srv/storage.conf", "ENDPOINT=e\n");
  passes(deploy("--env", envfile(BASE), "--fcm", "on", "--yes"));
  assert.equal(fcm(), ON);
  rmSync(at("srv/storage.env"));
  rmSync(at("srv/storage.conf"));
});

test("the checks accept what Zolvery's server accepts", () => {
  // No token_uri, a project id that starts with a digit, and a looser address.
  const other = b64({ ...ACCOUNT, token_uri: undefined, project_id: "1zolvery-", client_email: "Push+1@zolvery-test.iam.gserviceaccount.com" });
  store({ [P_SA]: secure(other) });
  passes(deploy("--fcm", "on", "--yes"));
  assert.equal(fcm(), ON.replace(SA, other));
  store();
});

test("--fcm off removes all three and nothing else", () => {
  const r = deploy("--fcm", "off", "--yes");
  assert.match(passes(r), /Android notifications \(FCM\): off/);
  assert.doesNotMatch(r.calls, /ssm/);
  assert.equal(fcm(), "");
  assert.equal(fcm("previous/zolvery.env"), "");
  assert.match(read("srv/zolvery.env"), /^APNS_KEY_ID=ABCDE12345$/m);
  assert.match(status(), /^Android notifications \(FCM\): off$/m);
  passes(deploy("--env", envfile(BASE), "--yes"));
  assert.equal(fcm(), "");
});

test("no value appears in output or command arguments", () => {
  assert.ok(existsSync(at("srv/host.sh")));
  for (const secret of [SA.slice(0, 60), SA.slice(400, 460), RSA.split("\n")[5], EMAIL, APP, API])
    assert.ok(!output.includes(secret), "a value leaked");
});
