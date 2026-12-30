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

const GATEWAY_ORIGIN_DOMAIN = "origin.aprovan.app";
// The id CDK first generated. Keeping it leaves the live origin untouched.
const GATEWAY_ORIGIN_ID = "aprovanprdglbwebDistributionOrigin21C7574DE";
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

    // CloudFront allows one function per event type, so the redirect and the
    // rewrite share this function.
    const rewrite = new cloudfront.Function(this, "StaticRewrite", {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(`
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  if (uri === "/chat" || uri.startsWith("/chat/")) {
    var newUri = "/workspace" + uri.slice("/chat".length);
    var qs = request.querystring;
    var pairs = [];
    for (var key in qs) {
      var param = qs[key];
      var values = param.multiValue
        ? param.multiValue.map(function (v) { return v.value; })
        : [param.value];
      for (var i = 0; i < values.length; i++) {
        pairs.push(encodeURIComponent(key) + "=" + encodeURIComponent(values[i]));
      }
    }
    return {
      statusCode: 301,
      statusDescription: "Moved Permanently",
      headers: {
        location: { value: newUri + (pairs.length ? "?" + pairs.join("&") : "") },
      },
    };
  }
  // Anonymous share landing (/share/:key) is a client route outside the
  // /workspace/ Vite base; serve the SPA shell so deep links work.
  if (uri === "/share" || uri.startsWith("/share/")) {
    request.uri = "/workspace/index.html";
    return request;
  }
  if (!request.uri.includes(".") && !request.uri.endsWith("/")) request.uri += "/";
  if (request.uri.endsWith("/")) request.uri += "index.html";
  return request;
}`),
    });

    // The origin request policy replaces Host, so the gateway builds public
    // URLs from X-Forwarded-Host.
    const forwardHost = new cloudfront.Function(this, "GatewayForwardHost", {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(`
function handler(event) {
  var request = event.request;
  request.headers["x-forwarded-host"] = { value: request.headers.host.value };
  return request;
}`),
    });

    // The old gateway, reached through a Cloudflare tunnel.
    const gatewayBehavior: cloudfront.BehaviorOptions = {
      origin: new origins.HttpOrigin(GATEWAY_ORIGIN_DOMAIN, {
        originId: GATEWAY_ORIGIN_ID,
        protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
        readTimeout: Duration.seconds(60),
        keepaliveTimeout: Duration.seconds(60),
      }),
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      functionAssociations: [
        {
          function: forwardHost,
          eventType: cloudfront.FunctionEventType.VIEWER_REQUEST,
        },
      ],
      originRequestPolicy:
        cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
    };

    // The Lab's Lambda, deployed from the experiments repo. Its
    // configure-cloudfront-lab-gate.sh script looks for this origin id.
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
      // The first match wins, so api/lab/* has to come before api/*.
      additionalBehaviors: {
        "lab/*": labBehavior,
        "api/lab/*": labBehavior,
        // /api/gateway/* (REST) and /api/mcp (MCP).
        "api/*": gatewayBehavior,
        // OAuth resource metadata for the MCP endpoint.
        ".well-known/*": gatewayBehavior,
        // Apps published through the gateway.
        "apps/*": gatewayBehavior,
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
