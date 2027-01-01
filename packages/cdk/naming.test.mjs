import assert from "node:assert/strict";
import { test } from "node:test";
import { namer } from "./dist/index.js";

const core = namer({ org: "aprovan", projectId: "aprovan", environment: "prd", region: "us-east-2" });
const zolvery = namer({ org: "aprovan", projectId: "zolvery", environment: "prd", region: "us-east-2" });

test("core names stay as deployed", () => {
  assert.equal(core.regional(), "aprovan-prd-use2-main");
  assert.equal(core.regional("ci"), "aprovan-prd-use2-ci");
  assert.equal(core.regional("registry-deploy"), "aprovan-prd-use2-registry-deploy");
  assert.equal(core.global("web"), "aprovan-prd-glb-web");
  for (const n of ["users", "workspaces", "memberships", "invites", "identity", "post-confirmation", "public-client"])
    assert.equal(core.regional(n), `aprovan-prd-use2-${n}`);
});

test("universal names keep the region and name the org once", () => {
  assert.equal(zolvery.universal("files"), "aprovan-zolvery-prd-use2-files");
  assert.equal(core.universal("archive"), "aprovan-prd-use2-archive");
});

test("parameters", () => {
  assert.equal(zolvery.parameter("posthog-secret-key"), "/aprovan/prd/zolvery/posthog-secret-key");
  const t = namer({ org: "aprovan", projectId: "registry", environment: "tst", region: "us-east-1" });
  assert.equal(t.parameter("utdk", "Token"), "/aprovan/tst/registry/utdk/token");
  assert.equal(t.regional("a", "b"), "registry-tst-use1-a-b");
});

test("refuses incomplete names", () => {
  assert.throws(() => namer({}), /projectId/);
  assert.throws(() => namer({ projectId: "x", environment: "prod" }), /environment/);
  assert.throws(() => namer({ projectId: "x", environment: "prd", region: "eu-west-1" }), /region/);
  assert.throws(() => zolvery.parameter(), /required/);
});
