import { Alert } from '@stacktape/ui-react/alert';
import { Button } from '@stacktape/ui-react/button';
import { CopyIconButton } from '@stacktape/ui-react/copy-button';
import { BiBot, BiData, BiKey, BiTerminal } from 'react-icons/bi';
import { InfoTip } from '../../components/InfoTip';
import { OpeningRow, Row } from '../../components/RowList';
import type { ConfigResources } from '../../config-resources';
import { cli, deletionProtectedResources, secretCommand, stackCommand } from '../../deploy-commands';
import type { LeftOutSecret } from '../../secrets-model';
import type { WizardState } from '../../session';
import { dataResources, type PendingMigration } from './live';
import { CodeNames, databaseAddressCommand, LabelledCommand, nextDeployCommand, type StackTarget } from './target';

/** The rows under the live app that are only about this screen. The Console's and the pipeline's are components. */

/** The new database has no tables yet: first in the list, because the app may not work without them. */
export function MigrationRow({ migration, target }: { migration: PendingMigration; target: StackTarget }) {
  const row = {
    icon: <BiData size={17} />,
    title: 'Run your database migrations',
    isNeeded: true
  };
  if (migration.database === undefined) {
    return (
      <Row
        {...row}
        description={
          <>
            Your app may not work until you run <span className="w-code">{migration.command}</span>.
          </>
        }
        label={row.title}
      />
    );
  }
  return (
    <OpeningRow
      {...row}
      description="The new database is empty, so your app may not work yet."
      openLabel="How to run them"
    >
      <LabelledCommand
        command={databaseAddressCommand(migration.database, target)}
        copyLabel="Copy database URL command"
        label="Get the database URL"
      />
      <LabelledCommand
        command={`${migration.variable ?? 'DATABASE_URL'}="<database-url>" ${migration.command}`}
        copyLabel="Copy migration command"
        label="Run migrations with that URL"
      />
    </OpeningRow>
  );
}

/** Secrets the person skipped on the Deploy step, although nothing says the app runs without them. */
export function SkippedSecretsRow({ secrets, target }: { secrets: readonly LeftOutSecret[]; target: StackTarget }) {
  const isOne = secrets.length === 1;
  return (
    <OpeningRow
      description={
        <>
          <CodeNames names={secrets.map(({ variable }) => variable)} /> {isOne ? "isn't" : "aren't"} set, so parts of
          your app may not work.
        </>
      }
      icon={<BiKey size={17} />}
      isNeeded
      openLabel={`How to add ${isOne ? 'it' : 'them'}`}
      title={isOne ? 'Add the secret you skipped' : `Add the ${secrets.length} secrets you skipped`}
    >
      <LabelledCommand
        command={secrets
          .map(({ name }) => secretCommand(name, target.region, target.awsAccount, target.profile))
          .join('\n')}
        copyLabel="Copy command to store the secret"
        label="Save the value in AWS Secrets Manager. The command asks for it."
      />
      <div className="r-secret-lines">
        <p>
          Add this to your app's <span className="w-code">environment</span> in{' '}
          <span className="w-code">{target.configPath}</span>, then deploy again:
        </p>
        {secrets.map(({ name, variable }) => (
          <span className="w-code" key={name}>{`${variable}: $Secret('${name}')`}</span>
        ))}
      </div>
    </OpeningRow>
  );
}

/**
 * Adding Stacktape to the coding agent picked on the Start step. The button runs `stacktape mcp add` for that agent: it
 * registers the Stacktape MCP server in the agent's settings for this user. The row says what that gives; the technical
 * part is in the tooltip. Once added, it has one request to paste into the agent: a tool the MCP server has.
 */
export function CodingAgentRow({
  setup,
  stage,
  isBusy,
  isLocked,
  onConnect
}: {
  setup: NonNullable<WizardState['codingAgentSetup']>;
  stage: string;
  isBusy: boolean;
  isLocked: boolean;
  onConnect: () => void;
}) {
  const { label, status, detail, command } = setup;
  const title = `Add Stacktape to ${label}`;
  const icon = <BiBot size={17} />;
  if (status === 'connected') {
    const request = `Check ${stage} logs for errors from the last hour`;
    return (
      <Row
        action={<CopyIconButton label="Copy the example request" size={32} value={request} />}
        description={`${detail ?? ''} Then try: “${request}”`.trim()}
        icon={icon}
        isDone
        label={title}
        title={`Stacktape added to ${label}`}
      />
    );
  }
  return (
    <Row
      action={
        <Button
          aria-label={status === 'failed' ? undefined : `Add to ${label}`}
          disabled={isLocked}
          isLoading={!isLocked && (isBusy || status === 'running')}
          onClick={onConnect}
          variant="secondary"
        >
          {status === 'failed' ? 'Try again' : 'Add'}
        </Button>
      }
      description={`Then you can ask ${label} to deploy or check your logs.`}
      icon={icon}
      label={title}
      title={
        <>
          {title}
          <InfoTip about={`adding Stacktape to ${label}`} placement="bottom">
            Registers Stacktape's MCP server in your {label} user settings, leaving this repo untouched. Same as{' '}
            <span className="w-code">{command}</span>. {label} only runs tools you allow.
          </InfoTip>
        </>
      }
    >
      {status === 'failed' ? (
        <Alert tone="danger" title={`Couldn't add Stacktape to ${label}`}>
          {/* What to run by hand is left out: it fails on the same settings file. The button above tries again. */}
          {(detail ?? '').split(' To set it up by hand:', 1)[0]}
        </Alert>
      ) : null}
    </Row>
  );
}

/**
 * Everything for the terminal, in the list's last row: the next deploy, and deleting the stack with what that deletes
 * and what it leaves. The only place on the page with either command.
 */
export function CommandsRow({
  state,
  resources,
  target
}: {
  state: WizardState;
  resources: ConfigResources;
  target: StackTarget;
}) {
  const data = dataResources(resources);
  // `stacktape delete` refuses a stack with a protected resource, so what to change comes before the command.
  const protectedNames = deletionProtectedResources(resources, target.stage);
  // The stack's deletion leaves them, the database passwords Stacktape made included.
  const hasSecrets = (state.secrets?.set.length ?? 0) > 0 || JSON.stringify(resources).includes('$Secret(');
  return (
    <OpeningRow
      description="Deploy again or delete this stack."
      icon={<BiTerminal size={17} />}
      openLabel="Show commands"
      title="Terminal commands"
    >
      <LabelledCommand
        command={nextDeployCommand(state)}
        copyLabel="Copy deploy command"
        label="Deploy after you change your code"
      />
      <LabelledCommand
        command={stackCommand('delete', target)}
        copyLabel="Copy delete command"
        label="Delete the stack"
      >
        This deletes every AWS resource in the stack.{' '}
        {data.length > 0 && (
          <>
            <strong>
              All data in <CodeNames names={data} /> is deleted too, with no backup.
            </strong>{' '}
          </>
        )}
        Your local code isn't touched.
        {hasSecrets && (
          <>
            {' '}
            Saved secrets stay and cost $0.40/month each until you run{' '}
            <span className="w-code">
              {cli('secret delete <name>')} <span className="whitespace-nowrap">--region {target.region}</span>
            </span>
            .
          </>
        )}
        {protectedNames.length > 0 && (
          <>
            {' '}
            Deletion protection is on for <CodeNames names={protectedNames} />, so first set{' '}
            <span className="w-code">deletionProtection: false</span> on {protectedNames.length === 1 ? 'it' : 'them'}{' '}
            in <span className="w-code">{target.configPath}</span> and deploy.
          </>
        )}
      </LabelledCommand>
    </OpeningRow>
  );
}
