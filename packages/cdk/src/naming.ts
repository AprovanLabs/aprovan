import {
  DEFAULT_ENVIRONMENT,
  DEFAULT_ORG,
  DEFAULT_REGION,
  ENVIRONMENTS,
  GLOBAL_SHORT_CODE,
  RegionShortCodeMap,
} from "./constants.js";
import type { Environment, RegionShortCode } from "./types.js";

const sanitize = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

const part = (value: string | undefined, what: string): string => {
  const clean = sanitize(value ?? "");
  if (!clean) throw new Error(`namer: ${what} is required`);
  return clean;
};

const regionShortCode = (region: string): RegionShortCode => {
  const code = (RegionShortCodeMap as Record<string, RegionShortCode>)[region];
  if (!code) throw new Error(`namer: no short code for region ${region}`);
  return code;
};

export interface NameOptions {
  /** The app that owns the resources, such as `zolvery`. */
  projectId: string;
  environment?: string;
  org?: string;
  region?: string;
}

/**
 * Builds names that follow docs/infrastructure.md:
 *
 *   regional()   <app>-<env>-<region>-<name>
 *   global()     <app>-<env>-glb-<name>
 *   universal()  <org>-<app>-<env>-<region>-<name>
 *   parameter()  /<org>/<env>/<app>/<name>
 *
 * The name defaults to `main`.
 */
export class Namer {
  private readonly environment: Environment;
  private readonly org: string;
  private readonly region: string;
  private readonly projectId: string;

  constructor(options: NameOptions) {
    const environment =
      options.environment ?? process.env["ENVIRONMENT"] ?? DEFAULT_ENVIRONMENT;
    if (!(ENVIRONMENTS as readonly string[]).includes(environment))
      throw new Error(
        `namer: environment ${environment} is not one of ${ENVIRONMENTS.join(", ")}`,
      );
    this.environment = environment as Environment;
    this.org = part(options.org ?? process.env["ORG_ID"] ?? DEFAULT_ORG, "org");
    this.projectId = part(options.projectId, "projectId");
    this.region =
      options.region ?? process.env["CDK_DEFAULT_REGION"] ?? DEFAULT_REGION;
    regionShortCode(this.region);
  }

  private build(scope: string, parts: string[]): string {
    const named = parts.length ? parts.map((p) => part(p, "name")) : ["main"];
    return [this.projectId, this.environment, scope, ...named].join("-");
  }

  regional(...parts: string[]): string {
    return this.build(this.getRegionShortCode(), parts);
  }

  global(...parts: string[]): string {
    return this.build(GLOBAL_SHORT_CODE, parts);
  }

  /** For names unique across AWS, such as S3 buckets. */
  universal(...parts: string[]): string {
    const name = this.regional(...parts);
    return this.projectId === this.org ? name : `${this.org}-${name}`;
  }

  /** An SSM parameter or log group path. */
  parameter(...path: string[]): string {
    if (!path.length) throw new Error("namer: parameter name is required");
    const rest = path.map((p) => part(p, "parameter name"));
    return ["", this.org, this.environment, this.projectId, ...rest].join("/");
  }

  getOrg(): string {
    return this.org;
  }

  getEnvironment(): Environment {
    return this.environment;
  }

  getRegion(): string {
    return this.region;
  }

  getRegionShortCode(): RegionShortCode {
    return regionShortCode(this.region);
  }
}

export const namer = (options: NameOptions): Namer => new Namer(options);
