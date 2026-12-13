import { parse } from 'yaml';
import type { WizardState } from './session';

export type ConfigResources = Record<string, { type: string; properties: Record<string, unknown> }>;

/**
 * The resources a configuration declares, or undefined when it does not parse. A resource someone wrote may have no
 * `properties`, which every screen reads; one that is not a resource at all yet (a name, a type being typed) is left
 * out.
 */
export const resourcesIn = (yaml: string): ConfigResources | undefined => {
  let resources: unknown;
  try {
    resources = (parse(yaml) as { resources?: unknown } | null)?.resources;
  } catch {
    return undefined;
  }
  if (typeof resources !== 'object' || resources === null || Array.isArray(resources)) return undefined;
  return Object.fromEntries(
    Object.entries(resources as Record<string, Partial<ConfigResources[string]> | null>).flatMap(([name, resource]) =>
      typeof resource?.type === 'string'
        ? [[name, { ...resource, type: resource.type, properties: resource.properties ?? {} }]]
        : []
    )
  );
};

/**
 * The file as it works: the hand-edited one, or the last one that worked while it does not. Undefined without edits.
 */
export const workingYamlOf = (state: WizardState): string | undefined =>
  state.configEdit === undefined ? undefined : (state.configEdit.workingYaml ?? state.configEdit.yaml);

/**
 * The resources the file declares: the edited one's while there are edits, the composition's otherwise. Every screen
 * reads this, so an edit shows up in the diagram, the secrets and the deploy.
 */
export const resourcesOf = (state: WizardState): ConfigResources => {
  const yaml = workingYamlOf(state);
  return (yaml === undefined ? undefined : resourcesIn(yaml)) ?? state.composition?.resources ?? {};
};
