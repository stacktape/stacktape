import { inferStageNameKind } from '@stacktape/console-api/stages';

/**
 * How a Stacktape command is typed on this machine, as the CLI reports it once the page has connected. Until then
 * `npx stacktape`, which works with or without an installed CLI.
 */
let cliProgram = 'npx stacktape';

export const setCliCommand = (program: string): void => {
  cliProgram = program;
};

/** A Stacktape command as the customer types it: `cli('init')` is "npx stacktape init" for someone who came that way. */
export const cli = (args: string): string => `${cliProgram} ${args}`;

/**
 * Copyable stack commands shown by the wizard.
 *
 * A stack-targeted command must name all four pieces of context. The generated configuration does
 * contain the project name, but repeating it here makes a pasted destructive command reviewable
 * on its own and prevents a persisted CLI default from silently selecting another stack.
 */
type StackCommandTarget = {
  configPath: string;
  projectName: string;
  stage: string;
  region: string;
  /** The connected AWS account the wizard was started with, when it was named. */
  awsAccount?: string | undefined;
  /** The AWS profile picked on the page, when it is not the one the CLI picks by itself. */
  profile?: string | undefined;
};

export const quoteArgument = (argument: string): string => (argument.includes(' ') ? `"${argument}"` : argument);

export const stackCommand = (action: 'deploy' | 'delete' | 'stack recover', target: StackCommandTarget): string =>
  command(action.split(' '), target);

/** The command that runs one of the configuration's scripts, the way a hook of the deploy does. */
export const scriptCommand = (script: string, target: StackCommandTarget): string =>
  command(['script', 'run', script], target);

const command = (action: readonly string[], target: StackCommandTarget): string =>
  [
    ...cliProgram.split(' '),
    ...action,
    '--config',
    target.configPath,
    '--project',
    target.projectName,
    '--stage',
    target.stage,
    '--region',
    target.region,
    ...(target.profile === undefined ? [] : ['--profile', target.profile]),
    ...(target.awsAccount === undefined ? [] : ['--aws-account', target.awsAccount])
  ]
    .map(quoteArgument)
    .join(' ');

/** The command that creates one secret. The value is prompted for, so it never lands in shell history. */
export const secretCommand = (name: string, region: string, awsAccount?: string, profile?: string): string =>
  cli(
    `secret set ${name} --region ${region}${profile === undefined ? '' : ` --profile ${quoteArgument(profile)}`}${awsAccount === undefined ? '' : ` --aws-account ${quoteArgument(awsAccount)}`}`
  );

/**
 * Resources whose configuration turns deletion protection on for this stage, by name.
 *
 * `stacktape delete` refuses a stack that still has one, and it never turns the protection off on
 * its own. The wizard names them so its removal steps can say what to change first. `production`
 * protects a stage unless its name says it is not production (`dev`, `staging`, `pr-12`): the
 * wizard's config declares no stage type, and the CLI decides the same way.
 */
export const deletionProtectedResources = (
  resources: Record<string, { type: string; properties: Record<string, unknown> }>,
  stage: string
): string[] =>
  Object.entries(resources)
    .filter(
      ([, { properties }]) =>
        properties.deletionProtection === true ||
        (properties.deletionProtection === 'production' && inferStageNameKind(stage) !== 'non-production')
    )
    .map(([name]) => name);
