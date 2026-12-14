import { Button } from '@stacktape/ui-react/button';
import { Select, type SelectOption } from '@stacktape/ui-react/select';
import { Spinner } from '@stacktape/ui-react/spinner';
import { TextField } from '@stacktape/ui-react/text-field';
import { useState } from 'react';
import { BiLinkExternal } from 'react-icons/bi';
import { REGIONS, regionLabel } from '../../components/RegionPicker';
import { groupedAccount } from '../../components/TargetFacts';
import type { AwsSsoRequest, WizardState } from '../../session';
import { ssoStartUrlProblem } from './aws-login';

type Sso = NonNullable<WizardState['awsSso']>;

/** What went wrong that no field is about, above the form's button. */
function Problem({ text }: { text: string | undefined }) {
  return text === undefined ? null : (
    <p className="w-error-text" role="alert">
      {text}
    </p>
  );
}

/**
 * Signing in through a company's IAM Identity Center without a terminal: the portal URL and its region, a sign-in in the
 * browser, then the account and the role. The profile is saved on this machine and the AWS check runs again.
 */
export function CompanySignIn({
  state,
  busy,
  isLocked,
  failure,
  onAwsSso
}: {
  state: WizardState;
  busy: string | undefined;
  isLocked: boolean;
  /** Why the last request was refused before it reached AWS. */
  failure: string | undefined;
  onAwsSso: (request: AwsSsoRequest) => void;
}) {
  const sso = state.awsSso;
  if ((sso?.step === 'choosing' || sso?.step === 'saving') && sso.accounts !== undefined) {
    return <Choose accounts={sso.accounts} busy={busy} isLocked={isLocked} onAwsSso={onAwsSso} sso={sso} />;
  }
  return <StartForm busy={busy} failure={failure} isLocked={isLocked} onAwsSso={onAwsSso} sso={sso} />;
}

function StartForm({
  sso,
  busy,
  isLocked,
  failure,
  onAwsSso
}: {
  sso: Sso | undefined;
  busy: string | undefined;
  isLocked: boolean;
  failure: string | undefined;
  onAwsSso: (request: AwsSsoRequest) => void;
}) {
  const [startUrl, setStartUrl] = useState(sso?.startUrl ?? '');
  const [region, setRegion] = useState(sso?.region ?? 'us-east-1');
  /** What the page found wrong before sending; what AWS said stands until something is typed. */
  const [typedProblem, setTypedProblem] = useState<string | undefined>();
  const [isEdited, setEdited] = useState(false);
  const problem = isEdited ? undefined : sso?.problem;
  const urlProblem = typedProblem ?? (problem?.field === 'startUrl' ? problem.detail : undefined);
  const regionProblem = problem?.field === 'region' ? problem.detail : undefined;
  const otherProblem =
    problem !== undefined && problem.field !== 'startUrl' && problem.field !== 'region' ? problem.detail : failure;
  const isStarting = busy === 'aws-sso';
  /** The sign-in waits in another tab: the form stays as typed, and the waiting line takes the button's place. */
  const waiting = sso?.step === 'signing-in' ? sso : undefined;
  const ids = REGIONS.map((entry) => entry.id);
  const options: SelectOption<string>[] = (ids.includes(region) ? ids : [...ids, region]).map((id) => ({
    value: id,
    label: regionLabel(id)
  }));
  return (
    <form
      className="w-path-body"
      onSubmit={(event) => {
        event.preventDefault();
        const found = ssoStartUrlProblem(startUrl);
        setTypedProblem(found);
        if (found !== undefined) return;
        setEdited(false);
        onAwsSso({ action: 'start', startUrl: startUrl.trim(), region });
      }}
    >
      <div className="w-keys">
        <TextField
          autoComplete="url"
          disabled={isLocked || isStarting || waiting !== undefined}
          label="SSO start URL"
          onChange={(event) => {
            setStartUrl(event.target.value);
            setTypedProblem(undefined);
            setEdited(true);
          }}
          placeholder="https://acme.awsapps.com/start"
          reserveMessageSpace={false}
          rootClassName={urlProblem === undefined ? '' : 'is-wrong'}
          spellCheck={false}
          value={startUrl}
          {...(urlProblem === undefined
            ? { message: "Your company's AWS IAM Identity Center start URL. You only enter this once." }
            : { message: urlProblem, messageTone: 'error' as const })}
        />
        <Select
          disabled={isLocked || isStarting || waiting !== undefined}
          label="SSO region"
          name="sso-region"
          onChange={(selected) => {
            if (selected !== null && !Array.isArray(selected)) {
              setRegion((selected as SelectOption<string>).value);
              setEdited(true);
            }
          }}
          options={options}
          reserveMessageSpace={false}
          value={options.find((option) => option.value === region) ?? null}
          {...(regionProblem === undefined
            ? {
                message: 'The AWS region where your company hosts IAM Identity Center.',
                messageTone: 'neutral' as const
              }
            : { message: regionProblem, messageTone: 'error' as const })}
        />
      </div>
      <Problem text={otherProblem} />
      <div className="w-same-place">
        <div className={`w-check-again${waiting === undefined ? '' : ' is-hidden'}`} inert={waiting !== undefined}>
          <Button
            className="w-steady"
            disabled={isLocked || startUrl.trim() === ''}
            isLoading={isStarting}
            type="submit"
            variant={startUrl.trim() === '' ? 'secondary' : 'primary'}
          >
            Sign in to AWS
          </Button>
          <span className="w-quiet">Opens your company's sign-in page.</span>
        </div>
        {waiting !== undefined && <SigningIn onCancel={() => onAwsSso({ action: 'cancel' })} sso={waiting} />}
      </div>
    </form>
  );
}

/** The sign-in waits in another tab: where it is, the code it shows, and a way to stop. */
export function SigningIn({ sso, onCancel }: { sso: Pick<Sso, 'url' | 'code'>; onCancel: () => void }) {
  return (
    <div className="w-check-again">
      <Spinner />
      <output>
        {sso.url === undefined ? (
          "Opening your company's sign-in page…"
        ) : (
          <>
            Finish signing in on the{' '}
            <a className="w-link inline-flex items-center gap-1" href={sso.url} rel="noreferrer" target="_blank">
              sign-in page <BiLinkExternal aria-hidden size={12} />
            </a>
            {sso.code !== undefined && (
              <>
                {' '}
                and confirm code <span className="w-code">{sso.code}</span>
              </>
            )}
            .
          </>
        )}
      </output>
      <button className="w-link w-small" onClick={onCancel} type="button">
        Cancel
      </button>
    </div>
  );
}

function Choose({
  sso,
  accounts,
  busy,
  isLocked,
  onAwsSso
}: {
  sso: Sso;
  accounts: NonNullable<Sso['accounts']>;
  busy: string | undefined;
  isLocked: boolean;
  onAwsSso: (request: AwsSsoRequest) => void;
}) {
  const [chosenRole, setRole] = useState<string | undefined>();
  const roles = sso.roles;
  // One role is the role; a chosen one stays while it is still offered.
  const role =
    chosenRole !== undefined && roles?.includes(chosenRole) === true
      ? chosenRole
      : roles?.length === 1
        ? roles[0]
        : roles?.includes('AdministratorAccess') === true
          ? 'AdministratorAccess'
          : undefined;
  const isSaving = sso.step === 'saving' || busy === 'aws-sso';
  const accountOptions: SelectOption<string>[] = accounts.map((account) => ({
    value: account.id,
    label: account.name ?? groupedAccount(account.id),
    searchText: `${account.name ?? ''} ${account.id}`,
    ...(account.name === undefined ? {} : { description: groupedAccount(account.id) })
  }));
  const roleOptions: SelectOption<string>[] = (roles ?? []).map((name) => ({ value: name, label: name }));
  const accountProblem = sso.problem?.field === 'account' ? sso.problem.detail : undefined;
  const otherProblem = sso.problem !== undefined && sso.problem.field !== 'account' ? sso.problem.detail : undefined;
  const isLoadingRoles = sso.accountId !== undefined && roles === undefined && accountProblem === undefined;
  return (
    <form
      className="w-path-body"
      onSubmit={(event) => {
        event.preventDefault();
        if (sso.accountId === undefined || role === undefined) return;
        onAwsSso({ action: 'save', accountId: sso.accountId, roleName: role });
      }}
    >
      <p className="w-check-meta">Signed in to {sso.startUrl}. Choose the account to deploy to and your role there.</p>
      <div className="w-keys">
        <Select
          disabled={isLocked || isSaving}
          label="AWS account"
          name="sso-account"
          onChange={(selected) => {
            if (selected === null || Array.isArray(selected)) return;
            setRole(undefined);
            onAwsSso({ action: 'account', accountId: (selected as SelectOption<string>).value });
          }}
          options={accountOptions}
          placeholder="Choose an account"
          reserveMessageSpace={false}
          value={accountOptions.find((option) => option.value === sso.accountId) ?? null}
          {...(accountProblem === undefined ? {} : { message: accountProblem, messageTone: 'error' as const })}
        />
        <Select
          disabled={isLocked || isSaving || roleOptions.length === 0}
          label="Role"
          name="sso-role"
          onChange={(selected) => {
            if (selected !== null && !Array.isArray(selected)) setRole((selected as SelectOption<string>).value);
          }}
          options={roleOptions}
          message="Choose a role with permission to create resources."
          messageTone="neutral"
          placeholder={
            isLoadingRoles
              ? 'Loading roles…'
              : sso.accountId === undefined
                ? 'Choose an account first'
                : 'Choose a role'
          }
          reserveMessageSpace={false}
          value={roleOptions.find((option) => option.value === role) ?? null}
        />
      </div>
      <Problem text={otherProblem} />
      <div className="w-check-again">
        <Button
          className="w-steady"
          disabled={isLocked || sso.accountId === undefined || role === undefined}
          isLoading={isSaving}
          type="submit"
          variant="primary"
        >
          Use this account
        </Button>
        <button className="w-link w-small" onClick={() => onAwsSso({ action: 'cancel' })} type="button">
          Start over
        </button>
      </div>
    </form>
  );
}
