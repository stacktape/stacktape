import { generatedSecrets } from '@stacktape/config-inference/compose/required-secrets';
import { BiKey } from 'react-icons/bi';
import { AnimatedPrice } from '../components/AnimatedPrice';
import { SecretsList } from '../components/SecretsList';
import { useSecretDrafts, type LoadEnvironment } from '../secret-drafts';
import {
  leftOutSecrets,
  planSecrets,
  secretsSummary,
  shortPath,
  type LeftOutSecret,
  type SecretEntry
} from '../secrets-model';
import type { WizardState } from '../session';
import type { ResourceStory } from '../workspace/resource-story';
import { SECRET_MONTHLY, secretsDetail, storedSecretsOf, type Estimate } from './review-costs';
import { OpeningLine } from './ReviewBill';
import './review-secrets.css';

type Resources = Record<string, { type: string; properties: Record<string, unknown> }>;

const STORE = 'AWS Secrets Manager in your account';
const PRICE_EACH = `($${SECRET_MONTHLY.toFixed(2)}/month each)`;

const NOTHING: ReadonlySet<string> = new Set();
const NO_VALUES: ReadonlyMap<string, string> = new Map();

/** What the closed line says about the values, once the environment file was read: a blank until then. */
const summaryOnceRead = ({
  isEnvironmentRead,
  ...summary
}: Parameters<typeof secretsSummary>[0] & { isEnvironmentRead: boolean }) =>
  !isEnvironmentRead && summary.entries.length > 0 ? ' ' : secretsSummary(summary);

/** The sentence at the top of the opened line: where the values come from and where they go. */
const aboutSecrets = ({
  isDeployed,
  asksForOpen,
  isSavedByUser,
  needsNothing
}: {
  isDeployed: boolean;
  /** Values are asked for here and some are still empty. */
  asksForOpen: boolean;
  isSavedByUser: boolean;
  /** The CLI saves them, or there is nothing to enter. */
  needsNothing: boolean;
}) =>
  isDeployed
    ? `Saved in ${STORE} ${PRICE_EACH}.`
    : asksForOpen
      ? `Enter them here or on the Deploy step. They're saved in ${STORE} only when you deploy ${PRICE_EACH}.`
      : isSavedByUser
        ? `You marked yours as already in AWS. The rest are saved in ${STORE} when you deploy ${PRICE_EACH}.`
        : needsNothing
          ? `You don't need to enter anything. They're saved in ${STORE} when you deploy ${PRICE_EACH}.`
          : `The Deploy step has the commands that create them. They are stored in ${STORE} ${PRICE_EACH}.`;

/**
 * The stored secrets on Review: a line like a resource's, which opens to each secret, what reads it and where its value
 * comes from. The values typed here are the ones Deploy shows (`useSecretDrafts`), and nothing is saved from here. An
 * empty one holds nothing up: Deploy asks for it.
 */
export function ReviewSecrets({
  state,
  resources,
  stories,
  estimate,
  isOpen,
  isLocked,
  filename,
  onToggle,
  onLoadEnvironment,
  buttonRef
}: {
  state: WizardState;
  resources: Resources;
  stories: Readonly<Record<string, ResourceStory>>;
  estimate: Estimate | undefined;
  isOpen: boolean;
  isLocked: boolean;
  filename: string;
  onToggle: () => void;
  onLoadEnvironment: LoadEnvironment;
  buttonRef: (element: HTMLButtonElement | null) => void;
}) {
  const { entries, groups } = planSecrets(state, resources);
  const inAws = new Set(state.secrets?.set ?? []);
  const canSave = state.secrets !== undefined;
  const isSavedByUser = state.secrets?.confirmed === true;
  const { drafts, setDrafts, environmentFile, isEnvironmentRead, open, filled } = useSecretDrafts({
    project: state.projectName,
    entries,
    inAws,
    canSave,
    isLookingUp: state.secrets?.lookup === 'checking',
    onLoadEnvironment
  });
  const count = storedSecretsOf(state).length;
  if (count === 0) return null;

  const titleOf = (resourceName: string) => stories[resourceName]?.plainName ?? resourceName;
  const readers = new Map(
    groups.flatMap((group) =>
      group.resourceName === '' ? [] : group.entries.map((entry) => [entry.name, titleOf(group.resourceName)] as const)
    )
  );
  const passwords = Object.entries(resources).flatMap(([name, resource]) =>
    generatedSecrets({ [name]: resource }).map((secret) => ({ secret, owner: titleOf(name) }))
  );
  const leftOut = leftOutSecrets(state).filter((secret) => !entries.some((entry) => entry.name === secret.name));
  const asksForValues = canSave && !isSavedByUser && entries.length > 0;
  const isDeployed = state.deployment?.status === 'succeeded';
  const about = aboutSecrets({
    isDeployed,
    asksForOpen: asksForValues && open.length > 0,
    isSavedByUser,
    needsNothing: canSave || entries.length === 0
  });
  const price = estimate?.secrets?.text;

  return (
    <OpeningLine
      buttonRef={buttonRef}
      detail={
        !canSave || isSavedByUser
          ? secretsDetail({ count, generated: passwords.length })
          : summaryOnceRead({ entries, drafts, inAws, passwords: passwords.length, environmentFile, isEnvironmentRead })
      }
      icon={
        <span aria-hidden className="rv-tile rv-tile--plain">
          <BiKey size={18} />
        </span>
      }
      isOpen={isOpen}
      onToggle={onToggle}
      price={
        price !== undefined && (
          <span className="rv-price">
            <AnimatedPrice text={price.replace('/mo', ' /mo')} />
          </span>
        )
      }
      title={
        <strong>
          {count} {count === 1 ? 'secret' : 'secrets'}
        </strong>
      }
    >
      <div className="rv-resource rv-secrets">
        <p className="rv-secrets-about">{about}</p>
        {asksForValues && (
          <SecretsList
            canLeaveOut={false}
            drafts={drafts}
            emptyText="Enter a value"
            environmentFile={environmentFile}
            failures={{}}
            filename={filename}
            filled={filled}
            inAws={inAws}
            isLocked={isLocked}
            leftOut={[]}
            onDraft={(name, draft) => setDrafts((current) => ({ ...current, [name]: draft }))}
            onLeaveOut={() => undefined}
            onReplace={() => undefined}
            open={open}
            pendingName={undefined}
            readCommand=""
            readers={readers}
            replacing={NOTHING}
            savedHere={NO_VALUES}
            showMissing={false}
          />
        )}
        <ul className="w-secret-list rv-secrets-rest">
          {!asksForValues &&
            entries.map((entry) => (
              <QuietSecret key={entry.name} name={entry.variable} text={plainParts(readers.get(entry.name), entry)} />
            ))}
          {passwords.map(({ secret, owner }) => (
            <QuietSecret
              key={secret}
              name={secret}
              text={
                inAws.has(secret)
                  ? `${owner} password, saved in AWS.`
                  : isDeployed
                    ? `${owner} password, generated by Stacktape.`
                    : `${owner} password. Stacktape generates it when you deploy.`
              }
            />
          ))}
          {leftOut.map((secret) => (
            <QuietSecret key={secret.name} name={secret.variable} text={waitingText(secret)} />
          ))}
        </ul>
      </div>
    </OpeningLine>
  );
}

const plainParts = (reader: string | undefined, entry: SecretEntry): string =>
  [
    ...(reader === undefined ? [] : [`Read by ${reader}`]),
    ...(entry.source === undefined ? [] : [shortPath(entry.source.file, entry.source.line)])
  ].join(' · ');

const waitingText = ({ reason }: LeftOutSecret): string =>
  reason === undefined ? 'Skipped. You can add it back on the Deploy step.' : `Can wait. ${reason}`;

/** A secret with nothing to fill in here. */
function QuietSecret({ name, text }: { name: string; text: string }) {
  return (
    <li className="w-secret rv-secret-quiet">
      <div className="w-secret-label">
        <span className="w-secret-name">{name}</span>
        <span className="w-secret-source">{text}</span>
      </div>
    </li>
  );
}
