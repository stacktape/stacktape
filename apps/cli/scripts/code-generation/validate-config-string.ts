/**
 * Core validation of a single Stacktape config (as a YAML string or parsed object) against the REAL
 * generated Zod schema (`stacktapeConfigSchema`, produced by the CLI `generate` task from the authored and resolved
 * config models).
 *
 * Pure + offline: no AWS, no CLI init, no global state. Shared by the docs-example tooling:
 *   - scripts/validate-example-config.ts        (validate standalone .yml files)
 *   - scripts/validate-examples-in-types.ts     (extract + validate every ```yaml example in *.d.ts)
 *
 * VERDICT is authoritative: `safeParse` minus issues on directive values, exactly like real-flow
 * validation in src/domain/config-manager/utils/zod-validator.ts.
 * MESSAGES are leaf-precise: `resources` (and engines, lifecycle rules, events, ...) are plain
 * `z.union`s, so we walk the schema recursively, discriminating typed unions on `type`.
 */
import { getIsDirective } from '@utils/directives';
import { parseYaml } from '@utils/yaml';
import { get } from 'lodash';
import { stacktapeConfigSchema } from '@generated/schemas/validate-config-zod';
import { z } from 'zod';
import { isRecord } from '../support/json-path';

export type ConfigIssue = { path: string; message: string };
export type ConfigValidation = { valid: boolean; errors: ConfigIssue[] };

/**
 * What this walker reads of a Zod schema's definition. Zod keeps it in `_def`, with a different shape for each kind of
 * schema and no type for the fields of all of them; each field is checked before the walker uses it.
 */
type SchemaDefinition = {
  type?: string;
  innerType?: unknown;
  value?: unknown;
  values?: unknown;
  entries?: unknown;
  shape?: Record<string, unknown>;
  options?: unknown[];
  element?: unknown;
  valueType?: unknown;
};

const def = (s: unknown): SchemaDefinition => {
  const definition = isRecord(s) && isRecord(s._def) ? s._def : {};
  return {
    type: typeof definition.type === 'string' ? definition.type : undefined,
    innerType: definition.innerType,
    value: definition.value,
    values: definition.values,
    entries: definition.entries,
    shape: isRecord(definition.shape) ? definition.shape : undefined,
    options: Array.isArray(definition.options) ? definition.options : undefined,
    element: definition.element,
    valueType: definition.valueType
  };
};
const isOneOf = (type: string | undefined, types: string[]) => type !== undefined && types.includes(type);
const unwrap = (s: unknown): unknown => {
  let cur = s;
  while (cur && isOneOf(def(cur).type, ['optional', 'default', 'nullable', 'readonly', 'catch']))
    cur = def(cur).innerType;
  return cur;
};
const isOptional = (s: unknown) => isOneOf(def(s).type, ['optional', 'default']);
const literalsOf = (s: unknown): unknown[] => {
  const d = def(unwrap(s));
  if (d.type === 'literal') return Array.isArray(d.values) ? d.values : d.value !== undefined ? [d.value] : [];
  if (d.type === 'enum') {
    const options = d.entries ?? d.values ?? {};
    return typeof options === 'object' && options !== null ? Object.values(options) : [];
  }
  return [];
};
const objectShape = (core: unknown): Record<string, unknown> | undefined =>
  def(core).type === 'object'
    ? ((isRecord(core) && isRecord(core.shape) ? core.shape : undefined) ?? def(core).shape)
    : undefined;
/** The values a typed union's option allows for its `type` field. */
const typeLiteralsOf = (option: unknown) => {
  const shape = objectShape(unwrap(option));
  return shape?.type ? literalsOf(shape.type) : [];
};

/** A config value in a message: a string as it is, any other value as JSON. */
const describeValue = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));

const leafIssues = (value: unknown, schema: unknown, path: string): ConfigIssue[] => {
  if (!(schema instanceof z.ZodType)) throw new Error(`Expected a Zod schema at ${path || '<root>'}.`);
  const r = schema.safeParse(value);
  if (r.success) return [];
  return r.error.issues.map((i) => ({
    path: [path, ...i.path].filter(Boolean).join('.') || '<root>',
    message: i.message
  }));
};

const pinpoint = (value: unknown, schema: unknown, path: string): ConfigIssue[] => {
  if (getIsDirective(value)) return [];
  const core = unwrap(schema);
  const t = def(core).type;

  if (t === 'union') {
    const options = def(core).options ?? [];
    const typed = options.filter((o) => typeLiteralsOf(o).length);
    if (isRecord(value) && 'type' in value && typed.length) {
      const match = typed.find((o) => typeLiteralsOf(o).includes(value.type));
      if (match) return pinpoint(value, match, path);
      const allowed = typed.flatMap((o) => typeLiteralsOf(o));
      return [
        {
          path: `${path}.type`,
          message: `Invalid type "${describeValue(value.type)}". Expected one of: ${allowed.join(', ')}`
        }
      ];
    }
    let best: ConfigIssue[] | null = null;
    for (const o of options) {
      const errs = pinpoint(value, o, path);
      if (errs.length === 0) return [];
      if (!best || errs.length < best.length) best = errs;
    }
    return best ?? leafIssues(value, schema, path);
  }

  if (t === 'object') {
    const shape = objectShape(core);
    if (!isRecord(value) || !shape) return leafIssues(value, schema, path);
    const issues: ConfigIssue[] = [];
    for (const key of Object.keys(value)) {
      if (!(key in shape)) issues.push({ path: `${path}.${key}`, message: `Unrecognized key "${key}"` });
    }
    for (const [key, fieldSchema] of Object.entries(shape)) {
      if (key in value) issues.push(...pinpoint(value[key], fieldSchema, path ? `${path}.${key}` : key));
      else if (!isOptional(fieldSchema)) issues.push({ path: path ? `${path}.${key}` : key, message: 'Required' });
    }
    return issues;
  }

  if (t === 'array') {
    const element = def(core).element ?? def(core).type;
    if (!Array.isArray(value) || !element || typeof element === 'string') return leafIssues(value, schema, path);
    return value.flatMap((item, i) => pinpoint(item, element, `${path}.${i}`));
  }

  if (t === 'record') {
    const valueType = def(core).valueType;
    if (value === null || typeof value !== 'object' || !valueType) return leafIssues(value, schema, path);
    return Object.entries(value).flatMap(([k, v]) => pinpoint(v, valueType, path ? `${path}.${k}` : k));
  }

  return leafIssues(value, schema, path);
};

/** `schema` is the generated schema by default; the validator differential passes another generation of it. */
export const validateConfigObject = (
  config: unknown,
  schema: typeof stacktapeConfigSchema = stacktapeConfigSchema
): ConfigValidation => {
  const result = schema.safeParse(config);
  const filtered = result.success
    ? []
    : result.error.issues.filter((i) => !getIsDirective(get(config, i.path.join('.'))));
  if (filtered.length === 0) return { valid: true, errors: [] };
  const precise = pinpoint(config, schema, '');
  const errors = precise.length
    ? precise
    : filtered.map((i) => ({ path: i.path.join('.') || '<root>', message: i.message }));
  return { valid: false, errors };
};

export const validateConfigYaml = (yamlString: string): ConfigValidation => {
  let config: unknown;
  try {
    config = parseYaml(yamlString);
  } catch (err) {
    return { valid: false, errors: [{ path: '<parse>', message: (err as Error).message }] };
  }
  return validateConfigObject(config);
};
