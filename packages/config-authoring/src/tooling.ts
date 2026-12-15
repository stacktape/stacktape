import { RESOURCE_TYPE_TO_CLASS } from './class-config.js';
import {
  compileAuthoringConfig,
  defineConfig,
  getConfigSettings,
  isCompiledStacktapeConfig,
  transformConfigWithResources
} from './config.js';
import type {
  AuthoringStacktapeConfig,
  CloudFormationTemplate,
  CompiledStacktapeConfig,
  ConfigRunParams,
  ConfigSettings,
  DefinedStacktapeConfig,
  FinalTransform,
  ResourceTransform
} from './config.js';
import {
  $CfFormat,
  $CfResourceParam,
  $CfStackOutput,
  $GitInfo,
  $ResourceParam,
  $Secret,
  $SsmParam
} from './directives.js';
import * as resourceClasses from './resources.js';
import * as typePropertyClasses from './type-properties.js';

export type {
  AuthoringStacktapeConfig,
  CloudFormationTemplate,
  CompiledStacktapeConfig,
  ConfigRunParams,
  ConfigSettings,
  DefinedStacktapeConfig,
  FinalTransform,
  ResourceTransform
};
export {
  $CfFormat,
  $CfResourceParam,
  $CfStackOutput,
  $GitInfo,
  $ResourceParam,
  $Secret,
  $SsmParam,
  compileAuthoringConfig,
  defineConfig,
  getConfigSettings,
  RESOURCE_TYPE_TO_CLASS,
  resourceClasses,
  isCompiledStacktapeConfig,
  transformConfigWithResources,
  typePropertyClasses
};
