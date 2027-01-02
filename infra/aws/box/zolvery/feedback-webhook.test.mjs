// Runs deploy.sh and host.sh against stand-ins for AWS, Docker, and the box,
// and checks how --feedback-webhook on|off handles the webhook's settings.
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { before, test } from "node:test";
import { at, checkout, deploy, envfile, passes, put, read, refuses, run, secure, seen, status } from "./harness.mjs";

const SCRIPT = read("box/zolvery/deploy.sh");
const ADDRESS = SCRIPT.match(/^FEEDBACK_URL=(.*)$/m)[1];
const PARAM = "/aprovan/prd/zolvery/feedback-webhook-secret";
const NAMES = ["FEEDBACK_WEBHOOK_URL", "FEEDBACK_WEBHOOK_SECRET"];
const SECRET = "whsec_TestOnly0123456789abcdef";
const ODD = `odd $HOME "dq" it's #hash \\n back\\slash = é`;
const BASE = "ORIGIN=https://zolvery.com\n";
const pair = (quoted) => `FEEDBACK_WEBHOOK_URL=${ADDRESS}\nFEEDBACK_WEBHOOK_SECRET=${quoted}\n`;
const ON = pair(`'${SECRET}'`);

function store(p = secure(SECRET)) {
  rmSync(at("ssm"), { recursive: true, force: true });
  mkdirSync(at("ssm"));
  if (p) put("ssm/feedback-webhook-secret", JSON.stringify({ Name: PARAM, ...p }));
}
const held = (file = "zolvery.env") =>
  read("srv", file).split("\n").filter((l) => /^[^#]*FEEDBACK_WEBHOOK_/.test(l)).map((l) => `${l}\n`).join("");
const on = (...more) => deploy("--feedback-webhook", "on", ...more);
const off = (...more) => deploy("--feedback-webhook", "off", ...more);

before(() => {
  checkout("src", NAMES.join("\n"));
  NAMES.forEach((n, i) => checkout(`without${i}`, NAMES.filter((m) => m !== n).join("\n")));
  store(null);
});

test("the webhook is off by default, and deploys go on without the parameter", () => {
  for (const args of [["--env", envfile(`${BASE}# FEEDBACK_WEBHOOK_SECRET=\n`)], [], ["--env", envfile(BASE)]]) {
    const r = deploy(...args, "--yes");
    passes(r);
    assert.doesNotMatch(r.calls, /ssm/);
    assert.equal(held(), "");
  }
  assert.match(status(), /^Feedback webhook: off$/m);
});

test("the flag takes on or off, and only with deploy", () => {
  refuses(deploy("--feedback-webhook", "yes"), /--feedback-webhook needs on or off/);
  refuses(deploy("--feedback-webhook"), /--feedback-webhook needs on or off/);
  refuses(run(at("box/zolvery/deploy.sh"), "status", "--feedback-webhook", "on"), /--feedback-webhook goes with deploy/);
});

test("a dry run checks that the secret is stored as intended and doesn't read it", () => {
  refuses(on("--yes"), /feedback-webhook-secret is not in SSM in us-east-2/);
  store({ ...secure(SECRET), Type: "String" });
  refuses(on(), /must be a SecureString/);
  store(secure(SECRET, "Advanced"));
  refuses(on(), /in the Standard tier/);
  store();
  const r = on();
  assert.match(passes(r), /turning on the feedback webhook.*\nDry run/);
  assert.match(r.calls, new RegExp(`describe-parameters --region us-east-2 .*Values=${PARAM}$`, "m"));
  assert.doesNotMatch(r.calls, /get-parameter/);
  NAMES.forEach((n, i) =>
    refuses(run(at("box/zolvery/deploy.sh"), "deploy", at(`without${i}`), "--feedback-webhook", "on"), new RegExp(`predates ${n}`)));
  assert.equal(held(), "");
});

test("the address must be https without credentials, as Zolvery's server requires", () => {
  const using = (url) => {
    put("box/zolvery/deploy.sh", SCRIPT.replace(`FEEDBACK_URL=${ADDRESS}`, `FEEDBACK_URL='${url}'`), 0o755);
    return on();
  };
  for (const url of ["", "not a url", "http://example.com/hook", "http://localhost/hook", "ftp://example.com", "https://u@example.com", "https://:p@example.com"])
    refuses(using(url), /must be an https address without credentials/);
  refuses(using("https://example.com/$HOME"), /cannot hold/);
  passes(using(" https://Example.com:8443/hook?a=1&b=2 "));
  put("box/zolvery/deploy.sh", SCRIPT, 0o755);
});

test("--env files may not set either", () => {
  for (const line of [...ON.trim().split("\n"), `export FEEDBACK_WEBHOOK_SECRET=${SECRET}`, `  FEEDBACK_WEBHOOK_URL: ${ADDRESS}`])
    refuses(deploy("--env", envfile(`${BASE}${line}\n`), "--yes"), /leave the FEEDBACK_WEBHOOK_ settings out/);
});

test("secrets that are empty or can't be carried are refused before anything is sent", () => {
  const cases = [
    ["", /is empty/],
    [" \n\t", /is empty/],
    ["\u00a0\ufeff", /is empty/],
    [`${SECRET}\nX=1`, /one line/],
    [`${SECRET}\tX`, /one line/],
    [`${SECRET}\\`, /backslash/],
    [`${SECRET}\\'X`, /backslash/],
    [SECRET + "x".repeat(4096), /longer than the 4096/],
  ];
  for (const [value, why] of cases) {
    store(secure(value));
    const r = on("--yes");
    refuses(r, why);
    assert.doesNotMatch(r.calls, /docker|host\.sh/);
  }
  store();
  assert.equal(held(), "");
});

test("the box refuses a partial or malformed pair", () => {
  const host = (text) => {
    mkdirSync(at("in"), { recursive: true });
    put("in/compose.yml", "");
    put("in/feedback-webhook", text);
    return run("bash", at("srv/host.sh"), "deploy", at("in"), "zolvery:x");
  };
  for (const line of ON.trim().split("\n")) refuses(host(`${line}\n`), /together\. Nothing changed/);
  for (const url of ["http://example.com/", "https://u:p@example.com/", "https://example.com/$X", "https://example.com/ #x"])
    refuses(host(ON.replace(ADDRESS, url)), /bad settings for --feedback-webhook/);
  for (const value of [SECRET, "''", "'", `'${SECRET}`, `${SECRET}'`, `'${SECRET}'X=1'`, `'${SECRET}\\'`, `'${SECRET}\\\\'X'`])
    refuses(host(pair(value)), /bad settings for --feedback-webhook/);
  assert.equal(held(), "");
});

test("--feedback-webhook on sets both, and later deploys keep them", () => {
  store(secure(`  ${SECRET}\n`));
  const r = on("--yes");
  assert.match(passes(r), /^Feedback webhook: on$/m);
  assert.match(r.calls, new RegExp(`get-parameter --region us-east-2 --name ${PARAM} --with-decryption`));
  assert.equal(held(), ON);
  assert.match(status(), /^Feedback webhook: on$/m);

  store(null);
  const later = deploy("--yes");
  passes(later);
  assert.doesNotMatch(later.calls, /ssm/);
  assert.equal(held(), ON);
  passes(deploy("--env", envfile(`${BASE}FEEDBACK_WEBHOOK_SECRET=\nTRUSTED_PROXIES=private`), "--yes"));
  assert.equal(held(), ON);
  assert.match(read("srv/zolvery.env"), /^TRUSTED_PROXIES=private\n/m);
  store();
});

test("a failed start puts back what was there", () => {
  put("fail", "");
  refuses(off("--yes"), /is running again/);
  assert.equal(held(), ON);
});

test("any other secret Zolvery accepts is carried in quotes, and replacing leaves no earlier copy", () => {
  store(secure(`\u00a0${ODD}\ufeff`));
  passes(on("--yes"));
  const quoted = pair(`'${ODD.replaceAll("'", "\\'")}'`);
  assert.equal(held(), quoted);
  assert.equal(held("previous/zolvery.env"), "");
  passes(deploy("--env", envfile(BASE), "--yes"));
  assert.equal(held(), quoted);

  store(secure("z"));
  passes(on("--yes"));
  assert.equal(held(), pair("'z'"));
  store();
});

test("they survive a deploy on remote storage, which runs detached", () => {
  put("srv/storage.env", "ZOLVERY_DB=dsql\n");
  put("srv/storage.conf", "ENDPOINT=e\n");
  passes(on("--env", envfile(BASE), "--yes"));
  assert.equal(held(), ON);
  passes(deploy("--yes"));
  assert.equal(held(), ON);
  rmSync(at("srv/storage.env"));
  rmSync(at("srv/storage.conf"));
});

test("--feedback-webhook off removes both and nothing else", () => {
  passes(deploy("--env", envfile(`${BASE}TRUSTED_PROXIES=private\n`), "--yes"));
  store(null);
  const r = off("--yes");
  assert.match(passes(r), /^Feedback webhook: off$/m);
  assert.doesNotMatch(r.calls, /ssm/);
  assert.equal(read("srv/zolvery.env"), `${BASE}TRUSTED_PROXIES=private\n`);
  assert.equal(held("previous/zolvery.env"), "");
  assert.match(status(), /^Feedback webhook: off$/m);
});

test("neither value appears in output or command arguments", () => {
  for (const value of [SECRET, "TestOnly", "back\\slash", ADDRESS]) assert.ok(!seen().includes(value), "a value leaked");
});
