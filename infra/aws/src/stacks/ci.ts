import { type Namer } from "@aprovan/cdk";
import { CfnOutput, Stack, type StackProps } from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import type { Construct } from "constructs";

export interface CiStackProps extends StackProps {
  environmentName: string;
  names: Namer;
  /** The shared aprovan.com distribution, which lives in another region. */
  distributionId: string;
}

const GITHUB_OIDC_URL = "https://token.actions.githubusercontent.com";

// Only workflows on Registry's main branch. GitHub may send either the
// classic subject or the one with immutable ids.
const SUBJECTS = [
  "repo:AprovanLabs/registry:ref:refs/heads/main",
  "repo:AprovanLabs@98067664/registry@1194733705:ref:refs/heads/main",
];

/**
 * GitHub Actions OIDC provider and the role Registry's workflows assume. It
 * can publish the Registry site under `registry/` and read Registry's test
 * credentials. Every other SSM parameter is out of its reach, so secrets can
 * live under `/aprovan/`.
 */
export class CiStack extends Stack {
  readonly deployRole: iam.Role;

  constructor(scope: Construct, id: string, props: CiStackProps) {
    super(scope, id, props);
    const { environmentName, names, distributionId } = props;
    const { account } = this;

    const provider = new iam.OpenIdConnectProvider(this, "GitHubOidc", {
      url: GITHUB_OIDC_URL,
      clientIds: ["sts.amazonaws.com"],
    });

    const principal = new iam.OpenIdConnectPrincipal(provider, {
      StringEquals: {
        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
        "token.actions.githubusercontent.com:sub": SUBJECTS,
      },
    });

    const webBucket = `arn:aws:s3:::${names.global("web")}`;

    this.deployRole = new iam.Role(this, "RegistryDeployRole", {
      roleName: names.regional("registry-deploy"),
      description:
        "Assumed by GitHub Actions to deploy the registry web app and run its nightly checks",
      assumedBy: principal,
    });

    // Static site → registry/ in the shared aprovan.com bucket.
    this.deployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "SyncRegistrySite",
        actions: ["s3:PutObject", "s3:DeleteObject", "s3:GetObject"],
        resources: [`${webBucket}/registry/*`],
      }),
    );
    this.deployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "ListRegistrySite",
        actions: ["s3:ListBucket"],
        resources: [webBucket],
        conditions: { StringLike: { "s3:prefix": ["registry/", "registry/*"] } },
      }),
    );

    // Invalidate the CloudFront cache after a sync.
    this.deployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "InvalidateDistribution",
        actions: [
          "cloudfront:CreateInvalidation",
          "cloudfront:GetInvalidation",
        ],
        resources: [
          `arn:aws:cloudfront::${account}:distribution/${distributionId}`,
        ],
      }),
    );

    const parameter = (region: string, path: string) =>
      `arn:aws:ssm:${region}:${account}:parameter/aprovan/${path}`;
    const webParameters = ["bucket", "distribution-id"].map((name) =>
      parameter("us-east-1", `${environmentName}/web/${name}`),
    );
    const testCredentials = parameter(this.region, "tst/registry/utdk/*");

    this.deployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "ReadWebParameters",
        actions: ["ssm:GetParameter"],
        resources: webParameters,
      }),
    );
    // Read by packages/utdk-e2e in the registry repo.
    this.deployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "ReadTestCredentials",
        actions: ["ssm:GetParameter", "ssm:GetParameters"],
        resources: [testCredentials],
      }),
    );
    // Keeps a later, broader grant from exposing other parameters.
    this.deployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "NoOtherParameters",
        effect: iam.Effect.DENY,
        actions: ["ssm:*"],
        notResources: [...webParameters, testCredentials],
      }),
    );

    new CfnOutput(this, "GitHubOidcProviderArn", {
      value: provider.openIdConnectProviderArn,
    });
    new CfnOutput(this, "RegistryDeployRoleArn", {
      value: this.deployRole.roleArn,
      description: `Set as vars.AWS_DEPLOY_ROLE_ARN in the ${environmentName} registry repo`,
      exportName: names.regional("registry-deploy-role-arn"),
    });
  }
}
