/**
 * What `stacktape init` prints in the terminal.
 *
 * With the wizard open in a browser, the terminal is its status line: where the wizard is, what it is doing, what it
 * wrote, and how to stop. Without a browser it is the whole interface, so it ends with the command to run next.
 */

import { basename } from 'node:path';
import { getStackName } from '@stacktape/naming/stacks';
import type { Assumption } from '@stacktape/config-inference/compose/assumptions';
import { requiredSecrets, requiredSecretUses } from '@stacktape/config-inference/compose/required-secrets';
import { bold, formatDuration, stripAnsi } from '@application-services/tui-manager/format/text';
import { appendResourceRows, formatResourceType } from '../commands/init/utils/output-formatting';
import { ACCOUNT_STATEMENT } from '../config/cli/account-statement';
import { publicCommandLine, shellQuote } from '../config/cli/public-names';
import type { GreenfieldResult } from './missions/greenfield';
import type { PriceEstimate } from './pricing';
import type { WizardState } from './server/wizard-server';
import type { WriteConfigResult } from './write-config';

/** A command as the customer types it on this machine: `cli` is how init was started (`npx stacktape`). */
const commandLine = (cli: string, command: string, args: Record<string, unknown>): string =>
  publicCommandLine(command, args).replace(/^stacktape/, cli);

/** The same for a project folder other than the one init was started in. */
const commandIn = (
  directory: string | undefined,
  cli: string,
  command: string,
  args: Record<string, unknown>
): string => `${directory === undefined ? '' : `cd ${shellQuote(directory)} && `}${commandLine(cli, command, args)}`;

/** Labels lined up, one value per line. */
const labelled = (rows: ReadonlyArray<readonly [label: string, value: string]>): string[] => {
  const width = Math.max(...rows.map(([label]) => label.length));
  return rows.map(([label, value]) => `  ${label.padEnd(width)}  ${value}`);
};

/** The command that brings the wizard's port to the person's own machine, when they run init over SSH. */
export const sshForwardCommand = ({
  wizardUrl,
  sshConnection,
  username
}: {
  wizardUrl: string;
  /** `SSH_CONNECTION`: client address and port, then this server's address and port. */
  sshConnection: string;
  username: string;
}): string => {
  const [, , address = 'this-server', sshPort = '22'] = sshConnection.split(' ');
  const { port } = new URL(wizardUrl);
  return `ssh -N -L ${port}:127.0.0.1:${port} ${username}@${address}${sshPort === '22' ? '' : ` -p ${sshPort}`}`;
};

export const wizardStartLines = ({
  url,
  opensBrowser,
  forwardCommand,
  waitsUnread,
  cli
}: {
  url: string;
  opensBrowser: boolean;
  /** Set over SSH, where the address only works once the port is forwarded. */
  forwardCommand?: string;
  /** Nobody reads this terminal (a coding agent or a script started init), so nobody may open the link. */
  waitsUnread: boolean;
  cli: string;
}): string[] => [
  '',
  ...(forwardCommand === undefined
    ? []
    : ["You're connected over SSH. Run this on your computer and keep it running:", '', `  ${forwardCommand}`, '']),
  opensBrowser ? 'Opening the wizard in your browser:' : 'Open the wizard in your browser:',
  '',
  `  ${bold(url)}`,
  '',
  ...(waitsUnread ? [`To run without a browser: ${cli} init --headless`] : []),
  `This link works once. Keep ${forwardCommand === undefined ? 'this terminal open' : 'init running in this terminal'} while you use the wizard.`,
  "Press Ctrl+C to close the wizard. It doesn't cancel or undo anything on AWS.",
  ''
];

export const readingLine = (agentLabel: string | undefined): string =>
  agentLabel === undefined
    ? 'Analyzing your project without AI.'
    : `Analyzing your project with ${agentLabel} on your subscription. Your code isn't sent to Stacktape.`;

/** One step of an agent reading the project, for a run without a browser. Steps that touch no file print nothing. */
export const agentStepLine = ({ name, summary }: { name: string; summary: string }): string | undefined => {
  if (summary === '') return undefined;
  // The agent gets the names of environment variables, never their values.
  if (name === 'read_file') return `  Reading ${summary}${basename(summary).startsWith('.env') ? ' (names only)' : ''}`;
  if (name === 'grep') return `  Searching for ${summary}`;
  if (name === 'glob' || name === 'list_dir') return `  Listing ${summary}`;
  return undefined;
};

export const readLine = (resourceCount: number): string =>
  resourceCount === 0
    ? 'No deployable resources found in this folder. Check the browser for options.'
    : 'Analysis finished. Review the result in the browser.';

/** Why `package.json` changed: a TypeScript configuration imports the resource classes from `stacktape`. */
export const devDependencyLine = ({ filename, devDependency }: WriteConfigResult): string | undefined =>
  devDependency === undefined
    ? undefined
    : devDependency.previousVersion === undefined
      ? `Added ${devDependency.specifier} to devDependencies in package.json because ${filename} imports it.`
      : `Updated stacktape in package.json from ${devDependency.previousVersion} to ${devDependency.specifier}.`;

export const savedLine = ({ filename, existingPath }: Pick<WriteConfigResult, 'filename' | 'existingPath'>): string =>
  existingPath === undefined ? `Saved ${filename}.` : `Saved ${filename} without changing ${basename(existingPath)}.`;

export const deployingLine = ({
  projectName,
  stage,
  region
}: {
  projectName: string;
  stage: string;
  region: string;
}): string => `Deploying ${projectName} to stage ${stage} in ${region}. Follow progress in the browser.`;

export const deployedLine = (durationMs: number): string =>
  `Deployed in ${formatDuration(durationMs)}. Continue in the browser.`;

const MAX_REASON_LENGTH = 200;

export const deployFailedLines = (message: string): string[] => {
  const reason = stripAnsi(message)
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '');
  const short =
    reason !== undefined && reason.length > MAX_REASON_LENGTH ? `${reason.slice(0, MAX_REASON_LENGTH - 1)}…` : reason;
  return [
    short === undefined ? 'The deploy failed.' : `The deploy failed: ${short}`,
    'Check the browser for next steps.'
  ];
};

/** A command for the stack the wizard deployed, with the same arguments the page's copyable commands have. */
const stackCommand = (
  { cli, directory }: { cli: string; directory?: string },
  action: 'deploy' | 'delete',
  state: EndingState,
  filename: string,
  fallbackRegion: string | undefined
): string =>
  commandIn(directory, cli, action, {
    configPath: filename,
    projectName: state.projectName,
    stage: state.deployment?.stage ?? 'dev',
    region: state.deployment?.region ?? fallbackRegion,
    profile: state.awsProfiles?.selected,
    awsAccount: state.awsAccount
  });

type EndingState = Pick<
  WizardState,
  'projectName' | 'configFile' | 'deployment' | 'awsProfiles' | 'awsAccount' | 'region'
>;

/**
 * How far the last deploy got. `preparing` is before it changes the stack: it builds, and has created missing secrets and
 * a place for its files. From `deploying` on AWS carries on without it. `finishing` comes after the new version is live.
 */
export type DeployProgress = 'preparing' | 'deploying' | 'finishing';

/**
 * The last words of a wizard session, whoever ended it: what is on disk, what is on AWS, and the commands to go on.
 * Nothing watches AWS once the deploy is over, so it is never said to be empty or done.
 *
 * `finished` decides the exit code: Ctrl+C is how init is normally left, so leaving it after the file was saved, with no
 * deploy cut short, is not an interruption.
 */
export const wizardEnding = ({
  state,
  cli,
  deployProgress,
  isFirstDeploy,
  createdStack,
  savedSecrets,
  directory
}: {
  state: EndingState;
  cli: string;
  /** The project's folder, when init was started in another one. */
  directory?: string;
  deployProgress: DeployProgress;
  /** The last deploy was to create the stack, which AWS deletes again when that fails. */
  isFirstDeploy: boolean;
  /** This session created the stack, so removing it removes nothing that was there before init. */
  createdStack: boolean;
  /** The secrets this session wrote to AWS, by name. */
  savedSecrets: readonly string[];
}): { lines: string[]; finished: boolean } => {
  const { configFile, deployment, projectName } = state;
  if (configFile === undefined) {
    return {
      lines: ['The wizard is closed. Nothing was saved.', ...labelled([['Start again', `${cli} init`]])],
      finished: false
    };
  }
  const target = { cli, ...(directory === undefined ? {} : { directory }) };
  const saved = [
    ['Saved', configFile.filename],
    ...(savedSecrets.length === 0
      ? []
      : [['Secrets', `${savedSecrets.join(', ')} (stored on AWS, $0.40/month each)`] as const])
  ] as const;
  const deploy = stackCommand(target, 'deploy', state, configFile.filename, configFile.region ?? state.region);
  if (deployment === undefined) {
    return {
      lines: ['The wizard is closed. Nothing was deployed.', ...labelled([...saved, ['Deploy', deploy]])],
      finished: true
    };
  }
  const { stage, region, status, outcome } = deployment;
  const stackName = getStackName(projectName, stage);
  const again = ['Deploy again', deploy] as const;
  const view = ['View in AWS', cloudFormationUrl(region, stackName)] as const;
  const remove = createdStack
    ? [['Delete stack', stackCommand(target, 'delete', state, configFile.filename, undefined)] as const]
    : [];

  if (status === 'succeeded') {
    return {
      lines: [
        `${projectName} is live on stage ${stage} in ${region}.`,
        ...labelled([
          ...(deployment.urls ?? []).map(({ resourceName, url }) => [resourceName, url] as const),
          again,
          ...remove
        ])
      ],
      finished: true
    };
  }

  const isStopped = status === 'running';
  // Outside the stack: a rollback keeps the secrets, and the deploy's own cleanup of its build files can fall short.
  const mayRemain = 'Secrets and build files created on AWS may still be in your account.';
  if (deployProgress === 'finishing' || outcome?.code === 'AFTER_DEPLOY_HOOK_FAILED') {
    return {
      lines: [
        `AWS deployed ${projectName} to stage ${stage} in ${region}, but a later step ${isStopped ? 'was stopped' : 'failed'}.`,
        ...labelled([...saved, view, again, ...remove])
      ],
      finished: false
    };
  }
  if (deployProgress === 'preparing' && deployment.keptPartialProgress !== true) {
    return {
      lines: [
        isStopped
          ? 'The deploy stopped before it changed your app on AWS.'
          : "The wizard is closed. The failed deploy didn't change your app on AWS.",
        mayRemain,
        ...labelled([...saved, again])
      ],
      finished: false
    };
  }
  const closed = isStopped ? 'Stopped watching.' : 'The wizard is closed.';
  const isRemoved =
    !isStopped && isFirstDeploy && outcome?.code === 'STACK_ERROR' && deployment.keptPartialProgress !== true;
  return {
    lines: [
      deployment.keptPartialProgress === true
        ? `${closed} Resources from the failed deploy are still on AWS and billed.`
        : isStopped || outcome?.code !== 'STACK_ERROR'
          ? `${closed} AWS may still be deploying or rolling back ${stackName} in ${region}. AWS bills whatever it creates.`
          : isRemoved
            ? `${closed} AWS deletes resources from a failed first deploy in a few minutes. Check AWS to confirm.`
            : `${closed} AWS restores the previous version after a failed update. Check AWS to confirm.`,
      ...(isRemoved ? [mayRemain] : []),
      ...labelled([...saved, view, again, ...remove])
    ],
    finished: false
  };
};

const cloudFormationUrl = (region: string, stackName: string): string =>
  `https://${region}.console.aws.amazon.com/cloudformation/home?region=${region}#/stacks?filteringText=${encodeURIComponent(stackName)}`;

const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  supabase: 'Supabase',
  neon: 'Neon',
  planetscale: 'PlanetScale',
  railway: 'Railway',
  render: 'Render',
  heroku: 'Heroku',
  upstash: 'Upstash',
  'mongodb-atlas': 'MongoDB Atlas',
  aws: 'AWS',
  'self-hosted': 'your own server'
};

/** The decisions worth a look, each as one sentence. The wizard's fuller wording is in `apps/init-ui/src/decisions.ts`. */
export const decisionSentence = ({ kind, chosen, parameters }: Pick<Assumption, 'kind' | 'chosen' | 'parameters'>) => {
  const value = (key: string, fallback: string) =>
    typeof parameters[key] === 'string' ? (parameters[key] as string) : fallback;
  switch (kind) {
    case 'external-database-disposition': {
      const name = value('dependencyName', 'Your database');
      const provider = value('provider', 'another provider');
      const host = PROVIDER_NAMES[provider] ?? provider;
      return chosen === 'point-at-existing'
        ? `${name}: stays on ${host}. Stacktape won't create one on AWS.`
        : `${name}: Stacktape creates an empty one on AWS. Nothing on ${host} is copied or changed.`;
    }
    case 'sqlite-persistence':
      return chosen === 'accept-ephemeral'
        ? "SQLite: the file isn't kept, so its data is lost on every deploy and restart."
        : 'SQLite: the file is kept on a disk, so only one copy of the app runs.';
    case 'local-filesystem-writes':
      return chosen === 'object-storage'
        ? `Files ${value('serviceName', 'your app')} writes: saved in a new storage bucket.`
        : chosen === 'persistent-volume'
          ? `Files ${value('serviceName', 'your app')} writes: kept on a disk, so only one copy of the app runs.`
          : `Files ${value('serviceName', 'your app')} writes: lost on every deploy, restart, or crash.`;
    case 'environment-variable-timing':
      return `${value('environmentVariableName', 'A variable')}: ${chosen === 'build-time' ? 'read at build time. Its value goes into the build' : 'read when the app starts'}.`;
    case 'unconfirmed-claim':
      return `${value('claimedValue', 'A service')}: ${chosen === 'accept' ? "included, though your code doesn't seem to use it" : "left out, because your code doesn't seem to use it"}.`;
    case 'migration-timing-unknown':
      return chosen === 'deploy-hook'
        ? 'Database migrations: run automatically on every deploy.'
        : chosen === 'service-startup'
          ? 'Database migrations: run when the app starts.'
          : 'Database migrations: not run on deploy. You run them yourself.';
    case 'schedule-unknown':
      return chosen === 'none'
        ? `${value('serviceName', 'A job')}: no schedule set. It won't run on its own.`
        : `${value('serviceName', 'A job')}: runs on schedule ${chosen}.`;
    default:
      return `${kind.replaceAll('-', ' ')}: ${chosen.replaceAll('-', ' ')}.`;
  }
};

/** Whether someone adding up the listed prices gets another total, because each is rounded by itself. */
const roundingShows = ({ resourceFlat, flatMonthly }: PriceEstimate): boolean => {
  if (resourceFlat === undefined || flatMonthly === undefined) return false;
  const shown = (amount: number) => (amount >= 10 ? Math.round(amount) : Math.round(amount * 100) / 100);
  const sum = Object.values(resourceFlat).reduce((total, amount) => total + shown(amount), 0);
  return Math.abs(sum - shown(flatMonthly)) >= 1;
};

/** What a run without a browser found, before anything is saved. */
export const describeResult = (
  result: GreenfieldResult,
  { price, cli }: { price?: PriceEstimate; cli: string }
): string[] => {
  const { config, gaps, unsetSettings, assumptions } = result.composition;
  const lines: string[] = [];

  if (result.agent !== undefined && (result.agent.stopReason !== 'complete' || !result.agent.submitted)) {
    lines.push('', "Couldn't finish with the coding agent. This config uses the file scan only.");
    if (result.agent.errorMessage !== undefined) lines.push(`  ${result.agent.errorMessage.trim()}`);
  }

  const resources = Object.entries(config.resources);
  if (resources.length > 0) {
    lines.push('');
    appendResourceRows({
      lines,
      heading: `This configuration defines ${resources.length} ${resources.length === 1 ? 'resource' : 'resources'}:`,
      rows: resources.map(([name, resource]) => ({
        name,
        type: formatResourceType(resource.type, resource),
        cost: price?.byResource[name] ?? ''
      })),
      hasCosts: price !== undefined,
      makeBold: bold
    });
    if (price !== undefined) {
      lines.push(
        '',
        `Estimated AWS cost: ${price.monthly} in ${price.region}.${roundingShows(price) ? ' Individual prices are rounded.' : ''}`
      );
    }
  }

  // Above the decisions: these can stop the deploy.
  if (gaps.length > 0) {
    lines.push('', bold('Before you deploy:'), ...gaps.map((gap) => `  ! ${gap.message}`));
  }
  if (unsetSettings.length > 0) {
    lines.push(
      '',
      bold('Your code reads these unset environment variables. Add the ones your app needs to the config:'),
      ...unsetSettings.map(({ resourceName, variableName }) => `  ${variableName} (${resourceName})`)
    );
  }
  const notable = assumptions.filter((assumption) => assumption.notable);
  if (notable.length > 0) {
    lines.push(
      '',
      bold('Defaults init chose (review before deploying):'),
      ...notable.map((assumption) => `  ${decisionSentence(assumption)}`),
      `  To change any of these, run the wizard: ${cli} init`
    );
  }
  return lines;
};

/**
 * One command per secret, for a place that cannot ask for the value. It is read from the environment variable the app
 * itself uses, so it is never an argument other processes can see.
 */
const secretCommands = (
  resources: Record<string, unknown>,
  { cli, region, awsAccount, platform }: { cli: string; region: string; awsAccount?: string; platform: NodeJS.Platform }
): string[] => {
  const uses = requiredSecretUses(resources);
  return requiredSecrets(resources).map((secretName) => {
    const variable =
      uses.find((use) => use.secret === secretName)?.variable ?? secretName.replaceAll(/\W/g, '_').toUpperCase();
    const value = platform === 'win32' ? `$env:${variable}` : `printf %s "$${variable}"`;
    return `${value} | ${commandLine(cli, 'secret:set', { secretName, region, awsAccount })}`;
  });
};

/** What comes after a run without a browser, in order: the last command deploys. All of it runs in the project's folder. */
export const headlessNextSteps = ({
  configFile,
  resources,
  cli,
  canPrompt,
  region,
  awsAccount,
  directory,
  platform = process.platform
}: {
  configFile: WriteConfigResult;
  resources: Record<string, unknown>;
  cli: string;
  /** Whether a deploy typed here could ask for a secret's value. */
  canPrompt: boolean;
  region: string;
  awsAccount?: string;
  /** The project's folder, when init was started in another one. */
  directory?: string;
  platform?: NodeJS.Platform;
}): { directory?: string; installCommand?: string; secretCommands: string[]; deployCommand: string } => {
  const installCommand = configFile.devDependency?.installCommand;
  return {
    ...(directory === undefined ? {} : { directory }),
    ...(installCommand === undefined ? {} : { installCommand }),
    secretCommands: canPrompt ? [] : secretCommands(resources, { cli, region, awsAccount, platform }),
    // The file declares the project and the region, so the deploy needs only a stage, and the file when it is a second.
    deployCommand: commandLine(cli, 'deploy', {
      ...(configFile.existingPath === undefined ? {} : { configPath: configFile.filename }),
      stage: 'dev',
      awsAccount
    })
  };
};

/** What a run without a browser saved, and the commands that come next. */
export const savedConfigLines = ({
  configFile,
  projectName,
  regionChoice,
  resources,
  nextSteps
}: {
  configFile: WriteConfigResult;
  projectName: string;
  /** The region and why, as the end of a sentence. */
  regionChoice: string;
  resources: Record<string, unknown>;
  nextSteps: ReturnType<typeof headlessNextSteps>;
}): string[] => {
  const secrets = requiredSecrets(resources);
  const { directory, installCommand, deployCommand } = nextSteps;
  const dependency = devDependencyLine(configFile);
  return [
    '',
    `${savedLine(configFile)} Nothing was deployed.`,
    ...labelled([
      ['Project', projectName],
      ['Region', regionChoice]
    ]),
    ...(dependency === undefined ? [] : [dependency]),
    ...(nextSteps.secretCommands.length > 0
      ? [
          '',
          'Set these secrets once before the first deploy. Each command reads an environment variable:',
          ...nextSteps.secretCommands.map((command) => `  ${command}`)
        ]
      : secrets.length > 0
        ? ['', 'Stacktape asks for these secrets when you deploy:', `  ${secrets.join(', ')}`]
        : []),
    '',
    bold('Next:'),
    ...(directory === undefined ? [] : [`  cd ${shellQuote(directory)}`]),
    ...(installCommand === undefined ? [] : [`  ${installCommand}`]),
    `  ${deployCommand}`,
    '',
    ACCOUNT_STATEMENT
  ];
};

/** What to try when a run without a browser found nothing to deploy. */
export const nothingToDeployHints = ({
  nearbyApps,
  gaps,
  cli
}: {
  nearbyApps: readonly string[];
  gaps: readonly string[];
  cli: string;
}): string[] => [
  ...gaps,
  ...nearbyApps.map((path) => `Did you mean ${path}? Run: ${commandLine(cli, 'init', { projectDirectory: path })}`),
  ...(nearbyApps.length === 0 ? [`Start from a ready-made project: ${cli} init --starter-project`] : [])
];
