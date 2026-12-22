import { explainFailure, type FailureExplanation } from '@stacktape/console-api/failure-explanations';
import type { ConfigResources } from '../../config-resources';
import type { WizardState } from '../../session';

/** The failed deploy in words, and what a coding agent needs to fix it. Names from the file are in backticks. */

export type FailureStory = {
  /** The part of the app that failed, as stacktape.yml names it. */
  part: string;
  happened: string;
  why: string;
  /** The fix as a heading: what to change, in this project's names. */
  fix: string;
  /** One or two lines under it: why that is the fix. */
  fixDetail: string;
  /** Where the code reads the address, when the analysis saw the line. */
  location?: string;
  /** The environment variable the file already sets for it. */
  variable?: string;
};

/** A workload's environment variables: a list of { name, value } in a Stacktape config, or an object of name to value. */
export const environmentOf = (resource: ConfigResources[string] | undefined): Array<[string, unknown]> => {
  const environment = resource?.properties?.environment;
  return Array.isArray(environment)
    ? environment.flatMap((entry: { name?: unknown; value?: unknown }) =>
        typeof entry.name === 'string' ? [[entry.name, entry.value] as [string, unknown]] : []
      )
    : Object.entries((environment ?? {}) as Record<string, unknown>);
};

/** The line where the service's code reads a variable, when the analysis saw one: "lib/db/drizzle.ts:5". */
const readingLocation = (state: WizardState | undefined, variable: string): string | undefined => {
  for (const service of state?.facts?.services ?? []) {
    const variables = (service as { environmentVariables?: unknown }).environmentVariables;
    if (!Array.isArray(variables)) continue;
    for (const entry of variables as Array<{ name?: unknown; evidence?: Array<{ file?: unknown; line?: unknown }> }>) {
      if (entry.name !== variable) continue;
      const line = (entry.evidence ?? []).find(
        (evidence) =>
          typeof evidence.file === 'string' &&
          typeof evidence.line === 'number' &&
          !/(^|\/)(\.env[^/]*|package\.json|compose\.ya?ml|docker-compose[^/]*)$/.test(evidence.file)
      );
      if (line !== undefined) return `${String(line.file)}:${String(line.line)}`;
    }
  }
  return undefined;
};

/**
 * The failure in this project's own names. A container that dialled localhost for its database is the classic first
 * deploy failure, and the file knows both the service and the database, so the fix can name them.
 */
export const failureStory = (
  message: string,
  resources: ConfigResources,
  configPath = 'stacktape.yml',
  state?: WizardState
): FailureStory | undefined => {
  const local = /ECONNREFUSED (?:127\.0\.0\.1|localhost|::1):(\d+)/.exec(message);
  const database = Object.entries(resources).find(([, resource]) => resource.type === 'relational-database')?.[0];
  if (local === null || database === undefined) return undefined;
  const failed =
    /^[ \t]*\d+\.[ \t]+(\S+)/m.exec(message)?.[1] ??
    Object.keys(resources).find((name) => message.includes(name) && name !== database) ??
    'the app';
  const wired = environmentOf(resources[failed]).find(
    ([, value]) => typeof value === 'string' && value.includes(database)
  )?.[0];
  const location = wired === undefined ? undefined : readingLocation(state, wired);
  const stpName = `STP_${database.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase()}_CONNECTION_STRING`;
  return {
    part: failed,
    happened: `\`${failed}\` started on AWS and exited because it couldn't reach a database at \`localhost:${local[1]}\`.`,
    why: `On AWS, your database is \`${database}\`. The app is still using localhost, usually from a default in your code or a \`.env\` file that isn't deployed.`,
    ...(location === undefined ? {} : { location }),
    ...(wired === undefined
      ? {
          fix: `Connect \`${failed}\` to \`${database}\``,
          fixDetail: `Add \`connectTo: [${database}]\` under properties in \`${configPath}\`. Then read the database address from \`${stpName}\` in your code.`
        }
      : {
          variable: wired,
          fix: `Update your code to read \`${wired}\``,
          fixDetail: `\`${configPath}\` already passes the database address to \`${failed}\` in \`${wired}\`. Your code connects to localhost instead.`
        })
  };
};

/** The error's lines, without the wrapper, the numbering and the request IDs CloudFormation's summary has. */
export const errorLines = (message: string): string[] => {
  const [first, ...rest] = message
    .replace(/^Stack action \w+ failed\.\s*/, '')
    .split('\n')
    .map((line) => line.replace(/\s*\((?:RequestToken|HandlerErrorCode):[^)]*\)/g, '').trimEnd())
    .filter((line) => line.trim() !== '' && !/^\s*\d+\.(\s+\S+)?$/.test(line));
  if (first === undefined) return [];
  const indent = Math.min(...rest.map((line) => /^\s*/.exec(line)![0].length));
  return [first.replace(/^\s*(?:\d+\.\s+)?/, ''), ...rest.map((line) => line.slice(indent))];
};

/** The part of the app the error names: "1. app", or "Resource AppService (part of app): …". */
export const failedPartOf = (message: string, resources: ConfigResources): string | undefined =>
  [/^[ \t]*\d+\.[ \t]+(\S+)/m, /\((?:part of|in) ([^)\s]+)\)/]
    .map((pattern) => pattern.exec(message)?.[1])
    .find((name) => name !== undefined && Object.hasOwn(resources, name));

/** What the shared explanations say about it, and the failures that only happen on the machine running the wizard. */
export const explainDeployFailure = (message: string): FailureExplanation[] =>
  /cannot connect to the docker daemon|is the docker daemon running/i.test(message)
    ? [
        {
          id: 'docker-not-running',
          cause: "Docker isn't running on this computer. Stacktape needs it to build your app's container image.",
          action: 'Start Docker and press Deploy again.'
        }
      ]
    : explainFailure(message);

/** Why it failed, in one sentence. Names from the file are in backticks. */
export const failureReason = (message: string, resources: ConfigResources): string =>
  failureStory(message, resources)?.happened ??
  explainDeployFailure(message)[0]?.cause ??
  errorLines(message)[0] ??
  "Couldn't identify the cause.";

/** The configuration as it was deployed: the hand-edited text when there is one, else the generated one. */
export const writtenConfig = (state: WizardState): string => {
  const edit = state.configEdit;
  if (edit !== undefined) return edit.typescript ?? edit.yaml ?? '';
  const text = state.composition?.configText;
  return (state.configFile?.format === 'typescript' ? text?.typescript : text?.yaml) ?? '';
};

/** `isRemoved`: a line the file no longer has. */
export type ConfigLine = { number?: number; text: string; isMarked: boolean; isRemoved?: boolean };

const MAX_LINE_CONTEXT = 2;

/** The lines of the configuration around the first of `names` found in it, that line and its value marked. */
export const configExcerpt = (text: string, names: readonly (string | undefined)[]): ConfigLine[] | undefined => {
  const lines = text.split('\n');
  for (const name of names) {
    if (name === undefined) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
    const at = lines.findIndex((line) => new RegExp(`(^|[^\\w-])${escaped}([^\\w-]|$)`).test(line));
    if (at < 0) continue;
    // `- name: X` is followed by its value on the next line.
    const end = /^\s*value\b/.test(lines[at + 1] ?? '') ? at + 1 : at;
    const from = Math.max(0, at - MAX_LINE_CONTEXT);
    const shown = lines.slice(from, Math.min(lines.length, end + MAX_LINE_CONTEXT + 1));
    const indent = Math.min(...shown.filter((line) => line.trim() !== '').map((line) => /^ */.exec(line)![0].length));
    return shown.map((line, index) => ({
      number: from + index + 1,
      text: line.slice(indent),
      isMarked: from + index >= at && from + index <= end
    }));
  }
  return undefined;
};

const MAX_CHANGED_LINES = 16;

/** What changed in the configuration: each line it no longer has, then the ones it has instead. */
export const changeExcerpt = (
  changes: ReadonlyArray<{ line: number; removed: string[]; added: string[] }>
): { lines: ConfigLine[]; more: number } | undefined => {
  const lines = changes.flatMap(({ line, removed, added }) => [
    ...removed.map((text): ConfigLine => ({ text, isMarked: false, isRemoved: true })),
    ...added.map((text, index): ConfigLine => ({ number: line + index, text, isMarked: true }))
  ]);
  if (lines.length === 0) return undefined;
  const indent = Math.min(
    ...lines.filter(({ text }) => text.trim() !== '').map(({ text }) => /^ */.exec(text)![0].length)
  );
  const shown = lines.slice(0, MAX_CHANGED_LINES);
  for (const line of shown) line.text = line.text.slice(indent);
  return { lines: shown, more: lines.length - shown.length };
};

const unquoted = (text: string) => text.replaceAll('`', '');

/** What to paste into a coding agent so it can fix the failed deploy without the person explaining it. */
export const fixPrompt = ({
  state,
  message,
  story,
  explained,
  configPath
}: {
  state: WizardState;
  message: string;
  story: FailureStory | undefined;
  explained: readonly FailureExplanation[];
  configPath: string;
}): string => {
  const { stage, region } = state.deployment!;
  const causes = story === undefined ? explained.map(({ cause }) => cause) : [story.happened, story.why];
  const fixes =
    story === undefined
      ? explained.map(({ action }) => action)
      : [`${story.fix}${story.location === undefined ? '' : ` (${story.location})`}. ${story.fixDetail}`];
  return [
    `My Stacktape deploy to AWS failed. Find the cause in this repository and fix it.`,
    [
      `Project: ${state.projectName}, stage: ${stage}, region: ${region}`,
      `Configuration: ${configPath} (docs: https://docs.stacktape.com)`,
      ...(causes.length === 0 ? [] : [`Likely cause: ${causes.map(unquoted).join(' ')}`]),
      ...(fixes.length === 0 ? [] : [`Suggested fix: ${fixes.map(unquoted).join(' ')}`])
    ].join('\n'),
    `Full error:\n\`\`\`\n${message.trim()}\n\`\`\``,
    `Update the code or ${configPath}, but don't deploy. I'll deploy again myself once you're done.`
  ].join('\n\n');
};
