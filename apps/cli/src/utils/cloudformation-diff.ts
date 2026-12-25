import type { TemplateDiff } from '@aws-cdk/cloudformation-diff';
import get from 'lodash/get';
import isObject from 'lodash/isObject';
import union from 'lodash/union';

/**
 * The library that compares CloudFormation templates, loaded on first use: it reads AWS's whole resource specification,
 * and only a command that updates a stack compares templates.
 */
export const cloudformationDiff = (): typeof import('@aws-cdk/cloudformation-diff') =>
  require('@aws-cdk/cloudformation-diff');

type Template = Record<string, unknown>;
type Resource = { Type: string; Properties?: Record<string, unknown> };

/** Whether two values hold different text. CloudFormation stores 10 and true as text, so they equal "10" and "true". */
const differsAsText = (before: unknown, after: unknown): boolean =>
  isObject(before) && isObject(after)
    ? union(Object.keys(before), Object.keys(after)).some((key) => differsAsText(get(before, [key]), get(after, [key])))
    : String(before) !== String(after);

const entriesOf = <T>(template: Template, section: string): Record<string, T> => {
  const entries = template[section];
  return isObject(entries) ? { ...entries } : {};
};

const markDifferent = <T extends object>(difference: T): T => Object.assign(difference, { isDifferent: true });

/** What a change of this property does to its resource, which the library says for a change it recognizes. */
const changeImpactOf = (logicalId: string, Type: string, property: string) => {
  const withValue = (value: string) => ({ Resources: { [logicalId]: { Type, Properties: { [property]: value } } } });
  const change = cloudformationDiff().diffTemplate(withValue('before'), withValue('after')).resources.get(logicalId);
  return change.propertyUpdates[property]?.changeImpact;
};

/** The changes of a resource's properties, with the ones the library does not see. */
const addTextChanges = (diff: TemplateDiff, logicalId: string, deployed: Resource, resource: Resource) => {
  const { PropertyDifference, ResourceDifference } = cloudformationDiff();
  const known = diff.resources.has(logicalId) ? diff.resources.get(logicalId) : undefined;
  const hidden = Object.entries(resource.Properties ?? {}).filter(([name, value]) => {
    const before = deployed.Properties?.[name];
    return before !== undefined && !known?.propertyUpdates[name] && differsAsText(before, value);
  });
  if (!hidden.length) return;
  const { Type } = resource;
  const types = { resourceType: { oldType: Type, newType: Type }, propertyDiffs: {}, otherDiffs: {} };
  const difference = known ?? new ResourceDifference(deployed, resource, types);
  for (const [name, value] of hidden) {
    const changeImpact = changeImpactOf(logicalId, Type, name);
    difference.setPropertyChange(
      name,
      markDifferent(new PropertyDifference(deployed.Properties?.[name], value, { changeImpact }))
    );
  }
  diff.resources.set(logicalId, difference);
};

/**
 * Compares two templates. The library takes strings with the same numeric value for equal, such as "1" and "001", or ""
 * and "0". For an environment variable they are not, so these changes are added to its result.
 */
export const diffTemplates = (before: Template, after: Template): TemplateDiff => {
  const { diffTemplate, Difference } = cloudformationDiff();
  const diff = diffTemplate(before, after);
  for (const [section, differences] of Object.entries({
    Conditions: diff.conditions,
    Mappings: diff.mappings,
    Metadata: diff.metadata,
    Outputs: diff.outputs,
    Parameters: diff.parameters
  })) {
    const deployed = entriesOf(before, section);
    for (const [name, value] of Object.entries(entriesOf(after, section))) {
      if (deployed[name] === undefined || differences.changes[name] || !differsAsText(deployed[name], value)) continue;
      differences.set(name, markDifferent(new Difference(deployed[name], value)));
    }
  }
  const deployed = entriesOf<Resource>(before, 'Resources');
  for (const [logicalId, resource] of Object.entries(entriesOf<Resource>(after, 'Resources'))) {
    const existing = deployed[logicalId];
    if (existing && existing.Type === resource.Type) addTextChanges(diff, logicalId, existing, resource);
  }
  return diff;
};
