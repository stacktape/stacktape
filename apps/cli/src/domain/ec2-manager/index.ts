import type { _InstanceType, InstanceTypeInfo } from '@aws-sdk/client-ec2';
import type {
  DescribeInstanceTypeLimitsCommandOutput,
  OpenSearchPartitionInstanceType
} from '@aws-sdk/client-opensearch';
import { operationProgress } from '@application-services/operation-manager';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import compose from '@utils/compose';
import { cancelablePublicMethods, skipInitIfInitialized } from '@utils/decorators';

const memoryInMiB = ({ InstanceType, MemoryInfo }: InstanceTypeInfo) => {
  if (MemoryInfo?.SizeInMiB === undefined)
    throw new Error(`EC2 returned no memory size for instance type ${InstanceType}.`);
  return MemoryInfo.SizeInMiB;
};

class EC2Manager {
  ec2InstanceTypes: InstanceTypeInfo[] = [];
  openSearchInstanceTypes: {
    [version: string]: { [instanceType: string]: DescribeInstanceTypeLimitsCommandOutput };
  } = {};

  init = async ({
    instanceTypes,
    openSearchInstanceTypes
  }: {
    instanceTypes: string[];
    openSearchInstanceTypes?: {
      version: string;
      instanceType: string;
    }[];
  }) => {
    if (instanceTypes?.length || openSearchInstanceTypes?.length) {
      const fetchEc2InfoActivity = operationProgress.start({ kind: 'FETCH_EC2_INFO', title: 'Fetching EC2 info' });
      const [ec2InstanceTypes] = await Promise.all([
        instanceTypes.length
          ? awsSdkManager.ec2.getInstanceTypes({
              instanceTypes: instanceTypes as _InstanceType[]
            })
          : [],
        // awsSdkManager.ecs.setAccountSetting('awsvpcTrunking', 'enabled'),
        openSearchInstanceTypes &&
          Promise.all(
            openSearchInstanceTypes.map(async ({ version, instanceType }) => {
              if (!this.openSearchInstanceTypes[version]) {
                this.openSearchInstanceTypes[version] = {};
              }
              this.openSearchInstanceTypes[version][instanceType] =
                await awsSdkManager.openSearch.getInstanceTypeLimits({
                  openSearchVersion: version,
                  instanceType: instanceType as OpenSearchPartitionInstanceType
                });
            })
          )
      ]);
      this.ec2InstanceTypes = ec2InstanceTypes;
      fetchEc2InfoActivity.succeed();
    }
  };

  getInstanceWithLowestMemory = ({ instanceTypes }: { instanceTypes: string[] }) => {
    return this.ec2InstanceTypes
      .filter(({ InstanceType }) => InstanceType !== undefined && instanceTypes.includes(InstanceType))
      .sort((type1, type2) => memoryInMiB(type1) - memoryInMiB(type2))[0];
  };

  checkOpenSearchEbsSupport = ({ instanceTypesUsed, version }: { instanceTypesUsed: string[]; version: string }) => {
    if (!instanceTypesUsed.length) {
      return { gp3Supported: true, ebsSupported: true };
    }

    const versionInfo = this.openSearchInstanceTypes[version];
    if (!versionInfo) {
      return { gp3Supported: true, ebsSupported: true };
    }

    const missingInstanceType = instanceTypesUsed.some((instanceType) => !versionInfo[instanceType]);
    if (missingInstanceType) {
      return { gp3Supported: true, ebsSupported: true };
    }

    const instanceStorageLimits = instanceTypesUsed.map((instanceType) => {
      const storageTypes = this.openSearchInstanceTypes[version][instanceType].LimitsByRole?.data?.StorageTypes;
      if (!storageTypes) throw new Error(`OpenSearch returned no storage limits for instance type ${instanceType}.`);
      return storageTypes;
    });
    return {
      gp3Supported:
        instanceTypesUsed.length &&
        instanceStorageLimits.every((supportedStorageTypesForInstance) =>
          supportedStorageTypesForInstance.some(({ StorageSubTypeName }) => StorageSubTypeName === 'gp3')
        ),
      ebsSupported: instanceStorageLimits.every((supportedStorageTypesForInstance) =>
        supportedStorageTypesForInstance.some(({ StorageTypeName }) => StorageTypeName === 'ebs')
      )
    };
  };
}

export const ec2Manager = compose(skipInitIfInitialized, cancelablePublicMethods)(new EC2Manager());
