// Fails when a stack, resource, or SSM path named in this folder breaks the
// convention in docs/infrastructure.md.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const ENV = "(dev|tst|stg|prd)";
const WORD = "[a-z0-9]+(-[a-z0-9]+)*";
const RESOURCE = new RegExp(`^(aprovan-)?[a-z][a-z0-9]*-${ENV}-(use1|use2|usw1|usw2|glb)-${WORD}$`);
const PATH = new RegExp(`^/aprovan/${ENV}/(env|[a-z][a-z0-9]*/${WORD}(/(${WORD}|[A-Z][A-Z0-9_]*))?)$`);
const PREFIX = new RegExp(`^/aprovan/${ENV}/[a-z][a-z0-9]*$`);

// Live before the convention. Don't add to this list.
const KEPT = new Set([
  "aprovan-glb-billing",
  "Lahilo-Production",
  "prd-use2-zolvery",
  "prd-use2-zolvery-backups",
  "prd-use2-zolvery-storage",
  "test-use2-zolvery",
  "test-use2-zolvery-storage",
  "zolvery-storage-test",
  "zolvery-storage-test-budget",
  "zolvery-storage-usage",
  "/aprovan/prd/alert-relay",
]);

const SKIP = new Set(["node_modules", "dist", "cdk.out"]);
function* files(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* files(p);
    else if (/(\.(sh|ya?ml|ts|mjs|cjs|json)|Makefile)$/.test(e.name) && !/\.test\./.test(e.name)) yield p;
  }
}

/** Replaces interpolated values so templated names can be checked. */
const fill = (s) =>
  s.replace(/\$\{[^}]*\}|\$\([^)]*\)|\$[A-Z_]+/g, (v) => (/env/i.test(v) ? "prd" : "x"));

function problems(text) {
  const found = [];
  const check = (name, rule) => {
    if (!KEPT.has(name) && !rule.test(fill(name))) found.push(name);
  };
  const all = (re) => [...text.matchAll(re)].map((m) => m[1]);
  for (const n of all(/\b[A-Z_]*STACK=["']?((?:\$\{[^}]*\}|[A-Za-z0-9_-])+)/g)) if (!n.startsWith("$")) check(n, RESOURCE);
  for (const n of all(/--stack-name[ =]["']?([A-Za-z][A-Za-z0-9_-]*)/g)) check(n, RESOURCE);
  for (const n of all(/^\s*(?:Alarm|Bucket|Budget|Function|Queue|Role|Table|Topic|User|UserPool)Name:\s*["']?([A-Za-z0-9][\w-]*)["']?\s*$/gm))
    check(n, RESOURCE);
  for (const n of all(/Key:\s*Name,\s*Value:\s*["']?([A-Za-z0-9][\w-]*)/g)) check(n, RESOURCE);
  for (const n of all(/LogGroupName:\s*["']?([/][\w./-]+)/g)) check(n, PATH);
  const either = { test: (n) => PATH.test(n) || PREFIX.test(n) };
  for (const n of all(/\b[A-Z_]*PARAMS?=["']?([/][^\s"'#]+)/g)) check(n, either);
  for (const n of all(/ssm\s+(?:get|put|delete)-parameters?\b[^\n]*?(?:\\\n[^\n]*?)*?--names?\s+["']?([/][^\s"'\\]+)/g)) check(n, PATH);
  for (const n of all(/(?<![\w./*-])(\/aprovan\/(?:\$\{[^}]*\}|\$\([^)]*\)|[\w./-])+)/g)) check(n.replace(/[./]+$/, ""), either);
  return [...new Set(found)];
}

test("names in infra/aws follow the convention", () => {
  const bad = [...files(ROOT)].flatMap((f) =>
    problems(readFileSync(f, "utf8")).map((n) => `${relative(ROOT, f)}: ${n}`),
  );
  assert.deepEqual(bad, [], "see docs/infrastructure.md");
});

test("the check catches names that break it", () => {
  for (const line of [
    "STACK=prd-use2-thing",
    "aws cloudformation deploy --stack-name my-stack",
    "      AlarmName: zolvery-down",
    "      LogGroupName: /aprovan/prd/thing",
    "KEY_PARAM=/thing-secrets/prd/key",
    "aws ssm put-parameter --overwrite \\\n  --name /google/thing",
    'const p = "/aprovan/prod/thing/key";',
  ])
    assert.equal(problems(line).length, 1, line);
  for (const line of [
    "STACK=zolvery-prd-use2-storage",
    "  BucketName: aprovan-zolvery-prd-use2-files",
    "  BucketName: !Sub '${AWS::StackName}'",
    "KEY_PARAM=/aprovan/prd/zolvery/storage-key",
    "PARAMS=/aprovan/tst/zolvery",
    "`/aprovan/${environmentName}/web/bucket`",
    "`/aprovan/${environmentName}/env`",
  ])
    assert.deepEqual(problems(line), [], line);
});
