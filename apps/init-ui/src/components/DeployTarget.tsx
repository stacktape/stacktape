import { Select, type SelectOption } from '@stacktape/ui-react/select';
import { useState, type ReactNode } from 'react';
import { FaAws } from 'react-icons/fa';
import type { WizardAwsProfile, WizardState } from '../session';
import { cleanStage, FIELD } from '../steps/deploy/deploy-readiness';
import { Expand } from './Expand';
import { Field } from './Field';
import { InfoTip } from './InfoTip';
import { RegionPicker } from './RegionPicker';
import { groupedAccount } from './TargetFacts';

type Identity = NonNullable<WizardState['awsIdentity']>;

const KIND_WORDS: Record<WizardAwsProfile['kind'], string> = {
  sso: 'SSO sign-in',
  login: 'Browser sign-in',
  keys: 'Access key',
  role: 'Assumed role',
  other: 'AWS profile'
};

/**
 * Who the credentials sign in as, the way the AWS console's account menu says it: "IAM user dev", or for an SSO login
 * the person and their permission set, "dev@acme.io · AdministratorAccess".
 */
export const principalWords = (arn: string): string => {
  const resource = arn.split(':').slice(5).join(':');
  if (resource === 'root') return 'root user';
  const user = /^user\/(?:.*\/)?([^/]+)$/.exec(resource)?.[1];
  if (user !== undefined) return `IAM user ${user}`;
  const assumed = /^assumed-role\/([^/]+)\/(.+)$/.exec(resource);
  if (assumed !== null) {
    const [, role, session] = assumed;
    const permissionSet = /^AWSReservedSSO_(.+)_[0-9a-f]+$/.exec(role!)?.[1];
    return permissionSet === undefined ? `${session} (role ${role})` : `${session} · ${permissionSet}`;
  }
  return resource || arn;
};

/** Option values of accounts connected to Stacktape, apart from the profile names. */
const CONNECTED = 'stacktape:';

/** An account connected to Stacktape: its name there, then its ID. */
function ConnectedValue({ name, accountId }: { name: string; accountId: string }) {
  return (
    <span className="w-acct">
      <span className="w-acct-name">{name}</span>
      <span className="w-acct-id">{groupedAccount(accountId)}</span>
    </span>
  );
}

/** The account as a person recognises it: its alias, then its ID; or the ID alone. */
function AccountValue({ profile, identity }: { profile: string | undefined; identity: Identity | undefined }) {
  const checking = identity === undefined;
  if (identity?.available === true && identity.connectedAccount !== undefined) {
    return <ConnectedValue accountId={identity.accountId} name={identity.connectedAccount} />;
  }
  return (
    <span className="w-acct">
      {profile !== undefined && <span className="w-acct-profile">{profile}</span>}
      {checking ? (
        <span className="w-acct-id">Checking account…</span>
      ) : identity.available ? (
        <>
          <span className={`w-acct-name${identity.accountAlias === undefined ? ' is-id' : ''}`}>
            {identity.accountAlias ?? groupedAccount(identity.accountId)}
          </span>
          {identity.accountAlias !== undefined && (
            <span className="w-acct-id">{groupedAccount(identity.accountId)}</span>
          )}
        </>
      ) : (
        <span className="w-acct-id is-problem">
          {identity.reason === 'no-credentials'
            ? 'No credentials'
            : /expired/i.test(identity.detail)
              ? 'Session expired'
              : 'Rejected by AWS'}
        </span>
      )}
    </span>
  );
}

/**
 * Where a deploy goes, as three controls that are always there: the AWS account (picked by its profile on this
 * machine, or by its name in the Stacktape organization), the region and the stage. The account shows what people know
 * it by (the profile name, the account's alias), with the ID beside it and who the credentials sign in as under it.
 * Under the three, what stops a deploy there.
 */
export function DeployTarget({
  state,
  identity,
  region,
  stage,
  isLocked,
  isSwitching,
  onProfile,
  onConnectedAccount,
  onRegion,
  onStageChange,
  onEditFile,
  anotherLogin,
  showRegionAndStage,
  stageProblem,
  stackLine
}: {
  state: WizardState;
  identity: Identity | undefined;
  region: string;
  stage: string;
  isLocked: boolean;
  /** A profile or a connected account was just picked and is being checked. */
  isSwitching: boolean;
  onProfile: (profile: string) => void;
  /** Deploys to an account connected to Stacktape, by its name there. */
  onConnectedAccount: (name: string) => void;
  onRegion: (region: string) => void;
  onStageChange: (stage: string) => void;
  /** Opens the file, when a change to the region cannot be written into the user's own edits. */
  onEditFile: () => void;
  /** The ways to add another AWS login from the page, under "Use another account". */
  anotherLogin: ReactNode;
  /** False while there are no working credentials: the page asks for those first. */
  showRegionAndStage: boolean;
  /** Why this stage name cannot be deployed to. */
  stageProblem: ReactNode;
  /** What stops a deploy there. */
  stackLine: ReactNode;
}) {
  /** Something typed into the stage was changed or dropped, so the page says which characters work. */
  const [showStageRule, setShowStageRule] = useState(false);
  const [showAnother, setShowAnother] = useState(false);
  const profiles = state.awsProfiles?.available ?? [];
  const connected = state.awsConnectedAccounts;
  /** The connected account in use, or the one just picked. */
  const through = identity?.available === true ? identity.connectedAccount : connected?.selected;
  const current = through === undefined ? (state.awsProfiles?.selected ?? identity?.profile) : `${CONNECTED}${through}`;
  // Another account that was signed in to is the one in use now: the ways to add one fold away again.
  const [shownFor, setShownFor] = useState(current);
  if (shownFor !== current) {
    setShownFor(current);
    setShowAnother(false);
  }
  const refused = state.configEdit?.refused;
  const profileOptions: Array<SelectOption<string>> = profiles.map((profile) => {
    const isCurrent = profile.name === current;
    const known = isCurrent && identity?.available === true ? identity : undefined;
    return {
      value: profile.name,
      label: profile.name,
      searchText: profile.name,
      // The one in use names its account; the others say how they sign in and where, until one is picked.
      description: [
        known === undefined ? undefined : (known.accountAlias ?? groupedAccount(known.accountId)),
        known?.accountAlias === undefined ? undefined : groupedAccount(known.accountId),
        KIND_WORDS[profile.kind],
        known === undefined ? profile.region : undefined,
        isCurrent && identity?.available === false && identity.reason === 'rejected' ? 'rejected by AWS' : undefined
      ]
        .filter(Boolean)
        .join(' · '),
      valueLabel: <AccountValue identity={isCurrent && !isSwitching ? identity : undefined} profile={profile.name} />
    };
  });
  const options: Array<SelectOption<string>> = [
    ...(connected?.available ?? []).map((account) => ({
      value: `${CONNECTED}${account.name}`,
      label: account.name,
      searchText: `${account.name} ${account.accountId}`,
      description: `${groupedAccount(account.accountId)} · Connected to Stacktape`,
      valueLabel: <ConnectedValue accountId={account.accountId} name={account.name} />
    })),
    ...profileOptions
  ];
  const selected = options.find((option) => option.value === current) ?? null;
  // One choice needs no list, unless it is not the one in use.
  const hasChoice = selected === null ? connected !== undefined : options.length > 1;
  const organization = state.stacktapeAccount?.organization ?? 'your organization';
  // Who the deploy acts as: the IAM principal of this machine's credentials, or the connection to Stacktape.
  const actsAs =
    identity?.available !== true
      ? undefined
      : identity.connectedAccount !== undefined
        ? `Connected to ${organization} in Stacktape`
        : identity.arn === undefined
          ? undefined
          : `Signed in as ${principalWords(identity.arn)}`;
  // Several connected accounts and none picked yet: another one can be added here too.
  const isUndecided = identity?.available === false && identity.reason === 'choose-account';

  const accountHelp = (
    <InfoTip about="the AWS account" size="small">
      {through !== undefined ? (
        `This AWS account is connected to Stacktape (${organization}), so the CLI gets short-lived credentials through Stacktape without a local AWS sign-in.`
      ) : (
        <>
          {connected === undefined
            ? 'Your AWS profile picks which account gets the stack and the AWS bill. Profiles come from '
            : 'This account gets the stack and the AWS bill. Accounts connected to Stacktape need no AWS credentials on this computer. AWS profiles come from '}
          <span className="w-code">~/.aws/config</span> and <span className="w-code">~/.aws/credentials</span>.
        </>
      )}
    </InfoTip>
  );
  const another = (
    <button
      aria-controls="deploy-another-account"
      aria-expanded={showAnother}
      className="w-link"
      onClick={() => setShowAnother(!showAnother)}
      type="button"
    >
      Use another account
    </button>
  );

  return (
    <div className="w-target">
      <div className="w-target-row">
        <span className="w-target-label" id="deploy-account-label">
          AWS account
          {accountHelp}
        </span>
        <div className="w-target-control">
          {hasChoice ? (
            <div data-testid="aws-target-switch" id={FIELD.account}>
              <Select<string>
                disabled={isLocked}
                hideLabel
                label="AWS account"
                leading={<FaAws aria-hidden className="w-acct-logo" size={18} />}
                loading={isSwitching}
                name="aws-profile"
                onChange={(picked) => {
                  if (picked !== null && !Array.isArray(picked)) {
                    const value = (picked as SelectOption<string>).value;
                    if (value === current) return;
                    if (value.startsWith(CONNECTED)) onConnectedAccount(value.slice(CONNECTED.length));
                    else onProfile(value);
                  }
                }}
                options={options}
                placeholder="Choose an account"
                reserveMessageSpace={false}
                value={selected}
              />
            </div>
          ) : (
            <div className="w-target-static">
              <FaAws aria-hidden className="w-acct-logo" size={18} />
              <AccountValue identity={identity} profile={identity?.profile} />
            </div>
          )}
          {isSwitching ? (
            // The line keeps its place while the account is checked.
            <p aria-hidden className="w-target-hint">
              &nbsp;
            </p>
          ) : undefined}
          {actsAs !== undefined && !isSwitching && identity?.available === true && (
            <p className="w-target-hint">
              {/* On a phone the control has room for the profile and the alias only; the ID moves here. */}
              {(identity.accountAlias ?? identity.connectedAccount) !== undefined && (
                <span className="w-target-hint-id">Account {groupedAccount(identity.accountId)} · </span>
              )}
              {actsAs}
              <span aria-hidden className="w-target-hint-dot">
                {' · '}
              </span>
              {another}
            </p>
          )}
          {isUndecided && !isSwitching && <p className="w-target-hint">{another}</p>}
          {(actsAs !== undefined || isUndecided) && (
            <Expand id="deploy-another-account" isOpen={showAnother && !isSwitching}>
              <div className="w-target-another">{anotherLogin}</div>
            </Expand>
          )}
        </div>
      </div>
      {showRegionAndStage && (
        <>
          <div className="w-target-row">
            <span className="w-target-label">Region</span>
            <div className="w-target-control">
              <div className="w-target-region">
                <RegionPicker isDisabled={isLocked} onChange={onRegion} value={region} />
              </div>
              {refused !== undefined && (
                <p className="w-target-hint">
                  {refused}{' '}
                  <button className="w-link" onClick={onEditFile} type="button">
                    Edit the file
                  </button>
                </p>
              )}
            </div>
          </div>
          <div className="w-target-row">
            <span className="w-target-label">
              Stage
              <InfoTip about="stages" size="small">
                Each stage is a separate copy of your app, such as dev or production, with its own resources and AWS
                bill. The stack is named after your project and stage.
              </InfoTip>
            </span>
            <div className="w-target-control">
              <Field
                aria-label="Stage"
                disabled={isLocked}
                id={FIELD.stage}
                onChange={(event) => {
                  const cleaned = cleanStage(event.target.value);
                  setShowStageRule(cleaned.isChanged);
                  onStageChange(cleaned.stage);
                }}
                reserveMessageSpace={false}
                rootClassName={`w-target-stage${stageProblem === undefined ? '' : ' is-wrong'}`}
                value={stage}
                {...(stageProblem !== undefined
                  ? { message: stageProblem, messageTone: 'error' as const }
                  : showStageRule
                    ? { message: 'Use up to 12 lowercase letters, numbers, or dashes.' }
                    : {})}
              />
            </div>
          </div>
        </>
      )}
      {stackLine}
    </div>
  );
}
