import { Alarm, defineConfig } from './config.js';
import type {
  CloudFormationTemplate,
  CompiledStacktapeConfig,
  ConfigSettings,
  DefinedStacktapeConfig,
  FinalTransform,
  GetConfigParams,
  ResourceTransform
} from './config.js';
import type { StacktapeConfig } from '@stacktape/config';
import {
  and,
  base64,
  condition,
  equals,
  findInMap,
  getAtt,
  getAzs,
  ifCondition,
  importValue,
  isIntrinsic,
  join,
  not,
  or,
  ref,
  select,
  split,
  sub
} from '@stacktape/cloudformation/intrinsics';
import type {
  CloudFormationJson,
  CloudFormationList,
  CloudFormationTag,
  CloudFormationValue,
  ConditionExpression,
  Intrinsic
} from '@stacktape/cloudformation/intrinsics';
import { cfnResource, cfnResourceUnchecked } from '@stacktape/cloudformation/resource';
import type {
  AnyCloudFormationResource,
  CloudFormationCreationPolicy,
  CloudFormationDeletionPolicy,
  CloudFormationOutput,
  CloudFormationParameter,
  CloudFormationResource,
  CloudFormationResourceAttributes,
  CloudFormationUpdatePolicy,
  CloudFormationUpdateReplacePolicy,
  KnownCloudFormationResource,
  KnownCloudFormationResourceType,
  PropertylessCloudFormationResource
} from '@stacktape/cloudformation/resource';
import {
  $CfFormat,
  $CfResourceParam,
  $CfStackOutput,
  $GitInfo,
  $Region,
  $ResourceParam,
  $Secret,
  $SsmParam,
  $Stage
} from './directives.js';

// Every class of these two modules is public. Exporting them by name would be a second list to keep, and a class missing
// from it would be missing from the npm package.
// ast-grep-ignore: no-reexport-statements
export * from './resources.js';
// ast-grep-ignore: no-reexport-statements
export * from './type-properties.js';

export {
  $CfFormat,
  $CfResourceParam,
  $CfStackOutput,
  $GitInfo,
  $Region,
  $ResourceParam,
  $Secret,
  $SsmParam,
  $Stage,
  Alarm,
  defineConfig
};

export type {
  CloudFormationTemplate,
  CompiledStacktapeConfig,
  ConfigSettings,
  DefinedStacktapeConfig,
  FinalTransform,
  GetConfigParams,
  ResourceTransform,
  StacktapeConfig
};

export {
  and,
  base64,
  condition,
  equals,
  findInMap,
  getAtt,
  getAzs,
  ifCondition,
  importValue,
  isIntrinsic,
  join,
  not,
  or,
  ref,
  select,
  split,
  sub,
  cfnResource,
  cfnResourceUnchecked
};

export type {
  CloudFormationJson,
  CloudFormationList,
  CloudFormationTag,
  CloudFormationValue,
  ConditionExpression,
  Intrinsic
};
export type {
  AnyCloudFormationResource,
  CloudFormationCreationPolicy,
  CloudFormationDeletionPolicy,
  CloudFormationOutput,
  CloudFormationParameter,
  CloudFormationResource,
  CloudFormationResourceAttributes,
  CloudFormationUpdatePolicy,
  CloudFormationUpdateReplacePolicy,
  KnownCloudFormationResource,
  KnownCloudFormationResourceType,
  PropertylessCloudFormationResource
};
