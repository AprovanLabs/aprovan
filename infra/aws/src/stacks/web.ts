import { type Namer } from "@aprovan/cdk";
import {
  CfnOutput,
  Duration,
  Fn,
  RemovalPolicy,
  Stack,
  type StackProps,
} from "aws-cdk-lib";
import { Certificate } from "aws-cdk-lib/aws-certificatemanager";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as s3 from "aws-cdk-lib/aws-s3";
import { StringParameter } from "aws-cdk-lib/aws-ssm";
import type { Construct } from "constructs";

const LAB_ORIGIN_ID = "aprovan-lab-api-lambda";

export interface WebStackProps extends StackProps {
  environmentName: string;
  names: Namer;
}

export class WebStack extends Stack {
  constructor(scope: Construct, id: string, props: WebStackProps) {
    super(scope, id, props);
    const { environmentName, names } = props;

    const certificateArn = StringParameter.valueForStringParameter(
      this,
      `/aprovan/${environmentName}/web/certificate-arn`
    );

    const certificate = Certificate.fromCertificateArn(
      this,
      "Certificate",
      certificateArn
    );

    const bucket = new s3.Bucket(this, "Bucket", {
      bucketName: names.global("web"),
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const rewrite = new cloudfront.Function(this, "StaticRewrite", {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(`
function handler(event) {
  var request = event.request;
  if (!request.uri.includes(".") && !request.uri.endsWith("/")) request.uri += "/";
  if (request.uri.endsWith("/")) request.uri += "index.html";
  return request;
}`),
    });

    // The Lab's Lambda, deployed from the experiments repo. Its
    // configure-cloudfront-lab-gate.sh script rewrites these routes on every
    // Lab publish and looks for this origin id, so keep the two in step.
    const labUrl = StringParameter.valueForStringParameter(
      this,
      `/aprovan/${environmentName}/lab/function-url`,
    );
    const labBehavior: cloudfront.BehaviorOptions = {
      origin: new origins.HttpOrigin(Fn.select(2, Fn.split("/", labUrl)), {
        originId: LAB_ORIGIN_ID,
        protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
        readTimeout: Duration.seconds(30),
        keepaliveTimeout: Duration.seconds(5),
      }),
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy:
        cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
    };

    const distribution = new cloudfront.Distribution(this, "Distribution", {
      domainNames: ["aprovan.com"],
      certificate,
      minimumProtocolVersion:
        cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      defaultRootObject: "index.html",
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        functionAssociations: [
          {
            function: rewrite,
            eventType: cloudfront.FunctionEventType.VIEWER_REQUEST,
          },
        ],
      },
      additionalBehaviors: {
        "lab/*": labBehavior,
        "api/lab/*": labBehavior,
        lab: labBehavior,
      },
    });

    new CfnOutput(this, "CertificateArn", {
      value: certificate.certificateArn,
    });
    new CfnOutput(this, "DistributionDomain", {
      value: distribution.distributionDomainName,
    });
    new CfnOutput(this, "DistributionId", {
      value: distribution.distributionId,
    });
    new CfnOutput(this, "BucketName", { value: bucket.bucketName });

    // Cross-repo discovery contract: sibling projects (e.g. the registry) that
    // sync static assets into this bucket read these to find the deploy target
    // instead of hardcoding ids. Parameters live in this stack's region.
    new StringParameter(this, "WebBucketParam", {
      parameterName: `/aprovan/${environmentName}/web/bucket`,
      description: `Aprovan ${environmentName} shared web bucket name`,
      stringValue: bucket.bucketName,
    });
    new StringParameter(this, "WebDistributionIdParam", {
      parameterName: `/aprovan/${environmentName}/web/distribution-id`,
      description: `Aprovan ${environmentName} aprovan.com CloudFront distribution id`,
      stringValue: distribution.distributionId,
    });
  }
}
