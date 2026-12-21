import { isIntrinsic, sub, type CloudFormationValue, type Intrinsic } from '@stacktape/cloudformation/intrinsics';
import type { StackResourceSummary } from '@aws-sdk/client-cloudformation';
import { serialize } from '@utils/misc';
import type { ResolvedEnvironmentVar } from '@domain-services/config-manager/resolved-types/shared';

const ALLOWED_LOG_RETENTION_DAYS = [
  1, 3, 5, 7, 14, 30, 60, 90, 120, 150, 180, 365, 400, 545, 731, 1096, 1827, 2192, 2557, 2922, 3288, 3653
] as const;

export const getCloudFormationLogRetentionDays = (retentionDays: number) => {
  if (!(ALLOWED_LOG_RETENTION_DAYS as readonly number[]).includes(retentionDays)) {
    throw new Error(
      `Invalid CloudWatch Logs retention period ${retentionDays}. Allowed values: ${ALLOWED_LOG_RETENTION_DAYS.join(', ')}`
    );
  }
  return retentionDays as (typeof ALLOWED_LOG_RETENTION_DAYS)[number];
};

/**
 * A value as the deploy writes it into the template, for a reader that gets it after CloudFormation resolved it: an
 * intrinsic may stand in place of any string, and the reader (a custom resource, an event rule's target) sees `T`.
 */
export type InTemplate<T> = T extends string
  ? CloudFormationValue<T>
  : T extends readonly (infer Item)[]
    ? InTemplate<Item>[]
    : T extends object
      ? { [Key in keyof T]: InTemplate<T[Key]> }
      : T;

export const getCfEnvironment = (
  envVars: ResolvedEnvironmentVar[] | undefined
): { Name: string; Value: CloudFormationValue<string> }[] => {
  return (envVars || []).map(({ name: envName, value: envValue }) => {
    // validateEnvVariableValue(envName, envValue);
    return {
      Name: envName,
      Value: (isIntrinsic(envValue) ? envValue : `${envValue}`) as CloudFormationValue<string>
    };
  });
};

/**
 * Maps each property of an object and leaves out a property whose value cannot be mapped, for example a `null` value
 * or an array or object that contains one.
 *
 * These traversals used to map each property in an `async` callback, so such a failure only rejected in the background
 * and the property was missing from the result. Generated templates depend on that: keeping the property, or failing,
 * would change a template customers already deploy. The property is still left out; only the stray rejection is gone.
 */
const mapPropertiesLeavingOutFailures = (node: object, mapValue: (value: unknown) => unknown) => {
  const res = {};
  Object.entries(node).forEach(([prop, nodeValue]) => {
    try {
      res[prop] = mapValue(nodeValue);
    } catch {
      // Left out, as before.
    }
  });
  return res;
};

/**
 * A `null` value cannot be mapped: the traversals throw on it, so the property that holds it is left out, as
 * `mapPropertiesLeavingOutFailures` describes.
 */
const refuseNull = (node: object | null): object => {
  if (node === null) throw new TypeError('Cannot convert null to object');
  return node;
};

export const transformIntoCloudformationSubstitutedString = (value: unknown): Intrinsic => {
  let subNum = 0;
  const subs = {};
  const detectAndSubstituteCloudformationFunctions = (node: unknown): unknown => {
    if (Array.isArray(node)) {
      return node.map((nodeValue) => detectAndSubstituteCloudformationFunctions(nodeValue));
    }
    if (typeof node === 'object') {
      if (isIntrinsic(node)) {
        const currSubNum = subNum++;
        subs[`sub${currSubNum}`] = node;
        return `\${sub${currSubNum}}`;
      }
      return mapPropertiesLeavingOutFailures(refuseNull(node), detectAndSubstituteCloudformationFunctions);
    }
    return node;
  };
  const substitutedStringifiedValue = JSON.stringify(detectAndSubstituteCloudformationFunctions(serialize(value))); // .replaceAll('"', '\\"');
  return Object.keys(subs).length ? sub(substitutedStringifiedValue, subs) : sub(substitutedStringifiedValue);
};

export const replaceCloudformationRefFunctionsWithCfPhysicalIds = (
  node: any,
  availableStackResources: StackResourceSummary[]
) => {
  if (Array.isArray(node)) {
    return node.map((nodeValue) =>
      replaceCloudformationRefFunctionsWithCfPhysicalIds(nodeValue, availableStackResources)
    );
  }
  if (typeof node === 'object') {
    if (isIntrinsic(node) && 'Ref' in node) {
      const resource = availableStackResources.find(({ LogicalResourceId }) => LogicalResourceId === node.Ref);
      if (!resource) throw new Error(`The stack has no resource \`${node.Ref}\` for a Ref to point to.`);
      return resource.PhysicalResourceId;
    }
    return mapPropertiesLeavingOutFailures(node, (nodeValue) =>
      replaceCloudformationRefFunctionsWithCfPhysicalIds(nodeValue, availableStackResources)
    );
  }
  return node;
};
