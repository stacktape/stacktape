import type { StacktapeConfig } from '@stacktape/config';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { getStpTemplateS3Key } from '../deployment-artifact-manager/artifact-names';
import { computeDeployPrice, type DeployPriceV1 } from './deploy-price';
import { formatDeployPrice } from './format';

/**
 * Starts pricing a stack's new configuration against its deployed version. Call it as soon as the configuration and
 * the stack's release are known; it runs while the deploy builds, reads only the deployment bucket, and never rejects.
 */
export const startStackPriceEstimate = ({
  config,
  region,
  sharedNetwork,
  bucketName,
  deployedVersion
}: {
  config: StacktapeConfig;
  region: string;
  sharedNetwork?: boolean;
  bucketName: string;
  /** The release that runs now; undefined for a stack that is being created. */
  deployedVersion: string | null | undefined;
}): Promise<DeployPriceV1> =>
  computeDeployPrice({
    newConfig: config,
    region,
    sharedNetwork,
    deployedVersion: deployedVersion ?? undefined,
    readDeployedConfig: async (version) =>
      (await awsSdkManager.s3.getObjectIfExists({ bucketName, s3Key: getStpTemplateS3Key(version) }))?.body
  });

export const printStackPrice = (tui: { info: (message: string) => void }, price: DeployPriceV1) => {
  tui.info(formatDeployPrice(price).join('\n'));
};
