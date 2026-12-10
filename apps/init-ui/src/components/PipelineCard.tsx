import { Alert } from '@stacktape/ui-react/alert';
import { Button } from '@stacktape/ui-react/button';
import { BiGitBranch } from 'react-icons/bi';
import type { WizardState } from '../session';
import { Row } from './RowList';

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
 * it — a GitHub Actions workflow in a GitLab project is litter. The file is written; the credentials it needs are
 * listed and left to the user, because a tool that quietly creates deployment credentials is one nobody can audit.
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
    const label = HOST_LABELS[written.host] ?? written.host;
    const left = written.requiredSecrets.filter((secret) => !isOptional(secret)).length + 1;
    return (
      <Row
        description={
          <>
            {left} steps left before a push deploys <span className="wizard-code">{stage}</span>.
          </>
        }
        icon={<BiGitBranch size={17} />}
        title="Deploy on every push"
      >
        {written.existingPath !== undefined && (
          <Alert tone="info" title="You already had a pipeline">
            <span className="wizard-code">{written.existingPath}</span> was left as it is. Merge the two yourself, or
            delete the one you do not want.
          </Alert>
        )}
        {/* The secrets first: a push without them runs a pipeline that fails. */}
        <ol className="w-steps-left">
          {written.requiredSecrets
            .toSorted((one, other) => Number(isOptional(one)) - Number(isOptional(other)))
            .map((secret) => (
              <li key={secret.name}>
                <span>
                  Add the secret <span className="wizard-code">{secret.name}</span> in {label}
                </span>
                <span className="w-quiet">{secret.description}</span>
              </li>
            ))}
          <li>
            <span>
              Commit <span className="wizard-code">{written.filename}</span> and push it to the default branch
            </span>
            <span className="w-quiet">{written.authSummary}</span>
          </li>
        </ol>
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
          Write a {HOST_LABELS[host!] ?? host} file
        </Button>
      }
      description={
        <>
          This project pushes to {HOST_NAMES[host!] ?? host}. Deploy <span className="wizard-code">{stage}</span> when
          the default branch changes.
        </>
      }
      icon={<BiGitBranch size={17} />}
      title="Deploy on every push"
    />
  );
}
