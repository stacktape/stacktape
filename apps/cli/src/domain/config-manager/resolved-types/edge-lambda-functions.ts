import type { HelperLambdaPackaging } from '@domain-services/packaging-manager/types';
import type { EdgeLambdaFunction, EdgeLambdaFunctionProps } from '@stacktape/config/edge-lambda-functions';
import type { NextjsWeb } from '@stacktape/config/nextjs-web';
import type { ResolvedIamRoleStatement } from './shared';

export type StpEdgeLambdaFunction = Omit<EdgeLambdaFunctionProps, 'iamRoleStatements'> & {
  iamRoleStatements?: ResolvedIamRoleStatement[];
  name: string;
  type: EdgeLambdaFunction['type'];
  configParentResourceType: EdgeLambdaFunction['type'] | NextjsWeb['type'];
  nameChain: string[];
  handler: string;
  artifactName: string;
  resourceName: string;
  architecture?: 'x86_64';
};
export type StpHelperEdgeLambdaFunction = Omit<StpEdgeLambdaFunction, 'packaging'> & {
  packaging: HelperLambdaPackaging;
  artifactPath: string;
  runtime:
    | 'nodejs22.x'
    | 'nodejs20.x'
    | 'nodejs18.x'
    | 'python3.13'
    | 'python3.12'
    | 'python3.11'
    | 'python3.10'
    | 'python3.9'
    | 'python3.8';
};
