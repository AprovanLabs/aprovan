// Stand-ins for AWS, Docker, and the box, for tests of deploy.sh and host.sh.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "zolvery-deploy-"));
after(() => rmSync(root, { recursive: true, force: true }));
export const at = (...p) => join(root, ...p);
export const read = (...p) => readFileSync(at(...p), "utf8");
export const put = (p, text, mode = 0o644) => writeFileSync(at(p), text, { mode });
export const secure = (Value, Tier = "Standard") => ({ Type: "SecureString", Tier, Value });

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
/** Everything printed or passed as arguments so far. */
export const seen = () => output;
export function run(cmd, ...args) {
  // Two backups in one second would wait for the next.
  rmSync(at("srv", "backups"), { recursive: true, force: true });
  put("calls", "");
  const r = spawnSync(cmd, args, { env, encoding: "utf8" });
  const out = r.stdout + r.stderr;
  output += out + read("calls");
  return { ok: r.status === 0, out, calls: read("calls") };
}
export const deploy = (...args) => run(at("box/zolvery/deploy.sh"), "deploy", at("src"), ...args);
export const passes = (r) => (assert.ok(r.ok, r.out), r.out);
export const refuses = (r, why) => (assert.ok(!r.ok, r.out), assert.match(r.out, why));
export const status = () => passes(run(at("box/zolvery/deploy.sh"), "status"));

export function checkout(dir, source) {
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

export const envfile = (text) => (put("env", text), at("env"));

for (const d of ["bin", "tmp", "srv", "box/zolvery"]) mkdirSync(at(d), { recursive: true });
for (const [name, body] of Object.entries(STUBS)) put(`bin/${name}`, `#!/bin/bash\n${body}\n`, 0o755);
for (const f of ["deploy.sh", "host.sh"])
  put(`box/zolvery/${f}`, readFileSync(join(HERE, f), "utf8").replaceAll("/srv/zolvery", at("srv")), 0o755);
cpSync(join(HERE, "storage.env"), at("box/zolvery/storage.env"));
put("box/ssh.sh", `#!/bin/bash\necho "$1" >>"$ROOT/calls"\nexec bash -c "$1"\n`, 0o755);
put("srv/backup.conf", "BUCKET=b\nREGION=r\n");
put("srv/backup.curl", "x\n");
