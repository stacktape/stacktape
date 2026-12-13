import { Alert } from '@stacktape/ui-react/alert';
import { Button } from '@stacktape/ui-react/button';
import { CommandLine } from '@stacktape/ui-react/command-line';
import { CopyButton, CopyIconButton } from '@stacktape/ui-react/copy-button';
import { Fragment, useState } from 'react';
import { BiChevronRight, BiGitBranch } from 'react-icons/bi';
import { pipelineAccess, pipelineBranches } from '../pipeline-access';
import type { WizardState } from '../session';
import { Expand } from './Expand';
import { Row } from './RowList';
import { groupedAccount } from './TargetFacts';

const HOST_NAMES: Record<string, string> = {
  github: 'GitHub',
  gitlab: 'GitLab',
  bitbucket: 'Bitbucket'
};

const HOST_LABELS: Record<string, string> = {
  github: 'GitHub Actions',
  gitlab: 'GitLab CI/CD',
  bitbucket: 'Bitbucket Pipelines'
};

/** The optional secret says so first in its description. */
const isOptional = (secret: { description: string }) => secret.description.startsWith('Optional');

/**
 * Deploying on every push, instead of from here.
 *
 * A row of the next steps after the first deploy. Offered only when the repository's remote says which host would run
 * it — a GitHub Actions workflow in a GitLab project is litter. The file is written; what AWS has to allow is left to
 * the user, as commands to read and run, because a tool that quietly creates deployment credentials is one nobody can
 * audit.
 */
export function PipelineCard({
  state,
  onWrite,
  isBusy,
  isLocked,
  stage,
  region
}: {
  state: WizardState;
  onWrite: (stage: string, region: string) => void;
  isBusy: boolean;
  /** `stacktape init` has ended, so nothing can write the file. */
  isLocked: boolean;
  stage: string;
  region: string;
}) {
  const host = state.gitHost;
  const written = state.pipeline;

  if (host === undefined && written === undefined) return null;

  if (written !== undefined) {
    return (
      <Row
        description={
          <>
            Finish these steps in order so pushes to <Branches host={written.host} /> deploy{' '}
            <span className="wizard-code">{stage}</span>.
          </>
        }
        icon={<BiGitBranch size={17} />}
        title="Deploy on every push"
      >
        <StepsLeft stage={stage} state={state} written={written} />
      </Row>
    );
  }

  return (
    <Row
      action={
        <Button
          disabled={isLocked}
          isLoading={isBusy && !isLocked}
          onClick={() => onWrite(stage, region)}
          variant="secondary"
        >
          Create {HOST_LABELS[host!] ?? host} file
        </Button>
      }
      description={
        <>
          Create a local {HOST_NAMES[host!] ?? host} pipeline file to deploy{' '}
          <span className="wizard-code">{stage}</span> whenever <Branches host={host!} /> changes.
        </>
      }
      icon={<BiGitBranch size={17} />}
      title="Deploy on every push"
    />
  );
}

/** The branches whose pushes the pipeline deploys. */
function Branches({ host }: { host: string }) {
  const branches = pipelineBranches(host);
  if (branches === undefined) return 'the default branch';
  return branches.map((branch, index) => (
    <Fragment key={branch}>
      {index > 0 ? ' or ' : ''}
      <span className="wizard-code">{branch}</span>
    </Fragment>
  ));
}

/** What is left after the file was written: the access first, because a push without it runs a pipeline that fails. */
function StepsLeft({
  state,
  written,
  stage
}: {
  state: WizardState;
  written: NonNullable<WizardState['pipeline']>;
  stage: string;
}) {
  const [showCommands, setShowCommands] = useState(false);
  const hostName = HOST_NAMES[written.host] ?? written.host;
  const label = HOST_LABELS[written.host] ?? written.host;
  const isGitHub = written.host === 'github';
  const accountId = state.awsIdentity?.available === true ? state.awsIdentity.accountId : undefined;
  const repository = state.gitRepository;
  const access = pipelineAccess({
    host: written.host,
    projectName: state.projectName,
    stage,
    accountId,
    repository,
    profile: state.awsProfiles?.selected
  });
  const secrets = written.requiredSecrets.filter((secret) => !isOptional(secret));
  const optional = written.requiredSecrets.filter(isOptional);
  const place =
    isGitHub && repository !== undefined ? (
      <a
        className="wizard-link"
        href={`https://github.com/${repository}/settings/secrets/actions/new`}
        rel="noreferrer"
        target="_blank"
      >
        {label} secrets
      </a>
    ) : (
      `${label} ${isGitHub ? 'secrets' : 'variables'}`
    );
  return (
    <>
      <ol className="w-steps-left">
        {access !== undefined && (
          <li>
            <span>
              Let {hostName} deploy to your AWS account {accountId === undefined ? '' : groupedAccount(accountId)}
            </span>
            <span className="w-quiet">
              {isGitHub ? (
                <>
                  These commands create an AWS role with administrator access. Only pushes to{' '}
                  <Branches host={written.host} /> in {repository} can use it. If AWS says the provider already exists,
                  skip the first command.
                </>
              ) : (
                'These commands create an AWS user with administrator access and an access key.'
              )}
            </span>
            <span className="w-step-do">
              <CopyButton
                ariaLabel="Copy AWS access commands"
                copiedLabel="Copied"
                label={`Copy ${access.commands.split('\n').length} AWS commands`}
                value={access.commands}
                variant="secondary"
              />
              <button
                aria-controls="pipeline-access"
                aria-expanded={showCommands}
                className="w-disclosure"
                onClick={() => setShowCommands(!showCommands)}
                type="button"
              >
                <BiChevronRight aria-hidden className="w-chevron" size={16} />
                Show commands
              </button>
            </span>
            <Expand id="pipeline-access" isOpen={showCommands}>
              <CommandLine command={access.commands} fill label="Copy AWS commands" />
            </Expand>
          </li>
        )}
        <li>
          <span>
            Add{' '}
            {secrets.map(({ name }, index) => (
              <span key={name}>
                {index > 0 ? ' and ' : ''}
                <span className="wizard-code">{name}</span>
              </span>
            ))}{' '}
            to {place}
          </span>
          {access?.roleArn !== undefined ? (
            <span className="w-value">
              <span className="wizard-code">{access.roleArn}</span>
              <CopyIconButton label="Copy role ARN" value={access.roleArn} />
            </span>
          ) : access !== undefined ? (
            <span className="w-quiet">The last command prints both values. Keep them masked.</span>
          ) : (
            secrets.map(({ name, description }) => (
              <span className="w-quiet" key={name}>
                {description}
              </span>
            ))
          )}
          {optional.map(({ name }) => (
            <span className="w-quiet" key={name}>
              Add a Stacktape API key as <span className="wizard-code">{name}</span> if you also want to see these
              deploys in the Console.
            </span>
          ))}
        </li>
        <li>
          <span>
            Commit <span className="wizard-code">{written.filename}</span> and push to <Branches host={written.host} />
          </span>
        </li>
      </ol>
      {written.existingPath !== undefined && (
        <Alert tone="info" title="Existing pipeline file">
          Stacktape left <span className="wizard-code">{written.existingPath}</span> unchanged.{' '}
          {isGitHub
            ? "Both files will run on a push, so delete the one you don't want."
            : `${hostName} only runs that file, so copy the new steps into it.`}
        </Alert>
      )}
    </>
  );
}
