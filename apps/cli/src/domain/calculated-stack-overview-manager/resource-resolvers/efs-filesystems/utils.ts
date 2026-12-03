import { cfnResource } from '@stacktape/cloudformation/resource';
import { ref } from '@stacktape/cloudformation/intrinsics';
import type { StpEfsFilesystem } from '@domain-services/config-manager/resolved-types/efs-filesystem';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { configManager } from '@domain-services/config-manager';
import { getMountsForEfsFilesystem } from '@domain-services/config-manager/utils/efs-filesystems';
import { vpcManager } from '@domain-services/vpc-manager';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';

export const getEfsFilesystem = ({ efsConfig }: { efsConfig: StpEfsFilesystem }) => {
  return cfnResource('AWS::EFS::FileSystem', {
    // Explicit even when off: CloudFormation keeps the previous backup policy when the property disappears.
    BackupPolicy: { Status: efsConfig.backupEnabled ? 'ENABLED' : 'DISABLED' },
    PerformanceMode: 'generalPurpose',
    ThroughputMode: efsConfig.throughputMode || 'elastic',
    ProvisionedThroughputInMibps:
      efsConfig.throughputMode === 'provisioned' ? efsConfig.provisionedThroughputInMibps : undefined,
    Encrypted: true,
    FileSystemTags: stackManager.getTags()
  });
};

export const getEfsSecurityGroup = ({ efsConfig }: { efsConfig: StpEfsFilesystem }) => {
  const { stackName } = calculatedStackOverviewManager.context;
  const { name, nameChain } = efsConfig;
  return cfnResource('AWS::EC2::SecurityGroup', {
    GroupDescription: `Security group for EFS filesystem ${name}`,
    VpcId: vpcManager.getVpcId(),
    Tags: stackManager.getTags(),
    GroupName: awsResourceNames.efsSecurityGroup(name, stackName),
    SecurityGroupIngress: getMountsForEfsFilesystem({
      efsFileSystemNameChain: nameChain,
      admittingCfLogicalName: cfLogicalNames.efsSecurityGroup(name)
    }).map(({ mountingResourceCfLogicalNameOfSecurityGroup }) => ({
      SourceSecurityGroupId: ref(mountingResourceCfLogicalNameOfSecurityGroup),
      FromPort: 2049,
      ToPort: 2049,
      IpProtocol: 'tcp'
    }))
  });
};

/**
 * The subnets of a filesystem's mount targets: one in every availability zone its functions and containers run in.
 * Lambda rejects a function with a subnet in a zone without a mount target, and a task in such a zone cannot mount
 * the filesystem by its DNS name. Mount targets cost nothing; index `i` keeps its subnet, so adding a zone only adds
 * a mount target.
 */
export const getEfsMountTargetSubnetIds = () =>
  vpcManager.getSubnetIdPerAvailabilityZone({
    includePrivateSubnets: configManager.allResourcesRequiringPrivateSubnets.length > 0
  });

export const getEfsMountTargets = ({ efsConfig }: { efsConfig: StpEfsFilesystem }) => {
  const { name } = efsConfig;
  return getEfsMountTargetSubnetIds().map((subnetId) =>
    cfnResource('AWS::EFS::MountTarget', {
      FileSystemId: ref(cfLogicalNames.efsFilesystem(name)),
      SubnetId: subnetId,
      SecurityGroups: [ref(cfLogicalNames.efsSecurityGroup(name))]
    })
  );
};
