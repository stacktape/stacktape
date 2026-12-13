import vm from 'node:vm';
import * as stacktapeAuthoringRuntime from '@stacktape/config-authoring';
import { convertAuthoringConfigToYaml } from '@stacktape/config-authoring/converter';
import { projectSettingsFromSource } from '@domain-services/config-manager/project-settings';

/** What the page learns from an edited `stacktape.ts`: the configuration it defines, as YAML, or why there is none. */
export type TypescriptEvaluation = { yaml: string } | { error: string; line?: number };

/** Long enough for any configuration, short enough that a loop typed by mistake does not stall the wizard. */
const EVALUATION_TIMEOUT_MS = 1500;

/** The one global the evaluation script reads its inputs from; set for the length of one synchronous run. */
const SLOT = '__stacktapeInitTypescriptConfig';

/** `projectName` and `region`, without the backticks the terminal shows as code. */
const unquoted = (text: string | undefined): string => (text ?? '').replaceAll('`', '');

/** A value as its sentence has it; an empty one as the quotes it is written with. */
const written = (value: string | undefined): string => (value === undefined || value === '' ? "''" : value);

/**
 * What the CLI says about a `stacktape.ts` it cannot use, and how the wizard's panel says it. The CLI's own words stay
 * as they are for the terminal; one that is not listed here is shown as it is.
 */
const CONFIG_ERRORS: ReadonlyArray<[RegExp, (match: readonly (string | undefined)[]) => string]> = [
  [
    /`(projectName|region)` must be a string literal\. Received `([\s\S]+)`, which is computed/,
    ([, setting, code]) => `${setting} must be a plain string, not ${code}. Stacktape reads it before running the file.`
  ],
  [
    /`projectName` must contain only lowercase [\s\S]*Received `([\s\S]*)`\.$/,
    ([, value]) => `projectName can't be ${written(value)}. Use only lowercase letters, numbers and dashes.`
  ],
  [
    /`region` must be a supported AWS region [\s\S]*Received `([\s\S]*)`\.$/,
    ([, value]) => `region can't be ${written(value)}. Use a supported AWS region like eu-west-1.`
  ],
  [
    /the settings object accepts only `projectName` and `region`, not `([\s\S]+)`\.$/,
    ([, setting]) =>
      `${setting} isn't allowed in the defineConfig settings object. Only projectName and region go there.`
  ],
  [
    /: `([\s\S]+)` is not supported in the settings object\./,
    ([, code]) => `${code} isn't supported in the defineConfig settings object. Write each setting as name: 'value'.`
  ],
  [
    /`(projectName|region)` is declared twice\.$/,
    ([, setting]) => `${setting} is set twice in defineConfig. Remove one.`
  ],
  [
    /the first argument of `defineConfig` must be an object literal/,
    () => 'Write the first argument of defineConfig as an inline object. Stacktape reads it before running the file.'
  ],
  [
    /`defineConfig` takes the settings object and the config function, nothing else/,
    () => 'defineConfig takes only the settings object and the config function. Remove any extra arguments.'
  ],
  [
    /could not find the `defineConfig\(settings, fn\)` call as the default export/,
    () =>
      "Couldn't find defineConfig(...) as the default export. Export it directly or assign it to a top-level const first."
  ],
  [
    /^The second argument of defineConfig must be the config function/,
    () => 'The second argument of defineConfig must be a config function. Use defineConfig(settings, () => ({ ... })).'
  ],
  [
    /^Pass the project settings object first and the config function second/,
    () => 'The defineConfig arguments are swapped. Pass the settings object first and the config function second.'
  ],
  [
    /^Declare (.+) in the first argument of defineConfig instead of returning it/,
    ([, settings]) =>
      `Move ${unquoted(settings)} from the config function's return value into the first argument of defineConfig.`
  ],
  [
    /^A Stacktape configuration factory must return an object/,
    () => 'The config function must return a config object. Check for a missing return.'
  ],
  [
    /^Expected an already-loaded Stacktape authoring config/,
    () => "The default export isn't a Stacktape config. Export defineConfig(...) instead."
  ],
  [
    /^A Stacktape resource is referenced but is not registered/,
    () => "Your config references a resource that's missing from return { resources: { ... } }. Add it to resources."
  ],
  [
    /^The same Stacktape resource instance cannot be registered as both "(.+)" and "(.+)"/,
    ([, name, other]) => `The same resource is listed under '${name}' and '${other}' in resources. Remove one.`
  ],
  [
    /^A Stacktape resource parameter reference cannot be converted to a string/,
    () =>
      "Couldn't convert a resource property to a string because its value isn't known until deploy. Pass the property directly instead."
  ],
  [
    /^Config contains dynamic\/non-serializable content: (\w+) found at ([\s\S]+)$/,
    ([, kind, path]) => `Your config can only use plain values. Replace the ${kind} at ${path}.`
  ],
  [
    /^Cannot convert resource transforms from TypeScript to YAML \(CloudFormation resources: (.+)\)\.$/,
    ([, resources]) =>
      `The wizard can't show transforms on ${unquoted(resources)}. They work outside the wizard, but remove them to continue here.`
  ],
  [
    /^Cannot convert a final template transform/,
    () => "The wizard can't show finalTransform. It works outside the wizard, but remove it to continue here."
  ]
];

const plainConfigError = (message: string): string => {
  for (const [pattern, say] of CONFIG_ERRORS) {
    const match = pattern.exec(message);
    if (match !== null) return say(match);
  }
  return message;
};

/**
 * Runs an edited `stacktape.ts` the way `stacktape deploy` runs it, and returns the configuration it defines as YAML,
 * so the diagram, the settings and the price follow the TypeScript like they follow hand-edited YAML.
 *
 * The text is the user's own, typed into the wizard on this machine, and the CLI runs the same file on every deploy, so
 * running it here grants nothing new. Two things differ from a deploy, to keep the wizard responsive:
 *
 * - It runs with a time limit. A loop typed by mistake fails the evaluation instead of freezing the wizard's server.
 * - It can import `stacktape` only, served from the CLI's own authoring runtime. A file that imports another module is
 *   saved as written; the wizard says it cannot show it.
 *
 * Before it runs, the project settings (`defineConfig({ projectName, region }, ...)`) are read the way every command
 * reads them, without running the file, so an edit that hides them from that read is caught here, not at deploy.
 */
export const evaluateTypescriptConfig = async ({
  source,
  projectName,
  region,
  stage = 'dev'
}: {
  source: string;
  projectName: string;
  region: string;
  stage?: string;
}): Promise<TypescriptEvaluation> => {
  const ts = (await import('typescript')).default;
  const output = ts.transpileModule(source, {
    fileName: 'stacktape.ts',
    reportDiagnostics: true,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      sourceMap: false
    }
  });
  const syntaxError = output.diagnostics?.find((entry) => entry.category === ts.DiagnosticCategory.Error);
  if (syntaxError !== undefined) {
    const line =
      syntaxError.file !== undefined && syntaxError.start !== undefined
        ? syntaxError.file.getLineAndCharacterOfPosition(syntaxError.start).line + 1
        : undefined;
    return {
      error: ts.flattenDiagnosticMessageText(syntaxError.messageText, ' '),
      ...(line === undefined ? {} : { line })
    };
  }

  try {
    await projectSettingsFromSource({ source, filePath: 'stacktape.ts' });
  } catch (error) {
    return { error: plainConfigError(error instanceof Error ? error.message : String(error)) };
  }

  const module = { exports: {} as Record<string, unknown> };
  const slot = {
    module,
    require: (id: string) => {
      if (id === 'stacktape') return stacktapeAuthoringRuntime;
      throw new Error(
        `Couldn't import '${id}'. The wizard only supports 'stacktape' imports. Remove this import to continue.`
      );
    },
    toYaml: (value: unknown) => {
      if (value === undefined) {
        throw new Error('The file has no default export. Export your config with export default defineConfig(...).');
      }
      return convertAuthoringConfigToYaml(value as Parameters<typeof convertAuthoringConfigToYaml>[0], {
        projectName,
        region,
        stage,
        command: 'deploy'
      });
    }
  };
  const globals = globalThis as Record<string, unknown>;
  globals[SLOT] = slot;
  try {
    // One script does everything, the call into `defineConfig`'s function included, so the time limit covers all of it.
    const yaml = vm.runInThisContext(
      `(function (exports, require, module) {\n${output.outputText}\n})(${SLOT}.module.exports, ${SLOT}.require, ${SLOT}.module);\n${SLOT}.toYaml(${SLOT}.module.exports.default);`,
      { filename: 'stacktape.ts', timeout: EVALUATION_TIMEOUT_MS }
    ) as string;
    return { yaml };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      error: /timed out/i.test(message)
        ? `Couldn't finish running the file within ${EVALUATION_TIMEOUT_MS / 1000} seconds. Check for an infinite loop.`
        : plainConfigError(message)
    };
  } finally {
    delete globals[SLOT];
  }
};
