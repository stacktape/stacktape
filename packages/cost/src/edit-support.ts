import type { ConfigValue } from './findings';
import type { ConfigEditProbe } from './rules/rule';

type Path = Array<PropertyKey>;
type Issue = { code: string; path: Path; keys?: string[]; errors?: Issue[][] };
/** A zod schema of the Stacktape config, or anything that validates like one. */
export type ConfigSchema = { safeParse: (value: unknown) => { error?: { issues: unknown[] } } };

/** A union branch that rejects the probe's `type` is the wrong branch, not a verdict on the edit. */
const rejectsType = (issues: Issue[]): boolean =>
  issues.some(
    (issue) =>
      (issue.path.at(-1) === 'type' && ['invalid_value', 'invalid_literal', 'invalid_type'].includes(issue.code)) ||
      (issue.errors !== undefined && issue.errors.every((branch) => rejectsType(branch)))
  );

const startsWith = (path: Path, prefix: Path) =>
  prefix.length <= path.length && prefix.every((part, index) => path[index] === part);

/**
 * Whether the issues reject the value at `edit`. Union branch issues are relative to the union, so `base` carries the
 * union's own path. A missing required option elsewhere in the probe is not about the edit and does not count.
 */
const rejectsEdit = (issues: Issue[], base: Path, edit: Path): boolean =>
  issues.some((issue) => {
    const at = [...base, ...issue.path];
    if (issue.code === 'unrecognized_keys') return (issue.keys ?? []).some((key) => startsWith(edit, [...at, key]));
    if (issue.code === 'invalid_union' && issue.errors && at.length < edit.length && startsWith(edit, at)) {
      // Every branch that takes the `type` rejects the edit. With none left, the type itself is unknown: rejected too.
      return issue.errors.filter((branch) => !rejectsType(branch)).every((branch) => rejectsEdit(branch, at, edit));
    }
    return startsWith(at, edit) || startsWith(edit, at);
  });

const setAt = (target: Record<string | number, unknown>, path: Array<string | number>, value: ConfigValue) => {
  let node = target;
  path.forEach((part, index) => {
    if (index === path.length - 1) {
      node[part] = value;
      return;
    }
    if (typeof node[part] !== 'object' || node[part] === null)
      node[part] = typeof path[index + 1] === 'number' ? [] : {};
    node = node[part] as Record<string | number, unknown>;
  });
};

/** The smallest config that holds the edit: the resource's type, the values the schema needs to pick a branch, the edit. */
const probeConfig = ({ resourceType, path, value, alongside = [] }: ConfigEditProbe) => {
  const config: Record<string, unknown> = { resources: {} };
  if (path[0] === 'resources' && typeof path[1] === 'string' && resourceType) {
    setAt(config, ['resources', path[1], 'type'], resourceType);
    setAt(config, ['resources', path[1], 'properties'], {});
  }
  for (const context of alongside) setAt(config, context.path, context.value);
  setAt(config, path, value);
  return config;
};

/**
 * Whether a config schema accepts an edit, with its value: the CLI passes the generated schema it ships with, the
 * Console the schema of the config package it is built with. The edited config is validated as a whole; only issues on the edited path, inside its value or above it count.
 * A finding with an edit the schema rejects (an option or a value not released in this version) offers no edit and no
 * figure; once a release accepts it, the same finding switches on by itself.
 */
export const createConfigEditSupport = (schema: ConfigSchema) => {
  const answers = new Map<string, boolean>();
  return (probe: ConfigEditProbe): boolean => {
    const config = probeConfig(probe);
    const key = JSON.stringify([config, probe.path]);
    let answer = answers.get(key);
    if (answer === undefined) {
      const issues = (schema.safeParse(config).error?.issues ?? []) as Issue[];
      answer = !rejectsEdit(issues, [], probe.path);
      answers.set(key, answer);
    }
    return answer;
  };
};
