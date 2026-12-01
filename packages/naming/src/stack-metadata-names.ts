export const stackMetadataNames = {
  imageCount() {
    return 'imageCount';
  },
  functionCount() {
    return 'functionCount';
  },
  isDevStack() {
    return 'isDevStack';
  },
  devStackConfigFingerprint() {
    return 'devStackConfigFingerprint';
  },
  deploymentBucket() {
    return 'deploymentBucket';
  },
  // this key (metadata name) should not be changed. It could in some cases cause breaking change for existing deployments
  atlasMongoPrivateTypesMajorVersionUsed() {
    return 'mongoDbModuleMajorVersion';
  },
  // this key (metadata name) should not be changed. It could in some cases cause breaking change for existing deployments
  upstashRedisPrivateTypesMajorVersionUsed() {
    return 'upstashRedisModuleMajorVersion';
  },
  budgetName() {
    return 'budgetName';
  },
  cloudformationRoleArn() {
    return 'cloudformationRoleArn';
  },
  stackConsole() {
    return 'stackConsole';
  },
  name() {
    return 'name';
  },
  createdTime() {
    return 'createdTime';
  },
  lastUpdatedTime() {
    return 'lastUpdatedTime';
  },
  monthToDateSpend() {
    return 'monthToDateSpend';
  },
  monthForecastedSpend() {
    return 'monthForecastedSpend';
  },
  natPublicIps() {
    return 'natPublicIps';
  },
  /** `shared:<network stack>` for a stage in the shared non-production network; absent otherwise. */
  networkPlacement() {
    return 'networkPlacement';
  },
  devAgentRoleExternalId() {
    return 'devAgentRoleExternalId';
  },
  debugAgentRoleExternalId() {
    return 'debugAgentRoleExternalId';
  },
  rollbackSafety() {
    return 'rollbackSafety';
  },
  retainedSharedResources() {
    return 'retainedSharedResources';
  },
  emailSenderBindingsFingerprint() {
    return 'emailSenderBindingsFingerprint';
  },
  /**
   * The revision of the stage settings record the deployed template uses. Present only on a stack with a feature that
   * acts inside it (sleep, database auto-resize, spend protection).
   */
  stageSettingsRevision() {
    return 'stageSettingsRevision';
  }
};
