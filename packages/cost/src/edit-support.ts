import type { ConfigValue } from './findings';
import type { ConfigEditProbe } from './rules-contract';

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

type ProbeNode = Record<string | number, unknown>;

/** Defines an own property, so a key such as `__proto__` or `constructor` is a plain key and never a prototype. */
const defineOwn = (node: ProbeNode, key: string | number, value: unknown) =>
  Object.defineProperty(node, key, { value, enumerable: true, writable: true, configurable: true });

/**
 * A deep copy built from null-prototype objects and own properties only. Resource names in a probe come from a stack
 * the scan read, so they may be any string; nothing about them may reach a shared prototype.
 */
const ownCopy = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(ownCopy);
  if (typeof value !== 'object' || value === null) return value;
  const copy: ProbeNode = Object.create(null);
  for (const key of Object.keys(value)) defineOwn(copy, key, ownCopy((value as ProbeNode)[key]));
  return copy;
};

const setAt = (target: ProbeNode, path: Array<string | number>, value: ConfigValue) => {
  let node = target;
  path.forEach((part, index) => {
    if (index === path.length - 1) {
      defineOwn(node, part, ownCopy(value));
      return;
    }
    const child = Object.hasOwn(node, part) ? node[part] : undefined;
    if (typeof child === 'object' && child !== null) {
      node = child as ProbeNode;
      return;
    }
    const created: ProbeNode = typeof path[index + 1] === 'number' ? [] : Object.create(null);
    defineOwn(node, part, created);
    node = created;
  });
};

/**
 * The smallest config that holds the edit: the resource's type, the values the schema needs to pick a branch, the
 * edit. Built fresh for every probe, so one probe never sees another's values.
 */
const probeConfig = ({ resourceType, path, value, alongside = [] }: ConfigEditProbe) => {
  const config: ProbeNode = Object.create(null);
  defineOwn(config, 'resources', Object.create(null));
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
