import { Alert } from '@stacktape/ui-react/alert';
import { Button } from '@stacktape/ui-react/button';
import { CopyIconButton } from '@stacktape/ui-react/copy-button';
import { Spinner } from '@stacktape/ui-react/spinner';
import { Fragment, useState } from 'react';
import { BiGitBranch } from 'react-icons/bi';
import type { AccessKey, PipelineAccess, WizardState } from '../session';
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

/**
 * The branches a written pipeline deploys from, as `init/cicd/templates.ts` of the CLI writes them. GitLab's file
 * names none: it deploys from whichever branch is the project's default.
 */
const pipelineBranches = (host: string): readonly string[] | undefined =>
  host === 'gitlab' ? undefined : ['main', 'master'];

/** The optional secret says so first in its description. */
const isOptional = (secret: { description: string }) => secret.description.startsWith('Optional');

/**
 * Deploying on every push, instead of from here.
 *
 * A row of the next steps after the first deploy. Offered only when the repository's remote says which host would run
 * it — a GitHub Actions workflow in a GitLab project is litter. The file is written; the AWS access it needs is created
 * only when the user presses for it, after the card says what it creates and in which account.
 */
export function PipelineCard({
  state,
  onWrite,
  isBusy,
  isLocked,
  stage,
  region,
  onAccess
}: {
  state: WizardState;
  onWrite: (stage: string, region: string) => void;
  /** Creates the AWS access, and hands back an access key made for it, once. */
  onAccess: (newKey: boolean) => Promise<AccessKey | undefined>;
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
        <StepsLeft isLocked={isLocked} onAccess={onAccess} state={state} written={written} />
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
  isLocked,
  onAccess
}: {
  state: WizardState;
  written: NonNullable<WizardState['pipeline']>;
  isLocked: boolean;
  onAccess: (newKey: boolean) => Promise<AccessKey | undefined>;
}) {
  // Held only while this card shows it, and dropped as soon as the person says they have it.
  const [accessKey, setAccessKey] = useState<AccessKey>();
  const hostName = HOST_NAMES[written.host] ?? written.host;
  const label = HOST_LABELS[written.host] ?? written.host;
  const isGitHub = written.host === 'github';
  const repository = state.gitRepository;
  const access = written.access;
  const secrets = written.requiredSecrets.filter((secret) => !isOptional(secret));
  const optional = written.requiredSecrets.filter(isOptional);
  const press = async (newKey: boolean) => setAccessKey(await onAccess(newKey));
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
              Let {hostName} deploy to AWS account {groupedAccount(access.accountId)}
            </span>
            <AccessStep
              access={access}
              shownKey={accessKey}
              hostName={hostName}
              isLocked={isLocked}
              onForget={() => setAccessKey(undefined)}
              onPress={(newKey) => void press(newKey)}
              profile={
                state.awsProfiles?.selected ??
                (state.awsIdentity?.available === true ? state.awsIdentity.profile : undefined)
              }
              repository={repository}
              written={written}
            />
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
          ) : access !== undefined && access.status !== 'manual' ? (
            <span className="w-quiet">The first step shows both values, once. Keep them masked.</span>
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

/** What creating the access makes, said before it is made; then how it went, and a new access key once. */
function AccessStep({
  access,
  shownKey,
  hostName,
  isLocked,
  onPress,
  onForget,
  profile,
  repository,
  written
}: {
  access: PipelineAccess;
  shownKey: AccessKey | undefined;
  hostName: string;
  isLocked: boolean;
  onPress: (newKey: boolean) => void;
  onForget: () => void;
  profile: string | undefined;
  repository: string | undefined;
  written: NonNullable<WizardState['pipeline']>;
}) {
  const what =
    access.kind === 'role' ? (
      <>
        IAM role <span className="wizard-code">{access.name}</span> with administrator access. Only pushes to{' '}
        <Branches host={written.host} /> in {repository} can use it.
      </>
    ) : (
      <>
        IAM user <span className="wizard-code">{access.name}</span> with administrator access, and an access key for{' '}
        {hostName}.
      </>
    );
  if (access.status === 'manual') {
    return (
      <span className="w-quiet">
        In the IAM console of this account, create the {what}
        {access.kind === 'role' &&
          ` Its trust policy allows GitHub's OIDC provider, token.actions.githubusercontent.com.`}
      </span>
    );
  }
  if (access.status === 'working') {
    return (
      <span className="w-step-do">
        <Spinner />
        <output>Setting up AWS access…</output>
      </span>
    );
  }
  if (access.status === 'done') {
    return (
      <>
        <span className="w-quiet">{access.detail}</span>
        {access.kind === 'user' &&
          (shownKey !== undefined ? (
            <span className="w-access-key">
              <span className="w-access-key-label">Access key ID</span>
              <span className="w-value">
                <span className="wizard-code">{shownKey.accessKeyId}</span>
                <CopyIconButton label="Copy access key ID" value={shownKey.accessKeyId} />
              </span>
              <span className="w-access-key-label">Secret access key</span>
              <span className="w-value">
                <span className="wizard-code">{shownKey.secretAccessKey}</span>
                <CopyIconButton label="Copy secret access key" value={shownKey.secretAccessKey} />
              </span>
              <span className="w-quiet">AWS shows this secret only now. Add it to {hostName} before you hide it.</span>
              <span className="w-step-do">
                <Button onClick={onForget} variant="secondary">
                  I added it, hide the secret
                </Button>
              </span>
            </span>
          ) : (
            <span className="w-step-do">
              <span className="w-quiet">
                Access key <span className="wizard-code">{access.accessKeyId}</span>. Its secret was shown once.
              </span>
              <Button disabled={isLocked} onClick={() => onPress(true)} variant="secondary">
                Make a new key
              </Button>
            </span>
          ))}
      </>
    );
  }
  return (
    <>
      <span className="w-quiet">
        Stacktape creates the {what}
        {access.kind === 'role' && " If the account doesn't trust GitHub's sign-in yet, it adds that too."} It uses
        {profile === undefined ? (
          ' your AWS credentials'
        ) : (
          <>
            {' '}
            AWS profile <span className="wizard-code">{profile}</span>
          </>
        )}
        .
      </span>
      {access.status === 'failed' && access.detail !== undefined && (
        <p className="w-error-text" role="alert">
          {access.detail}
        </p>
      )}
      <span className="w-step-do">
        {access.keyExists === true ? (
          <Button disabled={isLocked} onClick={() => onPress(true)} variant="secondary">
            Make a new key
          </Button>
        ) : (
          <Button disabled={isLocked} onClick={() => onPress(false)} variant="secondary">
            {access.status === 'failed' ? 'Try again' : 'Set up AWS access'}
          </Button>
        )}
      </span>
    </>
  );
}
