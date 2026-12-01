import type { ConfigOption } from '@stacktape/cost/rules';
import { stacktapeConfigSchema } from '../../../@generated/schemas/validate-config-zod';

type Issue = { code: string; path: PropertyKey[]; keys?: string[]; errors?: Issue[][] };
type Schema = { safeParse: (value: unknown) => { error?: { issues: unknown[] } } };

/** A union branch that rejects the example's `type` is the wrong branch, not a verdict on the option. */
const rejectsType = (issues: Issue[]): boolean =>
  issues.some(
    (issue) =>
      (issue.path.at(-1) === 'type' && ['invalid_value', 'invalid_literal', 'invalid_type'].includes(issue.code)) ||
      (issue.errors !== undefined && issue.errors.every((branch) => rejectsType(branch)))
  );

/** Keys the schema does not know, following only the union branches whose `type` matches the example. */
const unknownKeys = (issues: Issue[]): string[] =>
  issues.flatMap((issue) => {
    if (issue.code === 'unrecognized_keys') return issue.keys ?? [];
    return (issue.errors ?? []).filter((branch) => !rejectsType(branch)).flatMap((branch) => unknownKeys(branch));
  });

/**
 * Whether the config this CLI validates accepts an option, decided by the generated schema it ships with. A finding
 * whose option is not in it (a feature not released in this version) offers no edit and no figure; once a release
 * adds the option, the same finding switches on by itself.
 */
export const createConfigOptionSupport = (schema: Schema = stacktapeConfigSchema) => {
  const answers = new Map<string, boolean>();
  return (option: ConfigOption): boolean => {
    const probe = option.resourceType
      ? { resources: { probe: { type: option.resourceType, properties: option.example } } }
      : { resources: {}, ...option.example };
    const key = JSON.stringify(probe);
    let answer = answers.get(key);
    if (answer === undefined) {
      const issues = (schema.safeParse(probe).error?.issues ?? []) as Issue[];
      answer = unknownKeys(issues).length === 0;
      answers.set(key, answer);
    }
    return answer;
  };
};
