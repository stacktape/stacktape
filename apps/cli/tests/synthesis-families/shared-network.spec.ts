/**
 * A stage in the shared non-production network (`stacktape-network`): its template creates no VPC, every network
 * interface it creates carries the stage's group, and nothing it creates admits the network's CIDR, which also holds
 * every other non-production stage.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { SharedNetwork } from '@domain-services/vpc-manager';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { synthesizeFixture } from '../characterization/synthesis-fixture';
import { at, listAt, recordAt, textAt } from '../../scripts/support/json-path';

type Resource = { Type: string; Properties?: Record<string, unknown>; DependsOn?: string | string[] };

const network: SharedNetwork = {
  vpcId: 'vpc-0shared',
  vpcCidr: '10.231.0.0/16',
  publicSubnets: ['a', 'b', 'c'].map((zone) => ({ id: `subnet-public-${zone}`, availabilityZone: `eu-west-1${zone}` })),
  privateSubnets: ['a', 'b', 'c'].map((zone) => ({
    id: `subnet-private-${zone}`,
    availabilityZone: `eu-west-1${zone}`
  })),
  natPublicIp: '203.0.113.7'
};
const stageGroup = { Ref: cfLogicalNames.stageNetworkSecurityGroup() };

let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'stacktape-shared-network-'));
  await writeFile(join(directory, 'handler.ts'), 'export default async () => ({ statusCode: 200 });\n');
});
afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

const vpcFunction = (extra = '') => `
    type: function
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: handler.ts
      joinDefaultVpc: true${extra}`;

const stage = ({ apiConnectTo }: { apiConnectTo?: string } = {}) => `stackConfig:
  nat: ec2
resources:
  orders:
    type: relational-database
    properties:
      credentials:
        masterUserPassword: synthetic-password
      engine:
        type: postgres
        properties:
          version: '16'
          primaryInstance:
            instanceSize: db.t4g.micro
      accessibility:
        accessibilityMode: vpc
  cache:
    type: redis
    properties:
      engine:
        type: valkey
        properties:
          instanceSize: cache.t4g.micro
      defaultUserPassword: synthetic-redis-password
  internalLb:
    type: application-load-balancer
    properties:
      interface: internal
  api:${vpcFunction(apiConnectTo ? `\n      connectTo: [${apiConnectTo}]` : '')}
  worker:
    type: worker-service
    properties:
      packaging:
        type: prebuilt-image
        properties:
          image: example.invalid/image:tag
      resources: { cpu: 0.25, memory: 512 }
      usePrivateSubnetsWithNAT: true
`;

const synthesize = async (
  config: string,
  deployedTemplate?: CloudFormationTemplate,
  sharedNetwork: SharedNetwork = network
) => {
  await writeFile(join(directory, 'stacktape.yml'), config);
  return synthesizeFixture({
    configPath: join(directory, 'stacktape.yml'),
    workingDir: directory,
    identity: { projectName: 'shop', stage: 'dev' },
    sharedNetwork: { network: sharedNetwork, usesNat: true },
    deployedTemplate
  });
};

const resources = (template: CloudFormationTemplate) => template.Resources as Record<string, Resource>;
const json = (value: unknown) => JSON.stringify(value);

describe('a stage in the shared network', () => {
  let template: CloudFormationTemplate;
  beforeAll(async () => {
    template = await synthesize(stage());
  });

  test('creates no VPC, subnet, route, gateway or NAT, and depends on none', () => {
    const networkTypes = [
      'AWS::EC2::VPC',
      'AWS::EC2::Subnet',
      'AWS::EC2::RouteTable',
      'AWS::EC2::Route',
      'AWS::EC2::InternetGateway',
      'AWS::EC2::VPCGatewayAttachment',
      'AWS::EC2::NatGateway',
      'AWS::EC2::VPCEndpoint',
      'AWS::AutoScaling::AutoScalingGroup'
    ];
    expect(Object.values(resources(template)).filter(({ Type }) => networkTypes.includes(Type))).toEqual([]);
    for (const [logicalId, resource] of Object.entries(resources(template))) {
      for (const dependency of [resource.DependsOn ?? []].flat()) {
        expect(`${logicalId} -> ${dependency in resources(template) ? 'ok' : dependency}`).toBe(`${logicalId} -> ok`);
      }
    }
    expect(json(template)).toContain('subnet-private-a');
    expect(json(template)).toContain('vpc-0shared');
  });

  test('imports the network and the NAT in its own group, so neither can be deleted while the stage uses it', () => {
    const group = resources(template)[cfLogicalNames.stageNetworkSecurityGroup()];
    expect(group.Properties?.VpcId).toEqual({ 'Fn::ImportValue': 'stacktape-network-vpc-id' });
    expect(group.Properties?.Tags).toContainEqual({
      Key: 'stacktape:network-nat',
      Value: { 'Fn::ImportValue': 'stacktape-network-nat-id' }
    });
    expect(group.Properties?.SecurityGroupIngress).toBeUndefined();
  });

  test('admits nothing by CIDR: vpc-mode database, Redis and the internal load balancer admit the stage group only', () => {
    const groups = Object.entries(resources(template)).filter(([, { Type }]) => Type === 'AWS::EC2::SecurityGroup');
    expect(json(groups)).not.toContain('10.231.');
    expect(json(groups)).not.toContain('172.16.');
    for (const logicalId of [
      cfLogicalNames.dbSecurityGroup('orders'),
      cfLogicalNames.redisSecurityGroup('cache'),
      cfLogicalNames.loadBalancerSecurityGroup('internalLb')
    ]) {
      const ingress = listAt(resources(template)[logicalId], 'Properties', 'SecurityGroupIngress');
      expect(ingress.length).toBeGreaterThan(0);
      for (const rule of ingress) expect(at(rule, 'SourceSecurityGroupId')).toEqual(stageGroup);
    }
  });

  test('every network interface the stage creates carries the stage group', () => {
    const fn = resources(template)[cfLogicalNames.lambda('api')];
    expect(at(fn, 'Properties', 'VpcConfig', 'SecurityGroupIds')).toContainEqual(stageGroup);
    expect(at(fn, 'Properties', 'VpcConfig', 'SubnetIds')).toEqual([
      'subnet-private-a',
      'subnet-private-b',
      'subnet-private-c'
    ]);
    const service = resources(template)[cfLogicalNames.ecsService('worker', false)];
    expect(at(service, 'Properties', 'NetworkConfiguration', 'AwsvpcConfiguration', 'SecurityGroups')).toContainEqual(
      stageGroup
    );
    const lb = Object.values(resources(template)).find(
      ({ Type }) => Type === 'AWS::ElasticLoadBalancingV2::LoadBalancer'
    );
    expect(lb?.Properties?.SecurityGroups).toContainEqual(stageGroup);
  });

  test('a function that changes connections keeps its previous group for one deploy, next to the stage group', async () => {
    const moved = await synthesize(stage({ apiConnectTo: 'orders' }), template);
    const fn = resources(moved)[cfLogicalNames.lambda('api')];
    const groups = listAt(fn, 'Properties', 'VpcConfig', 'SecurityGroupIds');
    expect(groups).toContainEqual(stageGroup);
    const previous = textAt(
      resources(template)[cfLogicalNames.lambda('api')],
      'Properties',
      'VpcConfig',
      'SecurityGroupIds',
      0,
      'Ref'
    );
    expect(at(groups, 0, 'Ref')).not.toBe(previous);
    expect(resources(moved)[previous]?.Type).toBe('AWS::EC2::SecurityGroup');
  });
});

describe('a function in the no-access group of the shared network', () => {
  const NO_ACCESS = 'sg-0noaccess';
  const withNoAccess: SharedNetwork = { ...network, noAccessSecurityGroupId: NO_ACCESS };
  const groupsOf = (template: CloudFormationTemplate, fn: string) =>
    listAt(resources(template)[cfLogicalNames.lambda(fn)], 'Properties', 'VpcConfig', 'SecurityGroupIds');
  /** A stage whose only private resource admits the functions that connect to it, not the whole stage. */
  const scopedStage = ({ apiConnectTo }: { apiConnectTo?: string } = {}) => `stackConfig:
  nat: ec2
resources:
  orders:
    type: relational-database
    properties:
      credentials:
        masterUserPassword: synthetic-password
      engine:
        type: postgres
        properties:
          version: '16'
          primaryInstance:
            instanceSize: db.t4g.micro
      accessibility:
        accessibilityMode: scoping-workloads-in-vpc
  api:${vpcFunction(apiConnectTo ? `\n      connectTo: [${apiConnectTo}]` : '')}
  reporter:${vpcFunction('\n      connectTo: [orders]')}
`;

  let template: CloudFormationTemplate;
  beforeAll(async () => {
    template = await synthesize(scopedStage(), undefined, withNoAccess);
  });

  test('replaces both stage groups for a new function that connects to nothing private', () => {
    expect(groupsOf(template, 'api')).toEqual([NO_ACCESS]);
    const fn = resources(template)[cfLogicalNames.lambda('api')];
    expect(at(fn, 'Properties', 'VpcConfig', 'SubnetIds')).toEqual([
      'subnet-private-a',
      'subnet-private-b',
      'subnet-private-c'
    ]);
    // No function uses the stage's plain function group, so it is not created. The stage group stays: its import keeps
    // the network from being removed while the stage exists.
    expect(resources(template)[cfLogicalNames.vpcFunctionsSecurityGroup()]).toBeUndefined();
    expect(resources(template)[cfLogicalNames.stageNetworkSecurityGroup()]?.Type).toBe('AWS::EC2::SecurityGroup');
  });

  test('keeps the stage groups of a function that connects to a database, and nothing admits the no-access group', () => {
    const reporter = groupsOf(template, 'reporter');
    expect(reporter).toContainEqual(stageGroup);
    expect(reporter).not.toContain(NO_ACCESS);
    const others = Object.entries(resources(template)).filter(([, { Type }]) => Type !== 'AWS::Lambda::Function');
    expect(json(others)).not.toContain(NO_ACCESS);
    const ingress = resources(template)[cfLogicalNames.dbSecurityGroup('orders')].Properties?.SecurityGroupIngress;
    expect(json(ingress)).not.toContain(cfLogicalNames.stageNetworkSecurityGroup());
  });

  test('is not used while anything in the stage admits the whole stage group', async () => {
    // vpc-mode database, Redis and an internal load balancer: every function of the stage reaches them.
    const admitting = await synthesize(stage(), undefined, withNoAccess);
    expect(groupsOf(admitting, 'api')).toContainEqual(stageGroup);
    expect(json(admitting)).not.toContain(NO_ACCESS);
  });

  test('keeps a deployed function in the group it runs in, and moves it only when its group changes anyway', async () => {
    // Deployed before the network had the group: the function stays in the stage's plain group.
    const deployed = await synthesize(scopedStage(), undefined, network);
    const kept = await synthesize(scopedStage(), deployed, withNoAccess);
    expect(groupsOf(kept, 'api')).toEqual(groupsOf(deployed, 'api'));
    expect(groupsOf(kept, 'api')).toContainEqual(stageGroup);

    // Its connections change: Lambda moves it anyway, so it moves to the no-access group. The previous group stays for
    // that deploy, as for any move.
    const connected = await synthesize(scopedStage({ apiConnectTo: 'orders' }), undefined, network);
    const moved = await synthesize(scopedStage(), connected, withNoAccess);
    expect(groupsOf(moved, 'api')).toEqual([NO_ACCESS]);
    const previous = textAt(groupsOf(connected, 'api'), 0, 'Ref');
    expect(resources(moved)[previous]?.Type).toBe('AWS::EC2::SecurityGroup');

    // A function in the no-access group stays there, and leaves it when it starts connecting.
    expect(groupsOf(await synthesize(scopedStage(), template, withNoAccess), 'api')).toEqual([NO_ACCESS]);
    const leaving = await synthesize(scopedStage({ apiConnectTo: 'orders' }), template, withNoAccess);
    expect(groupsOf(leaving, 'api')).toContainEqual(stageGroup);
  });

  test('fails the deploy when a resource admits the stage group next to a function in the no-access group', async () => {
    const { assertNoAccessGroupIsolation } = await import('../../src/domain/shared-network/no-access-group');
    const admitting: CloudFormationTemplate = {
      Resources: {
        Ingress: {
          Type: 'AWS::EC2::SecurityGroupIngress',
          Properties: { GroupId: 'sg-x', SourceSecurityGroupId: { 'Fn::GetAtt': [stageGroup.Ref, 'GroupId'] } }
        }
      }
    };
    await expect(assertNoAccessGroupIsolation(admitting)).rejects.toThrow('admits the stage group');
  });
});

describe('the shared NAT stack', () => {
  test('creates its instance profile through its own function, not the 2-minute AWS::IAM::InstanceProfile', async () => {
    const { buildSharedNatTemplate, SHARED_NAT_CONTRACT_VERSION } =
      await import('../../src/domain/shared-network/template');
    const nat = buildSharedNatTemplate({ region: 'eu-west-1' });
    expect(Object.values(nat.Resources).map(({ Type }) => Type)).not.toContain('AWS::IAM::InstanceProfile');
    expect(at(nat.Resources, 'InstanceProfile', 'Type')).toBe('AWS::CloudFormation::CustomResource');
    expect(at(nat.Resources, 'InstanceProfile', 'Properties', 'ServiceToken')).toEqual({
      'Fn::GetAtt': ['InstanceProfileFunction', 'Arn']
    });
    expect(at(nat, 'Resources', 'LaunchTemplate', 'Properties', 'LaunchTemplateData', 'IamInstanceProfile')).toEqual({
      Arn: { 'Fn::GetAtt': ['InstanceProfile', 'Arn'] }
    });
    // CloudFormation takes at most 4,096 characters of inline code.
    expect(textAt(nat.Resources.InstanceProfileFunction, 'Properties', 'Code', 'ZipFile').length).toBeLessThanOrEqual(
      4096
    );
    // NAT stacks deployed with AWS::IAM::InstanceProfile are never updated to this template; see the upgrade below.
    expect(SHARED_NAT_CONTRACT_VERSION).toBe(2);
  });

  test('an older NAT stack is upgraded to the current boot script and nothing else, which replaces its instance once', async () => {
    const { buildSharedNatTemplate, upgradeSharedNatTemplate } =
      await import('../../src/domain/shared-network/template');
    const current = buildSharedNatTemplate({ region: 'eu-west-1' }) as unknown as {
      Resources: Record<string, Resource>;
      Outputs: Record<string, { Value: unknown }>;
    };
    // A version 1 stack as an older CLI deployed it: its own instance profile and a boot script without the swap file.
    const deployed = structuredClone(current);
    deployed.Resources.InstanceProfile = {
      Type: 'AWS::IAM::InstanceProfile',
      Properties: { Roles: [{ Ref: 'Role' }] }
    } satisfies Resource;
    delete deployed.Resources.InstanceProfileFunction;
    recordAt(deployed.Resources.LaunchTemplate, 'Properties', 'LaunchTemplateData').UserData = {
      'Fn::Base64': 'old boot script'
    };
    deployed.Outputs.ContractVersion = { Value: '1' };

    const upgraded = upgradeSharedNatTemplate(deployed as never, current as never) as unknown as typeof current;
    expect(at(upgraded, 'Resources', 'LaunchTemplate', 'Properties', 'LaunchTemplateData', 'UserData')).toEqual(
      at(current, 'Resources', 'LaunchTemplate', 'Properties', 'LaunchTemplateData', 'UserData')
    );
    expect(
      JSON.stringify(at(upgraded, 'Resources', 'LaunchTemplate', 'Properties', 'LaunchTemplateData', 'UserData'))
    ).toContain('swapon /swapfile');
    expect(upgraded.Outputs.ContractVersion).toEqual({ Value: '2' });
    // Everything else is the deployed template: the instance profile keeps its form.
    const { LaunchTemplate: _upgradedLaunchTemplate, ...upgradedRest } = upgraded.Resources;
    const { LaunchTemplate: _deployedLaunchTemplate, ...deployedRest } = deployed.Resources;
    expect(upgradedRest).toEqual(deployedRest);
    expect(upgraded.Resources.InstanceProfile.Type).toBe('AWS::IAM::InstanceProfile');
  });
});

describe('the shared network stack', () => {
  test('adds its janitor and the no-access group without touching the resources or exports of version 1', async () => {
    const { buildSharedNetworkTemplate } = await import('../../src/domain/shared-network/template');
    const networkTemplate = buildSharedNetworkTemplate() as unknown as {
      Resources: Record<string, Resource>;
      Outputs: Record<string, { Export?: { Name: string } }>;
    };
    const version3 = ['NoAccessSecurityGroup', 'KeeperRole', 'Keeper'];
    const janitor = Object.keys(networkTemplate.Resources).filter((logicalId) => logicalId.startsWith('Janitor'));
    expect(janitor.sort()).toEqual([
      'JanitorDeletionBarrier',
      'JanitorFunction',
      'JanitorLogGroup',
      'JanitorRole',
      'JanitorSchedule'
    ]);
    // Version 1 resources neither reference nor depend on the janitor, so the upgrade only adds resources.
    const version1 = Object.entries(networkTemplate.Resources).filter(
      ([logicalId]) => !logicalId.startsWith('Janitor') && !version3.includes(logicalId)
    );
    expect(version1).toHaveLength(22);
    for (const [, resource] of version1) {
      expect(JSON.stringify(resource)).not.toContain('Janitor');
      expect(JSON.stringify(resource)).not.toMatch(/"(Keeper|NoAccess)/);
    }
    // The janitor must not reference the keepers' resources: its barrier waits for them to be deleted first.
    for (const [logicalId, resource] of Object.entries(networkTemplate.Resources)) {
      if (logicalId.startsWith('Janitor')) expect(JSON.stringify(resource)).not.toMatch(/"(Keeper|NoAccess)/);
    }
    expect(networkTemplate.Resources.NoAccessSecurityGroup.Properties?.SecurityGroupIngress).toBeUndefined();
    expect(networkTemplate.Resources.NoAccessSecurityGroup.Properties?.SecurityGroupEgress).toBeUndefined();
    expect(
      Object.values(networkTemplate.Outputs)
        .flatMap(({ Export }) => (Export ? [Export.Name] : []))
        .sort()
    ).toEqual([
      'stacktape-network-no-access-security-group-id',
      'stacktape-network-private-route-table-ids',
      'stacktape-network-private-subnet-ids',
      'stacktape-network-public-subnet-ids',
      'stacktape-network-vpc-id'
    ]);
  });

  test("keeps the janitor's function and role until everything else of the stack is deleted", async () => {
    const { buildSharedNetworkTemplate } = await import('../../src/domain/shared-network/template');
    const { Resources } = buildSharedNetworkTemplate() as unknown as { Resources: Record<string, Resource> };
    // CloudFormation deletes a resource only after everything that depends on it. The barrier, whose delete waits for
    // the rest of the stack, depends on the function and the role; the rest of the janitor depends on the role.
    expect(Resources.JanitorDeletionBarrier.Properties?.ServiceToken).toEqual({
      'Fn::GetAtt': ['JanitorFunction', 'Arn']
    });
    expect(Resources.JanitorDeletionBarrier.DependsOn).toEqual(['JanitorRole']);
    // The keepers' role outlives the no-access group, whose delete waits for Lambda to release their interfaces:
    // CloudFormation deletes a resource before what it depends on.
    expect(Resources.NoAccessSecurityGroup.DependsOn).toEqual(['KeeperRole']);
    expect(Resources.KeeperRole.DependsOn).toBeUndefined();
    expect(Resources.JanitorFunction.Properties?.Role).toEqual({ 'Fn::GetAtt': ['JanitorRole', 'Arn'] });
    expect(Resources.JanitorLogGroup.DependsOn).toEqual(['JanitorRole']);
    // What deletes resources applies in CloudFormation's session only, never in the function's own.
    const statements = listAt(Resources.JanitorRole, 'Properties', 'Policies', 0, 'PolicyDocument', 'Statement');
    const functionDeletes = new Set([
      'cloudformation:DeleteStack',
      'cloudformation:UpdateTerminationProtection',
      'ssm:DeleteParameter',
      // Only the keepers, which the function creates itself.
      'lambda:DeleteFunction'
    ]);
    const cloudFormationOnly = statements.filter((statement) =>
      JSON.stringify(at(statement, 'Condition') ?? {}).includes('AWSCloudFormation')
    );
    for (const statement of statements) {
      if (cloudFormationOnly.includes(statement)) continue;
      const actions = [at(statement, 'Action')].flat().map((action) => textAt(action));
      const deletes = actions.filter((action) =>
        /:(Delete|Detach|Disassociate|Release|Revoke|Remove|Update)/.test(action)
      );
      expect(deletes.filter((action) => !functionDeletes.has(action))).toEqual([]);
      if (actions.includes('lambda:DeleteFunction')) {
        expect(JSON.stringify(statement)).toContain('stacktape-network-keeper-public');
        expect(JSON.stringify(statement)).not.toContain('*');
      }
    }
  });
});
