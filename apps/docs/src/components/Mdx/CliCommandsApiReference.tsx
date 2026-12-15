import type { ApiProperty, ApiTypeInfo } from '@/utils/api-reference-dto';
import { cliCommandReference } from 'virtual:stacktape/cli-command-reference';
import { renderDocsMarkdown } from '@/utils/docs-markdown';
import { counted, PropertyEntry, ReferencePanel } from './api-reference/shared';

export type CliCommandArg = {
  name: string;
  flag: string;
  positional?: number;
  required: boolean;
  conditionallyRequired?: true;
  description?: string;
  alias?: string;
  allowedValues?: string[];
  allowedTypes: string[];
};

// An option in the shape of a config property, so both references draw it the same way.
const buildTypeInfo = (allowedTypes?: string[], allowedValues?: string[]): ApiTypeInfo => {
  const types = Array.isArray(allowedTypes) && allowedTypes.length > 0 ? allowedTypes : ['string'];
  return {
    kind: 'primitive',
    types: types.map((type) => (type === 'integer' ? 'number' : type)),
    enumValues: Array.isArray(allowedValues) && allowedValues.length > 0 ? allowedValues : undefined
  };
};

const toProperty = (arg: CliCommandArg): ApiProperty => {
  const [short = '', ...long] = (arg.description || '').split('---');
  return {
    name: `${arg.alias ? `-${arg.alias}, ` : ''}--${arg.flag}${arg.positional !== undefined ? ` (positional ${arg.positional + 1})` : ''}`,
    required: arg.required,
    shortDescription: renderDocsMarkdown(short.trim().replace(/^#{1,6}\s+/, '')),
    longDescription: renderDocsMarkdown(long.join('---').trim()),
    typeInfo: buildTypeInfo(arg.allowedTypes, arg.allowedValues)
  };
};

export function CliCommandsApiReference({ command }: { command: string }) {
  const reference = cliCommandReference[command];
  if (!reference) throw new Error(`CLI reference command "${command}" was not found. Regenerate CLI artifacts.`);

  const { args, publicName, positionals } = reference;
  const usage = positionals.map((arg) => ` <${args.find((item) => item.name === arg)?.flag ?? arg}>`).join('');
  return (
    <ReferencePanel
      id={`api-ref-${command}`}
      name={`stacktape ${publicName}${usage}`}
      count={args.length > 0 ? counted(args.length, 'option') : undefined}
    >
      <div className="api-ref__list">
        {args.map((arg) => (
          <PropertyEntry
            key={arg.name}
            property={toProperty(arg)}
            requiredLabel={arg.conditionallyRequired ? 'conditionally required' : undefined}
          />
        ))}
        {args.length === 0 && <p className="api-ref__none">No options.</p>}
      </div>
    </ReferencePanel>
  );
}
