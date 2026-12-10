import { ButtonLink } from '@stacktape/ui-react/button';
import { CommandLine } from '@stacktape/ui-react/command-line';
import { Fragment, type ReactNode } from 'react';
import { BiLinkExternal } from 'react-icons/bi';
import { cli, quoteArgument, stackCommand } from '../../deploy-commands';
import type { WizardState } from '../../session';
import { cloudFormationUrl } from './aftermath';
import { writtenConfig } from './failure';

/** The stack of the deploy on screen, and the words and commands its screens share. */

export type StackTarget = {
  configPath: string;
  projectName: string;
  stage: string;
  region: string;
  awsAccount: string | undefined;
  profile: string | undefined;
};

export const stackTarget = (state: WizardState): StackTarget => ({
  configPath: state.configFile?.filename ?? 'stacktape.yml',
  projectName: state.projectName,
  stage: state.deployment!.stage,
  region: state.deployment!.region,
  awsAccount: state.awsAccount,
  profile: state.awsProfiles?.selected
});

/** The stack's name as AWS shows it. */
export const stackNameOf = (state: WizardState): string =>
  state.deployTarget?.stackName ?? `${state.projectName}-${state.deployment!.stage}`;

/** Where a command that reads the stack finds it, without the configuration file. */
const locationArguments = ({ projectName, stage, region, awsAccount, profile }: StackTarget): string =>
  [
    `--project ${quoteArgument(projectName)} --stage ${stage} --region ${region}`,
    ...(profile === undefined ? [] : [`--profile ${quoteArgument(profile)}`]),
    ...(awsAccount === undefined ? [] : [`--aws-account ${quoteArgument(awsAccount)}`])
  ].join(' ');

/** Prints a deployed database's address, with its password. */
export const databaseAddressCommand = (database: string, target: StackTarget): string =>
  cli(`param get ${database} connectionString --show-secrets ${locationArguments(target)}`);

/**
 * The command for every deploy after this one. The configuration says the project and the region, so run in its folder
 * the command needs only the stage; where the file was edited not to, everything is spelled out.
 */
export const nextDeployCommand = (state: WizardState): string => {
  const target = stackTarget(state);
  const text = writtenConfig(state);
  const says = (key: string, value: string) =>
    text.split('\n').some((line) => new RegExp(`^\\s*${key}:\\s*['"]?([^'",\\s]+)`).exec(line)?.[1] === value);
  const isFound = /^stacktape\.(yml|ts)$/.test(target.configPath);
  if (!isFound || !says('projectName', target.projectName) || !says('region', target.region)) {
    return stackCommand('deploy', target);
  }
  return cli(
    [
      `deploy --stage ${target.stage}`,
      ...(target.profile === undefined ? [] : [`--profile ${quoteArgument(target.profile)}`]),
      ...(target.awsAccount === undefined ? [] : [`--aws-account ${quoteArgument(target.awsAccount)}`])
    ].join(' ')
  );
};

/** The coding agent that read the project, by its name, or undefined when none did. */
export const agentNameOf = (state: WizardState): string | undefined => {
  const agent = state.agents?.find((option) => option.id === state.choice?.agentId);
  return agent === undefined || agent.id === 'none' ? undefined : agent.label;
};

export const capitalize = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** Names as code in a sentence: "`A`, `B` and `C`". */
export function CodeNames({ names }: { names: readonly string[] }) {
  return names.map((name, index) => (
    <Fragment key={name}>
      {index === 0 ? '' : index === names.length - 1 ? ' and ' : ', '}
      <span className="w-code">{name}</span>
    </Fragment>
  ));
}

export function StackLink({ state, children }: { state: WizardState; children: ReactNode }) {
  return (
    <ButtonLink
      href={cloudFormationUrl(stackNameOf(state), state.deployment!.region)}
      icon={<BiLinkExternal size={14} />}
      iconPosition="end"
      rel="noreferrer"
      target="_blank"
      variant="secondary"
    >
      {children}
    </ButtonLink>
  );
}

/** `stacktape init` has ended: said under a title, where the page's header has no room for it. */
export function StoppedMark() {
  return (
    <p className="r-stopped-mark">
      <span aria-hidden className="w-top-dot" />
      <span>
        <span className="w-code">{cli('init')}</span> was stopped
      </span>
    </p>
  );
}

/** A command with what it is for, over it. */
export function LabelledCommand({
  label,
  command,
  copyLabel
}: {
  label: ReactNode;
  command: string;
  copyLabel: string;
}) {
  return (
    <div className="r-command">
      <p>{label}</p>
      <CommandLine command={command} fill label={copyLabel} />
    </div>
  );
}
