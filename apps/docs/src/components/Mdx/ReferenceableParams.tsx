// Canonical resource metadata, alongside the MDX corpus. See AGENTS.md.
import resources from '../../../.resources.json';
import { REFERENCEABLE_PARAMS } from '@stacktape/config-authoring/resource-metadata';
import { camelCase } from 'change-case';
import { renderDocsMarkdown } from '@/utils/docs-markdown';

const normalizeLegacyDocLinks = (description: string) =>
  description
    .replaceAll('(#custom-domain-names)', '(/resources/networking/custom-domains/)')
    .replaceAll('(#cdn)', '(/resources/networking/cdn/)')
    .replaceAll('/compute-resources/web-services/', '/resources/compute/web-service/')
    .replaceAll('/compute-resources/multi-container-workloads/', '/resources/compute/multi-container-workload/')
    .replaceAll('/resources/dynamo-db-tables/#item-change-streaming', '/resources/databases/dynamodb/#streams');

/** The parameters the resource's class has, with the longer description of the metadata where there is one. */
const paramsOf = (resourceType: string): [name: string, description: string][] => {
  const registry: Partial<Record<string, readonly { name: string; description: string }[]>> = REFERENCEABLE_PARAMS;
  const described: Record<string, string | undefined> =
    resources.find((resource) => resource.resourceType === resourceType)?.referenceableParams ?? {};
  const names = new Map((registry[resourceType] ?? []).map(({ name, description }) => [name, description]));
  for (const [name, description] of Object.entries(described)) if (description) names.set(name, description);
  return [...names];
};

/** A variable a config would hold the resource in. `function` is a reserved word. */
const variableFor = (resourceType: string) => (resourceType === 'function' ? 'api' : camelCase(resourceType));

export function ReferenceableParams({ resource }: { resource: string }) {
  const params = paramsOf(resource);
  if (!params.length) return <p>This resource has no values to reference.</p>;

  const variable = variableFor(resource);
  const [[firstName]] = params;
  return (
    <>
      <p>
        Use these values in other parts of your config. In TypeScript, read them from the resource, such as{' '}
        <code>{`${variable}.${firstName}`}</code>. In YAML, use{' '}
        <a href="/configuration/referenceable-parameters/">
          <code>{`$ResourceParam('${variable}', '${firstName}')`}</code>
        </a>
        .
      </p>
      <ul className="docs-terms">
        {params.map(([name, description]) => (
          <li key={name}>
            <p className="docs-terms__name">
              <code>{name}</code>
            </p>
            <div
              className="docs-terms__body"
              dangerouslySetInnerHTML={{ __html: renderDocsMarkdown(normalizeLegacyDocLinks(description)) }}
            />
          </li>
        ))}
      </ul>
    </>
  );
}
