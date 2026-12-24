/**
 * The library that compares CloudFormation templates, loaded on first use: it reads AWS's whole resource specification,
 * and only a command that updates a stack compares templates.
 */
export const cloudformationDiff = (): typeof import('@aws-cdk/cloudformation-diff') =>
  require('@aws-cdk/cloudformation-diff');
