import { settingsForResource } from '@stacktape/config-inference/compose/resource-settings';
import { isProductionStageName } from '@stacktape/console-api/stages';
import { Badge } from '@stacktape/ui-react/badge';
import { ResourceShape } from '@stacktape/ui-react/resource-shape';
import type { ReactNode } from 'react';
import { BiNetworkChart, BiKey } from 'react-icons/bi';
import type { ConfigResources } from '../config-resources';
import { deletionProtectedResources } from '../deploy-commands';
import { resourceOrder } from '../part-names';
import type { WizardState } from '../session';
import { organizationLabel } from '../sign-in';
import { fileSleepOf, sleepOffReason } from '../stage-sleep';
import { billOrder, estimateOf, resourcePrice, secretsDetail } from '../steps/review-costs';
import { resourceFacts, resourceTitle } from '../steps/review-model';
import { storiesOf } from '../workspace/resource-story';
import { InfoTip } from './InfoTip';
import { groupedAccount } from './TargetFacts';

/** Behind the help mark beside "Price unavailable": the estimate failed, which the deploy does not depend on. */
export const NO_PRICE_HELP =
  "Couldn't estimate the cost right now. You can still deploy, but AWS will bill you for these resources.";

/**
 * What the Deploy click commits to, as a short receipt: where (account, region, the stack), the parts it creates with
 * what each costs, the monthly total, and how long it takes. The parts, their names and their prices are the ones
 * Review lists. `action` is the Deploy button when the summary carries it.
 */
export function DeploySummary({
  state,
  resources,
  region,
  stage,
  stackName,
  isUpdate,
  duration,
  notice,
  connection,
  action,
  footnote
}: {
  state: WizardState;
  resources: ConfigResources;
  region: string;
  stage: string;
  stackName: string;
  isUpdate: boolean;
  /** "10–15 min". */
  duration: string;
  /** Right above the action: what an update changes. */
  notice?: ReactNode;
  /**
   * Signed in, with the AWS account not connected to the organization: whether the deploy connects it first, and the
   * switch for this deploy.
   */
  connection?: { isOn: boolean; isLocked: boolean; onToggle: () => void };
  action?: ReactNode;
  /** Under the action: what is still missing, or what the click does. */
  footnote?: ReactNode;
}) {
  const identity = state.awsIdentity?.available === true ? state.awsIdentity : undefined;
  const price = state.composition?.price;
  // In the order of Review's bill: dearest first.
  const parts = billOrder(
    resourceOrder(resources).map(([name]) => name),
    (name) => price?.resourceFlat?.[name],
    []
  ).order.map((name) => [name, resources[name]!] as const);
  const estimate = estimateOf(
    state,
    parts.map(([name]) => name)
  );
  const stories = storiesOf(state, resources);
  const context = { engineVersions: state.engineVersions ?? {} };
  const account =
    identity === undefined
      ? undefined
      : (identity.connectedAccount ?? identity.accountAlias ?? groupedAccount(identity.accountId));
  const isProduction = isProductionStageName(stage);
  const isProtected = isProduction && deletionProtectedResources(resources, stage).length > 0;
  const sleep = fileSleepOf(state);
  // An empty field is a stage still to be named, not one that counts as production.
  const sleepOff = sleep === undefined || stage === '' ? undefined : sleepOffReason(sleep, stage);
  // A deploy to an AWS account that is not connected is not in the Console.
  const organization =
    state.stacktapeAccount?.signedIn === true && state.stacktapeAccount.deploysThroughConsole !== false
      ? state.stacktapeAccount.organization
      : undefined;

  return (
    <section aria-label="Deploy summary" className="w-summary">
      <header className="w-summary-head">
        <p className="w-summary-eyebrow">{isUpdate ? 'Deploy will update' : 'Deploy will create'}</p>
        <p className="w-summary-stack">
          {stackName}
          {isProduction && (
            <Badge size="small" tone="brand">
              Production
            </Badge>
          )}
        </p>
        <p className="w-summary-where">
          {account !== undefined
            ? account
            : state.awsIdentity === undefined
              ? 'Checking AWS account…'
              : state.awsIdentity.available === false && state.awsIdentity.reason === 'choose-account'
                ? 'No AWS account chosen'
                : 'No valid AWS profile'}
          <span aria-hidden> · </span>
          {region}
        </p>
      </header>

      <ul className="w-summary-parts">
        {parts.map(([name, resource]) => {
          const cost = resourcePrice(price, name);
          return (
            <li key={name}>
              <ResourceShape resourceType={resource.type} size={24} />
              <span className="w-summary-part">
                <span className="w-summary-part-name">{stories[name]?.plainName ?? resourceTitle(resource)}</span>
                <span className="w-summary-part-kind">
                  {resourceFacts(resource, settingsForResource(resource, context))}
                </span>
              </span>
              <span className={`w-summary-part-price${cost?.amount === undefined ? ' is-usage' : ''}`}>
                {cost?.text ?? ''}
              </span>
            </li>
          );
        })}
        {estimate?.secrets !== undefined && (
          <li>
            <BiKey aria-hidden className="w-summary-key" size={18} />
            <span className="w-summary-part">
              <span className="w-summary-part-name">
                {estimate.secrets.count} {estimate.secrets.count === 1 ? 'secret' : 'secrets'}
              </span>
              <span className="w-summary-part-kind">{secretsDetail(estimate.secrets)}</span>
            </span>
            <span className="w-summary-part-price">{estimate.secrets.text}</span>
          </li>
        )}
        {/* What the whole stack shares: part of the total, so a row like the others, as on Review. */}
        {estimate?.shared.map((part) => (
          <li key={part.key}>
            <BiNetworkChart aria-hidden className="w-summary-key" size={18} />
            <span className="w-summary-part">
              <span className="w-summary-part-name">{part.label}</span>
              <span className="w-summary-part-kind">{part.detail}</span>
            </span>
            <span className="w-summary-part-price">{part.text}</span>
          </li>
        ))}
      </ul>

      <dl className="w-summary-totals">
        <div>
          <dt>Estimated cost</dt>
          <dd>
            {estimate === undefined ? (
              <span className="w-summary-pending">
                {state.composition?.priceUnavailable === true ? (
                  <>
                    Unavailable
                    <InfoTip about="the cost estimate" size="small">
                      {NO_PRICE_HELP}
                    </InfoTip>
                  </>
                ) : (
                  'Calculating…'
                )}
              </span>
            ) : (
              <>
                <strong>{estimate.totalText}</strong>/month{estimate.usage ? ' + usage' : ''}
              </>
            )}
          </dd>
        </div>
        {sleep !== undefined && (sleepOff !== undefined || estimate?.asleepText !== undefined) && (
          <div>
            <dt>{sleep.idleMinutes === undefined ? 'Sleep' : 'Sleep when unused'}</dt>
            {sleepOff === undefined ? (
              <dd>{estimate?.asleepText}/month asleep</dd>
            ) : (
              <dd>
                Off for this stage
                <InfoTip about="sleep" placement="bottom-end" size="small">
                  Stage <code className="w-code">{stage}</code> counts as production because {sleepOff.because}.
                  Stacktape never puts production stages to sleep.
                  {sleepOff.canBeOverridden && (
                    <>
                      {' '}
                      If this isn't a production stage, set{' '}
                      <span className="w-code">stackConfig.stageType: non-production</span> in your config.
                    </>
                  )}
                </InfoTip>
              </dd>
            )}
          </div>
        )}
        <div>
          <dt>Usually takes</dt>
          <dd>{duration}</dd>
        </div>
        {isProtected && (
          <div>
            <dt>Protected</dt>
            <dd>From deletion</dd>
          </div>
        )}
        {organization !== undefined && (
          <div>
            <dt>In the Console</dt>
            <dd>{organization}</dd>
          </div>
        )}
        {connection !== undefined && identity !== undefined && (
          <div className="w-summary-connect">
            <dt>
              Stacktape Console{' '}
              <InfoTip about="connecting the AWS account" placement="bottom-end" size="small">
                Adds one IAM role to AWS account {groupedAccount(identity.accountId)} through a small CloudFormation
                stack in eu-west-1, connecting every Stacktape stack in this account to the Stacktape Console
                {state.stacktapeAccount?.organization === undefined
                  ? ''
                  : ` (${organizationLabel(state.stacktapeAccount.organization)})`}{' '}
                for logs, metrics, costs, deploy history, and Git-push deploys. Delete that stack in AWS to remove
                Stacktape's access.
              </InfoTip>
            </dt>
            <dd>
              {connection.isOn ? `Connects ${account}` : "Won't connect"}
              <button
                className="w-link w-small"
                disabled={connection.isLocked}
                onClick={connection.onToggle}
                type="button"
              >
                {connection.isOn ? "Don't connect" : 'Connect'}
              </button>
            </dd>
          </div>
        )}
      </dl>

      {notice !== undefined && <div className="w-summary-notice">{notice}</div>}
      {action !== undefined && <div className="w-summary-action">{action}</div>}
      {footnote !== undefined && <div className="w-summary-foot">{footnote}</div>}
    </section>
  );
}
