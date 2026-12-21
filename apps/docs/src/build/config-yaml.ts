import type { StacktapeConfig } from '@stacktape/config';
import * as authoring from '@stacktape/config-authoring';
import { isDirectiveExpression } from '@stacktape/config-authoring/directive-expressions';
import { convertAuthoringConfigToYaml } from '@stacktape/config-authoring/converter';
import { isProductionStageName } from '@stacktape/console-api/stages';
import { compileFunction } from 'node:vm';
import ts from 'typescript';

/**
 * The YAML version of a TypeScript config example.
 *
 * The example runs, and what it returns is written as YAML, so the two tabs cannot drift apart. `stage` and `region` are
 * placeholders while it runs and become `$Stage()` and `$Region()`. A value that depends on `isProd` is found by running
 * the example for a production stage and for another one, and becomes `$IsProd()` or `$IfProd(production, otherwise)`.
 */
const PLACEHOLDERS = { 'stage': '$Stage()', 'region': '$Region()' } as const;
const placeholder = /(?:stage|region)/g;
const [STAGE, REGION] = Object.keys(PLACEHOLDERS);
/** `isProd` comes from the name of the stage, and this one counts as production. */
const PRODUCTION_STAGE = '-prod-';

type Params = { stage: string; region: string };
type Config = Record<string, unknown>;

const requireStacktape = (name: string) => {
  if (name === 'stacktape') return authoring;
  throw new Error(`it imports \`${name}\``);
};

const loadExample = (code: string): unknown => {
  const { outputText } = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext }
  });
  const module = { exports: {} as Config };
  compileFunction(outputText, ['require', 'module', 'exports'])(requireStacktape, module, module.exports);
  return module.exports.default;
};

/** The command's options differ between two deploys of the same stage, so no YAML value stands for one. */
const cliArgs = new Proxy(
  {},
  {
    get: (_, option) => {
      throw new Error(`it reads the command's option \`${String(option)}\``);
    }
  }
);

/** Every text in the example. Whatever it compares the stage or the region with is one of them. */
const textsOf = (code: string): string[] => {
  const texts = new Set<string>();
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) && !ts.isImportDeclaration(node.parent)) texts.add(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('stacktape.ts', code, ts.ScriptTarget.ESNext, true));
  return [...texts].filter((text) => /^[\w-]+$/.test(text));
};

const isObject = (value: unknown): value is Config =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const quote = (value: string) => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** A string with placeholders as the directive that builds it: `$Format('db-{}', $Stage())`. */
const formatDirective = (value: string) => {
  const names = value.match(placeholder) as (keyof typeof PLACEHOLDERS)[];
  if (value === names[0]) return PLACEHOLDERS[names[0]];
  return `$Format(${quote(value.replace(placeholder, '{}'))}, ${names.map((name) => PLACEHOLDERS[name]).join(', ')})`;
};

const withDirectives = (value: string) => {
  if (!value.match(placeholder)) return value;
  // `$Secret('db-<stage>')`: the argument becomes a directive, not the whole value.
  if (isDirectiveExpression(value)) {
    return value.replace(/'([^']*)'|"([^"]*)"/g, (argument, single?: string, double?: string) => {
      const text = single ?? double ?? '';
      return text.match(placeholder) ? formatDirective(text) : argument;
    });
  }
  return formatDirective(value);
};

const directiveArgument = (value: unknown, path: string) => {
  if (typeof value !== 'string') {
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    throw new Error(`\`${path}\` is a different list or object in production`);
  }
  const text = withDirectives(value);
  return isDirectiveExpression(text) ? text : quote(text);
};

/** One config from the two the example returns, with the values that differ as `$IsProd()` and `$IfProd()`. */
const merge = (production: unknown, otherwise: unknown, path: string): unknown => {
  if (Array.isArray(production) && Array.isArray(otherwise) && production.length === otherwise.length) {
    return production.map((item, index) => merge(item, otherwise[index], `${path}[${index}]`));
  }
  if (isObject(production) && isObject(otherwise)) {
    const keys = Object.keys(production);
    const different = [...keys, ...Object.keys(otherwise)].find((key) => !(key in production) || !(key in otherwise));
    if (different) throw new Error(`\`${path}.${different}\` exists only in or only outside production`);
    return Object.fromEntries(
      keys
        // `properties` is optional on every resource and type that has no required setting.
        .filter((key) => !(key === 'properties' && isObject(production[key]) && !Object.keys(production[key]).length))
        .map((key) => [key, merge(production[key], otherwise[key], path ? `${path}.${key}` : key)])
    );
  }
  if (production === otherwise) return typeof production === 'string' ? withDirectives(production) : production;
  if (production === true && otherwise === false) return '$IsProd()';
  return `$IfProd(${directiveArgument(production, path)}, ${directiveArgument(otherwise, path)})`;
};

export const isConfigExample = (code: string) =>
  /\bexport default defineConfig\(/.test(code) && /from ['"]stacktape['"]/.test(code);

/** @throws with the reason when YAML cannot say what the example does. */
export const configExampleToYaml = (code: string): string => {
  const config = loadExample(code) as ReturnType<typeof authoring.defineConfig>;
  const run = (params: Params): StacktapeConfig => {
    const compiled = config({
      ...params,
      projectName: 'my-app',
      command: 'deploy',
      awsProfile: 'default',
      cliArgs
    });
    if (Object.keys(compiled.transforms).length || compiled.finalTransform) {
      throw new Error('it changes the generated CloudFormation with a function');
    }
    return compiled.config;
  };
  const production = JSON.parse(
    JSON.stringify(run({ stage: PRODUCTION_STAGE, region: REGION })).replaceAll(PRODUCTION_STAGE, STAGE)
  ) as StacktapeConfig;
  const otherwise = run({ stage: STAGE, region: REGION });

  // A config that decides by the stage or the region (`stage === 'main'`) does something the placeholders did not show.
  const texts = textsOf(code);
  const probe = (stage: string, region: string) => {
    const expected = JSON.stringify(isProductionStageName(stage) ? production : otherwise)
      .replaceAll(STAGE, stage)
      .replaceAll(REGION, region);
    return JSON.stringify(run({ stage, region })) === expected;
  };
  if (!['production', 'staging', 'dev', 'pr-1', ...texts].every((stage) => probe(stage, 'eu-west-1'))) {
    throw new Error('it decides by the name of the stage (for production or not, use `isProd`)');
  }
  if (!['us-east-1', ...texts].every((region) => probe('dev', region))) {
    throw new Error('it decides by the region');
  }
  return convertAuthoringConfigToYaml(merge(production, otherwise, '') as Config);
};
