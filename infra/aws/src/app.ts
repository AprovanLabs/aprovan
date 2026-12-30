#!/usr/bin/env node
import "source-map-support/register.js";
import { namer, resolveEnv } from "@aprovan/cdk";
import * as cdk from "aws-cdk-lib";
import { CiStack } from "./stacks/ci.js";
import { MainStack } from "./stacks/main.js";
import { WebStack } from "./stacks/web.js";

const app = new cdk.App();
const { environmentName, account } = resolveEnv();
const env = { account, region: "us-east-2" };
// The deployed stacks and resources carry this prefix. Without it CDK would
// create a second, empty set of stacks.
const names = namer({
  org: "aprovan",
  projectId: "aprovan",
  environment: environmentName,
  region: env.region,
});
const shared = { environmentName, names, terminationProtection: true };

new MainStack(app, names.regional(), { env, ...shared });

new WebStack(app, names.global("web"), {
  env: { account, region: "us-east-1" },
  ...shared,
});

const deployRepositories = (
  process.env["DEPLOY_REPOSITORIES"] ??
  "AprovanLabs/aprovan,AprovanLabs/registry"
)
  .split(",")
  .map((repo) => repo.trim())
  .filter(Boolean);

new CiStack(app, names.regional("ci"), {
  env,
  ...shared,
  repositories: deployRepositories,
});

for (const stack of app.node.children.filter(cdk.Stack.isStack)) {
  cdk.Tags.of(stack).add("project", "aprovan");
  cdk.Tags.of(stack).add("environment", environmentName);
}

app.synth();
