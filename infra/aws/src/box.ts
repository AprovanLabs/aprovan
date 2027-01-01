#!/usr/bin/env node
// A separate CDK app, so the box deploys without touching the core stacks.
import { readFileSync } from 'node:fs';
import { namer, resolveEnv } from '@aprovan/cdk';
import {
  App,
  CfnOutput,
  Fn,
  RemovalPolicy,
  Stack,
  Tags,
  type StackProps,
} from 'aws-cdk-lib';
import { CfnInstance } from 'aws-cdk-lib/aws-lightsail';
import type { Construct } from 'constructs';

/**
 * One persistent Lightsail instance for containers. It has no IAM role, no
 * credentials, and no VPC peering. See ../box/README.md.
 */
export class BoxStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);
    const setup = readFileSync(
      new URL('../box/setup.sh', import.meta.url),
      'utf8',
    );
    const box = new CfnInstance(this, 'Box', {
      instanceName: id,
      // 2 vCPUs, 2 GB memory, 60 GB disk, $12 a month with public IPv4.
      // Lightsail cannot change the bundle or image in place, and
      // CloudFormation cannot adopt an instance made from a snapshot.
      bundleId: 'small_3_0',
      blueprintId: 'ubuntu_24_04',
      availabilityZone: Fn.select(0, Fn.getAzs()),
      addOns: [
        {
          addOnType: 'AutoSnapshot',
          autoSnapshotAddOnRequest: { snapshotTimeOfDay: '08:00' },
        },
      ],
      // Only the browser SSH client in the Lightsail console gets in.
      networking: {
        ports: [
          {
            protocol: 'tcp',
            fromPort: 22,
            toPort: 22,
            cidrListAliases: ['lightsail-connect'],
          },
        ],
      },
      // Lightsail may run launch scripts with sh, so hand this one to bash.
      userData: `cat >/root/box-setup.sh <<'BOX_SETUP'\n${setup}BOX_SETUP\nbash /root/box-setup.sh\n`,
    });
    box.applyRemovalPolicy(RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE);
    // ../box/ssh.sh finds the live instance by this tag.
    Tags.of(box).add('box', id);

    new CfnOutput(this, 'InstanceName', { value: box.ref });
    new CfnOutput(this, 'PublicIp', { value: box.attrPublicIpAddress });
  }
}

const app = new App();
const { environmentName, env } = resolveEnv();
const names = namer({
  projectId: 'aprovan',
  environment: environmentName,
  region: env.region,
});
// The live box predates the naming convention. Another name would create a
// second, empty box, and deploy scripts find this one by its tag.
const id = `${names.getEnvironment()}-${names.getRegionShortCode()}-box`;
const stack = new BoxStack(app, id, { env });
Tags.of(stack).add('project', 'aprovan');
Tags.of(stack).add('environment', environmentName);
app.synth();
