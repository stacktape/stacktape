import { isProductionStageName } from '@stacktape/console-api/stages';
import { Badge } from '@stacktape/ui-react/badge';
import { ResourceIcon } from '@stacktape/ui-react/resource-icon';
import type { ReactNode } from 'react';
import type { ConfigResources } from '../config-resources';
import { deletionProtectedResources } from '../deploy-commands';
import { partName } from '../part-names';
import type { WizardState } from '../session';
import { addUp } from '../steps/deploy/deploy-readiness';
import { splitMonthly } from '../steps/review-model';
import { fixedPriceLabel } from '../workspace/resource-story';
import { groupedAccount } from './TargetFacts';

/** What people open and call first, then what runs behind it, then where data lives, then the rest. */
const RANK: Readonly<Record<string, number>> = {
  'hosting-bucket': 0,
  'web-service': 1,
  'http-api-gateway': 1,
  function: 2,
  'private-service': 2,
  'worker-service': 2,
  'multi-container-workload': 2,
  'batch-job': 2,
  'relational-database': 3,
  'mongo-db-atlas-cluster': 3,
  'dynamo-db-table': 3,
  'redis-cluster': 4,
  'upstash-redis': 4,
  bucket: 4
};
const rankOf = (type: string) => RANK[type] ?? (type.endsWith('-web') ? 0 : 5);

/** A resource's monthly price as the summary prints it: "$28/mo", "Usage", or nothing while it is unknown. */
const priceWords = (price: string | undefined): string | undefined => {
  if (price === undefined) return undefined;
  if (price === 'pay-per-use') return 'Usage';
  return price.startsWith('$') ? fixedPriceLabel(price) : undefined;
};

/**
 * The monthly amounts in whole dollars, so the rows add up to the total under them. Amounts under $10 are printed
 * with their cents, so they stay as they are.
 */
const roundedPrices = (price: NonNullable<WizardState['composition']>['price']): Record<string, number> => {
  if (price?.flatMonthly === undefined || price.resourceFlat === undefined || price.flatMonthly < 10) return {};
  const amounts = Object.entries(price.resourceFlat);
  const small = amounts.filter(([, amount]) => amount < 10).reduce((sum, [, amount]) => sum + amount, 0);
  const rest = amounts.reduce((sum, [, amount]) => sum + amount, 0);
  // Something in the total is in no row (a charge of the whole stack): the rows cannot add up to it.
  if (Math.abs(rest - price.flatMonthly) > 1) return {};
  return addUp(Object.fromEntries(amounts.filter(([, amount]) => amount >= 10)), price.flatMonthly - small);
};

const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** Whether the database takes connections from the internet, which is Stacktape's default. */
const isPublicDatabase = (resource: ConfigResources[string]): boolean => {
  if (resource.type !== 'relational-database') return false;
  const { accessibility } = (resource.properties ?? {}) as { accessibility?: { accessibilityMode?: unknown } };
  return (accessibility?.accessibilityMode ?? 'internet') === 'internet';
};

/**
 * What the Deploy click commits to, as a short receipt: where (account, region, the stack), the parts it creates with
 * what each costs, the monthly total, and how long it takes. `action` is the Deploy button when the summary carries it.
 */
export function DeploySummary({
  state,
  resources,
  region,
  stage,
  stackName,
  isUpdate,
  estimate,
  notice,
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
  estimate: string;
  /** Right above the action: what an update changes. */
  notice?: ReactNode;
  action?: ReactNode;
  /** Under the action: what is still missing, or what the click does. */
  footnote?: ReactNode;
}) {
  const identity = state.awsIdentity?.available === true ? state.awsIdentity : undefined;
  const services = (state.facts?.services ?? []) as ReadonlyArray<{
    name: string;
    framework?: string;
    language?: string;
  }>;
  const price = state.composition?.price;
  const monthly = price === undefined ? undefined : splitMonthly(price.monthly);
  const rounded = roundedPrices(price);
  const parts = Object.entries(resources).toSorted(([, left], [, right]) => rankOf(left.type) - rankOf(right.type));
  const account = identity === undefined ? undefined : (identity.accountAlias ?? groupedAccount(identity.accountId));
  const isProduction = isProductionStageName(stage);
  const isProtected = isProduction && deletionProtectedResources(resources, stage).length > 0;
  const organization = state.stacktapeAccount?.signedIn === true ? state.stacktapeAccount.organization : undefined;
  const isUnpriced = state.composition?.priceUnavailable === true;

  return (
    <section aria-label="Deploy summary" className="w-summary">
      <header className="w-summary-head">
        <p className="w-summary-eyebrow">{isUpdate ? 'Deploy updates' : 'Deploy creates'}</p>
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
              ? 'Checking the AWS account…'
              : 'No working AWS login yet'}
          <span aria-hidden> · </span>
          {region}
        </p>
      </header>

      <ul className="w-summary-parts">
        {parts.map(([name, resource]) => {
          const cost = rounded[name] === undefined ? priceWords(price?.byResource[name]) : `$${rounded[name]}/mo`;
          const details = [
            partName(name, resource, services),
            ...(isPublicDatabase(resource) ? ['public address'] : []),
            ...(resource.properties?.releaseCommand === undefined ? [] : ['runs the migrations first'])
          ];
          return (
            <li key={name}>
              <ResourceIcon resourceType={resource.type} size={20} />
              <span className="w-summary-part">
                <span className="w-summary-part-name">{name}</span>
                <span className="w-summary-part-kind">{sentence(details.join(' · '))}</span>
              </span>
              <span className={`w-summary-part-price${cost === 'Usage' ? ' is-usage' : ''}`}>{cost ?? ''}</span>
            </li>
          );
        })}
      </ul>

      <dl className="w-summary-totals">
        <div>
          <dt>Estimated</dt>
          <dd>
            {monthly?.amount === undefined ? (
              <span className="w-summary-pending">{isUnpriced ? 'Could not be estimated' : 'Pricing…'}</span>
            ) : (
              <>
                <strong>{monthly.amount}</strong>/month{monthly.usage ? ' + usage' : ''}
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>Takes about</dt>
          <dd>{estimate}</dd>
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
      </dl>

      {notice !== undefined && <div className="w-summary-notice">{notice}</div>}
      {action !== undefined && <div className="w-summary-action">{action}</div>}
      {footnote !== undefined && <div className="w-summary-foot">{footnote}</div>}
    </section>
  );
}
