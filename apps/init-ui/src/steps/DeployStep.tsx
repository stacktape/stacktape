import { migrationRunnerOf } from '@stacktape/config-inference/compose/first-deploy';
import { Button } from '@stacktape/ui-react/button';
import { CommandLine } from '@stacktape/ui-react/command-line';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { BiChevronRight } from 'react-icons/bi';
import type { AccountActions } from '../components/AccountBox';
import { AccountModal } from '../components/account-modal/AccountModal';
import { ActionBar, MonthlyPrice } from '../components/ActionBar';
import { DeploySummary, NO_PRICE_HELP } from '../components/DeploySummary';
import { DeployTarget } from '../components/DeployTarget';
import { Expand } from '../components/Expand';
import { InfoTip } from '../components/InfoTip';
import { SecretsList } from '../components/SecretsList';
import { groupedAccount } from '../components/TargetFacts';
import { resourcesOf } from '../config-resources';
import { cli, deletionProtectedResources, secretCommand, stackCommand } from '../deploy-commands';
import { gapsToList, plainNote, type PlainNote } from '../gaps';
import { isMigrationSetByFile } from '../migrations';
import {
  hasUsableValue,
  initialDraft,
  isShownValue,
  leftOutSecrets,
  planSecrets,
  startsOpen,
  valueSources,
  type EnvironmentValues,
  type LeftOutSecret,
  type SecretDraft,
  type SecretEntry
} from '../secrets-model';
import type { AwsSignInAction, AwsSsoRequest, WizardState } from '../session';
import { blockedTargetCopy } from '../target-copy';
import { awsProblemOf } from './deploy/aws-login';
import { AnotherAwsLogin, AwsConnect, type LastCheck } from './deploy/AwsConnect';
import { deployTodos, FIELD, stackProblemOf, todoText, type SectionId, type Todo } from './deploy/deploy-readiness';
import { MigrationNote, Notes, withCode } from './deploy/Notes';
import { MigrationSection, runnableMigration, type Migration } from './deploy/MigrationSection';
import { Section, type SectionState } from './deploy/Section';
import { StackStatus, withStackName } from './deploy/StackStatus';
import { deletesData, stackChangedText, StackUpdate } from './deploy/StackUpdate';
import { plainList } from './review-model';
import './deploy/deploy.css';

type Expectation = { kind: 'check' | 'create' } | { kind: 'update'; stackId: string };

/** What a click on Deploy asks for, by what the stack check found. Without an answer, it only checks. */
const expectationOf = (target: WizardState['deployTarget']): Expectation =>
  target?.status === 'absent'
    ? { kind: 'create' }
    : target?.status === 'updateable'
      ? { kind: 'update', stackId: target.stackId }
      : { kind: 'check' };

/** How many secrets are saved at the same time. */
const SAVES_AT_ONCE = 3;

/** How often the page looks again at a stack AWS is still working on. */
const BUSY_STACK_MS = 10_000;

/**
 * What was typed or filled in for each secret, for as long as the page is open: a look at Review and back must not
 * lose it. Only in this page's memory, per project.
 */
const kept: {
  project: string | undefined;
  drafts: Readonly<Record<string, SecretDraft | undefined>>;
  /** The customer left this step after Deploy was pressed and before the deploy began, which lets the deploy go. */
  isLetGo?: boolean;
  /** The customer chose to deploy without a Stacktape account, so the Deploy button does not ask again. */
  deploysWithoutAccount?: boolean;
  /** The customer switched off connecting the AWS account to their organization before the deploy. */
  connectsNot?: boolean;
} = { project: undefined, drafts: {} };

type Failure = { label: string; message: string };

/**
 * The Deploy step: where it deploys, what the app needs before it can start there, and what the click creates.
 *
 * On the left is everything the deploy needs; a part that is done is one line. The summary (beside it on a wide
 * screen, under it otherwise) says what the click creates or changes where, what it costs and how long it takes.
 *
 * There is one button, and it always answers: while something is missing it goes to it, and then it deploys. The
 * values typed here are saved in AWS as the first act of the deploy, so nothing reaches AWS before that click.
 */
export function DeployStep({
  state,
  busy,
  failure,
  isLocked,
  stage,
  onStageChange,
  onCheckTarget,
  onDeploy,
  onSecret,
  onConfirmSecrets,
  onAwsKeys,
  onAwsProfile,
  onAwsConnectedAccount,
  onAwsSignIn,
  onAwsSso,
  onDismissSecret,
  onRecheck,
  onDecision,
  onRegion,
  onEditFile,
  onLoadEnvironment,
  accountActions
}: {
  state: WizardState;
  busy: string | undefined;
  /** The last thing done on this step that failed, shown beside the control it came from. */
  failure: Failure | undefined;
  isLocked: boolean;
  stage: string;
  onStageChange: (stage: string) => void;
  onCheckTarget: (stage: string, region: string) => Promise<void>;
  /**
   * Resolves to whether the deploy started. `connectAwsAccount`: connect the AWS account to the person's organization
   * first, as the summary said.
   */
  onDeploy: (
    stage: string,
    region: string,
    expected: Expectation,
    connectAwsAccount: boolean
  ) => Promise<'started' | 'changed' | 'failed'>;
  onSecret: (name: string, value: string, replace: boolean) => Promise<boolean>;
  onConfirmSecrets: (confirmed: boolean) => void;
  onAwsKeys: (accessKeyId: string, secretAccessKey: string) => void;
  onAwsProfile: (profile: string) => void;
  /** Deploys to an account connected to Stacktape instead of with a profile on this machine. */
  onAwsConnectedAccount: (name: string) => void;
  onAwsSignIn: (action: AwsSignInAction) => void;
  onAwsSso: (request: AwsSsoRequest) => void;
  onDismissSecret: (name: string, dismissed: boolean) => Promise<void>;
  onRecheck: () => Promise<void>;
  onDecision: (id: string, value: string) => void;
  onRegion: (region: string) => void;
  /** Goes to the file on Review, to edit what a hand-edited one decides. */
  onEditFile: () => void;
  /** The project's `.env` values for the secrets, read once the secrets can be saved from here. */
  onLoadEnvironment: () => Promise<
    { file: string; values: Array<{ name: string; value: string }> } | { file: undefined }
  >;
  accountActions: AccountActions;
}) {
  const file = state.configFile;
  const region = file?.region ?? state.region ?? 'eu-west-1';
  const resources = resourcesOf(state);
  const isEdited = state.configEdit !== undefined;

  // The last answer stays on the page while it is asked again (the credentials, the stack), so only what changed
  // moves. Deploying waits for the new answer: the CLI deploys only against a check of the file it deploys.
  const identity = useHeld(state.awsIdentity, 'identity');
  const target =
    state.deployTarget?.stage === stage && state.deployTarget.region === region ? state.deployTarget : undefined;
  const shownFile = useHeld(file, state.projectName);
  const account = identity?.available === true ? identity.accountId : '';
  const shownTarget = useHeld(target, `${state.projectName}|${stage}|${region}|${account}`);
  const isConnected = identity?.available === true;
  // A profile picked in the account control, until the identity check for it answers.
  const selectedProfile = state.awsProfiles?.selected;
  // Several connected accounts, and none picked yet.
  const isUndecided = identity?.available === false && identity.reason === 'choose-account';
  const isSwitching =
    busy === 'aws-profile' ||
    (selectedProfile !== undefined && (identity === undefined || identity.profile !== selectedProfile));

  // ── Checking again ─────────────────────────────────────────────────────────────────────────────

  const [lastCheck, setLastCheck] = useState<LastCheck | undefined>();
  const [isCheckingStack, setCheckingStack] = useState(false);
  const recheck = useCallback(async () => {
    await onRecheck();
    setLastCheck({ at: new Date() });
  }, [onRecheck]);
  const checkStack = useCallback(async () => {
    setCheckingStack(true);
    await onCheckTarget(stage, region);
    setCheckingStack(false);
    setLastCheck({ at: new Date() });
  }, [onCheckTarget, stage, region]);

  // The read-only target check runs by itself once there is a file and an AWS identity, and again after the stage
  // changes (then after a pause, so typing a stage name does not fire a check per letter).
  const askedFor = useRef<string | undefined>(undefined);
  const typedStage = useRef(stage);
  useEffect(() => {
    if (file === undefined || state.awsIdentity?.available !== true || stage === '' || isLocked) return;
    const key = `${file.path}|${stage}|${region}|${state.awsIdentity.accountId}`;
    // One check at a time for one target: the page hears from the CLI often while it waits for the answer.
    if (target !== undefined || askedFor.current === key) return;
    const timer = setTimeout(
      () => {
        askedFor.current = key;
        typedStage.current = stage;
        void onCheckTarget(stage, region).finally(() => {
          if (askedFor.current === key) askedFor.current = undefined;
        });
      },
      typedStage.current === stage ? 0 : 450
    );
    return () => clearTimeout(timer);
  }, [file, state.awsIdentity, stage, region, target, isLocked, onCheckTarget]);

  const stackProblem = isConnected ? stackProblemOf(shownTarget) : undefined;
  useEffect(() => {
    if (stackProblem !== 'busy' || isLocked) return;
    const timer = setInterval(() => void checkStack(), BUSY_STACK_MS);
    return () => clearInterval(timer);
  }, [stackProblem, isLocked, checkStack]);

  // Someone who fixed it somewhere else (signed in from a terminal, started Docker, deleted the stack) comes back to
  // this window: it looks again by itself.
  const waitsForOutside =
    (identity?.available === false && !isUndecided && state.awsSignIn?.status !== 'running') ||
    stackProblem === 'broken' ||
    stackProblem === 'unchecked';
  useEffect(() => {
    if (!waitsForOutside || isLocked || busy !== undefined) return;
    const look = () => void (stackProblem === undefined ? recheck() : checkStack());
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, [waitsForOutside, isLocked, busy, stackProblem, recheck, checkStack]);

  // ── Secrets ────────────────────────────────────────────────────────────────────────────────────

  const plan = planSecrets(state, resources);
  const canSaveSecrets = state.secrets !== undefined;
  const inAws = new Set(state.secrets?.set ?? []);
  const areSavedByUser = state.secrets?.confirmed === true;
  const [drafts, setDrafts] = useState(() => (kept.project === state.projectName ? kept.drafts : {}));
  useEffect(() => {
    kept.project = state.projectName;
    kept.drafts = drafts;
  }, [state.projectName, drafts]);
  const [replacing, setReplacing] = useState<ReadonlySet<string>>(new Set());
  const [savedHere, setSavedHere] = useState<ReadonlyMap<string, string>>(new Map());
  const [pendingName, setPendingName] = useState<string | undefined>();

  // What the project's `.env` sets for these, read once they can be saved from here and again if the variables change
  // (a hand edit).
  const [environment, setEnvironment] = useState<EnvironmentValues | undefined>();
  const [isEnvironmentRead, setEnvironmentRead] = useState(false);
  const variablesKey = plan.entries.map((entry) => entry.variable).join(',');
  useEffect(() => {
    if (!canSaveSecrets || variablesKey === '') return;
    let current = true;
    void (async () => {
      const read = await onLoadEnvironment().catch(() => ({ file: undefined }));
      if (!current) return;
      if (read.file !== undefined) {
        setEnvironment({
          file: read.file,
          values: new Map(read.values.map((entry) => [entry.name, entry.value]))
        });
      }
      setEnvironmentRead(true);
    })();
    return () => {
      current = false;
    };
  }, [canSaveSecrets, variablesKey, onLoadEnvironment]);

  // Each row starts with a value where the page has one: a random one for a secret only the app uses, the `.env` value
  // for the rest. Filled once per row, so what the user typed is never replaced. Which rows lead the list is settled
  // then too: a row does not move while it is being filled in.
  const [order, setOrder] = useState<Readonly<Record<string, 'open' | 'filled'>>>({});
  const unsaved = plan.entries.filter((entry) => !inAws.has(entry.name));
  const isSettled = isEnvironmentRead && state.secrets?.lookup !== 'checking';
  const draftsKey = `${plan.entries.map((entry) => entry.name).join(',')}|${unsaved.length}|${environment?.file ?? ''}|${isSettled}`;
  useEffect(() => {
    if (!canSaveSecrets || !isEnvironmentRead) return;
    const started: Record<string, SecretDraft | undefined> = {};
    for (const entry of unsaved) {
      started[entry.name] = drafts[entry.name] ?? initialDraft(entry, environment);
    }
    setDrafts((current) => ({ ...started, ...dropUndefined(current) }));
    if (!isSettled) return;
    setOrder((current) => {
      const next = { ...current };
      for (const entry of plan.entries) {
        next[entry.name] ??= !inAws.has(entry.name) && startsOpen(started[entry.name]) ? 'open' : 'filled';
      }
      return next;
    });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `draftsKey` names what the rows hold.
  }, [canSaveSecrets, isEnvironmentRead, draftsKey]);
  const openRows = plan.entries.filter((entry) => order[entry.name] !== 'filled');
  const filledRows = plan.entries.filter((entry) => order[entry.name] === 'filled');

  const missingSecrets = areSavedByUser
    ? []
    : plan.entries.filter((entry) =>
        inAws.has(entry.name)
          ? replacing.has(entry.name) && !hasUsableValue(entry, drafts[entry.name])
          : !hasUsableValue(entry, drafts[entry.name])
      );
  const toSave = areSavedByUser
    ? []
    : plan.entries.filter(
        (entry) => (!inAws.has(entry.name) || replacing.has(entry.name)) && hasUsableValue(entry, drafts[entry.name])
      );

  // One a hand-edited file reads after all is in the list with the others.
  const leftOut = leftOutSecrets(state).filter((secret) => !plan.entries.some((entry) => entry.name === secret.name));
  const hasSecretsSection = plan.entries.length > 0 || leftOut.length > 0;
  const readers = new Set(plan.groups.map((group) => group.resourceName));
  const readerOf = new Map(
    readers.size > 1
      ? plan.groups.flatMap((group) => group.entries.map((entry) => [entry.name, group.resourceName] as const))
      : []
  );
  const hasSettings = plan.groups.some((group) => group.kind === 'setting');
  // A variable left out is listed as left out, not again as one the deploy does not need.
  const notNeeded = plan.notNeeded.filter((variable) => !leftOut.some((secret) => secret.variable === variable));

  const startReplacing = (name: string, isReplacing: boolean) => {
    setReplacing((current) => {
      const next = new Set(current);
      if (isReplacing) next.add(name);
      else next.delete(name);
      return next;
    });
    setDrafts((current) => ({ ...current, [name]: undefined }));
  };
  const leaveOut = (secret: LeftOutSecret, isOut: boolean) =>
    void (async () => {
      setPendingName(secret.name);
      await onDismissSecret(secret.name, isOut);
      setPendingName(undefined);
    })();

  /** Saves these a few at a time, and stops at the first that fails. Says whether all of them are in AWS. */
  const saveSecrets = async (entries: readonly SecretEntry[]): Promise<string | undefined> => {
    let failed: string | undefined;
    const waiting = [...entries];
    const work = async () => {
      for (let entry = waiting.shift(); entry !== undefined && failed === undefined; entry = waiting.shift()) {
        const { name } = entry;
        const value = drafts[name]?.value ?? '';
        // oxlint-disable-next-line no-await-in-loop -- one worker's saves follow each other.
        const isSaved = await onSecret(name, value, replacing.has(name));
        if (!isSaved) {
          failed = name;
          return;
        }
        if (isShownValue(entry)) setSavedHere((current) => new Map([...current, [name, value]]));
        setDrafts((current) => ({ ...current, [name]: undefined }));
        setReplacing((current) => new Set([...current].filter((other) => other !== name)));
      }
    };
    await Promise.all(Array.from({ length: SAVES_AT_ONCE }, work));
    return failed;
  };

  // ── Migrations and notes ───────────────────────────────────────────────────────────────────────

  const gaps = gapsToList(state.composition?.gaps ?? [], state.facts?.existingDeployments ?? []);
  const migrationGap = gaps.map(runnableMigration).find((entry) => entry !== undefined);
  const migrationDecision = (state.facts?.decisions ?? []).find(
    (decision) => decision.kind === 'migration-timing-unknown'
  );
  const migration = migrationOf(migrationGap, migrationDecision, resources);
  // A migration the deploy cannot run for the user (SQLite, reachable only from inside the app) is still about
  // migrations: it is said in that section, not in the notes.
  const migrationNote = migration === undefined ? gaps.find((gap) => gap.subject.endsWith('.migrations')) : undefined;
  const noInternet = gaps.filter((gap) => gap.subject.endsWith('.vpc-internet-access'));
  const configPath = file?.filename ?? shownFile?.filename ?? 'stacktape.yml';
  // A hand-edited file that does something else than the choice made here: the row reports what the file does.
  const editedText = state.configEdit?.typescript ?? state.configEdit?.yaml;
  const migrationInFile =
    migration !== undefined && editedText !== undefined && isMigrationSetByFile({ ...migration, text: editedText })
      ? { filename: configPath, text: editedText }
      : undefined;
  const unsetNames = [...new Set((state.composition?.unsetSettings ?? []).map((setting) => setting.variableName))];
  const notes: PlainNote[] = [
    ...gaps
      .filter(
        (gap) =>
          runnableMigration(gap) === undefined &&
          gap !== migrationNote &&
          !noInternet.includes(gap) &&
          !plan.explainedGaps.includes(gap.subject)
      )
      .map((gap) => plainNote(gap, configPath)),
    ...(unsetNames.length === 0
      ? []
      : [
          {
            key: 'unset-settings',
            title: `Your code reads ${unsetNames.length === 1 ? 'an unset environment variable' : `${unsetNames.length} unset environment variables`}`,
            body: `${plainList(unsetNames.map((name) => `\`${name}\``))}. If your app needs ${unsetNames.length === 1 ? 'it, add it' : 'any of them, add them'} under \`environment\` in ${configPath}.`
          }
        ])
  ];

  // ── Where each part stands ─────────────────────────────────────────────────────────────────────

  const awsProblem = identity?.available === false && !isUndecided ? awsProblemOf(identity) : undefined;
  const awsReadiness =
    identity === undefined || isSwitching
      ? 'checking'
      : isUndecided
        ? 'undecided'
        : awsProblem === undefined
          ? 'connected'
          : awsProblem === 'missing'
            ? 'missing'
            : awsProblem === 'expired'
              ? 'expired'
              : 'refused';
  const awsState: SectionState =
    awsReadiness === 'checking'
      ? 'checking'
      : awsReadiness === 'missing' || awsReadiness === 'undecided'
        ? 'todo'
        : awsReadiness !== 'connected'
          ? state.awsSignIn?.status === 'running'
            ? 'checking'
            : 'blocked'
          : stage === ''
            ? 'todo'
            : shownTarget === undefined || stackProblem === 'busy'
              ? 'checking'
              : stackProblem !== undefined
                ? 'blocked'
                : 'ready';
  const notSaved = toSave.filter((entry) => state.secrets?.failures?.[entry.name] !== undefined);
  const secretsState: SectionState =
    plan.entries.length > 0 && canSaveSecrets && !isConnected && !areSavedByUser
      ? 'waiting'
      : missingSecrets.length > 0
        ? 'todo'
        : notSaved.length > 0
          ? 'blocked'
          : areSavedByUser && plan.entries.length > 0
            ? 'note'
            : 'ready';

  /** The customer said yes to this update deleting data; another stack or another list of resources asks again. */
  const consentKey =
    shownTarget?.status === 'updateable' ? `${shownTarget.stackId}|${Object.keys(resources).join(',')}` : '';
  const [consentedTo, setConsentedTo] = useState('');
  const needsRemovalConsent = deletesData(shownTarget, resources) && consentedTo !== consentKey;
  const todos = deployTodos({
    aws: awsReadiness,
    stage,
    target: shownTarget,
    missingSecrets: areSavedByUser ? [] : missingSecrets,
    canSaveSecrets,
    needsMigrationChoice: migration !== undefined && migration.chosen === undefined && migrationInFile === undefined,
    needsRemovalConsent
  });
  /** The parts Deploy was pressed for and went to: their missing fields say so. */
  const [asked, setAsked] = useState<ReadonlySet<Todo['section']>>(new Set());

  // A part is open when the user opened it, and otherwise while it waits for something at the time the page opens; it
  // does not fold under the cursor once that is filled in.
  const [openChoice, setOpenChoice] = useState<Partial<Record<SectionId, boolean>>>({});
  const [needed, setNeeded] = useState<Partial<Record<SectionId, boolean>>>({});
  const secretsNeeded = secretsState === 'todo' && isSettled;
  const migrationsNeeded = todos.some((todo) => todo.section === 'migrations');
  if ((secretsNeeded && needed.secrets !== true) || (migrationsNeeded && needed.migrations !== true)) {
    setNeeded({
      ...needed,
      ...(secretsNeeded ? { secrets: true } : {}),
      ...(migrationsNeeded ? { migrations: true } : {})
    });
  }
  const isOpen = (id: SectionId) => openChoice[id] ?? needed[id] ?? false;
  // Whether Secrets opens waits for the project's `.env` and the secrets in AWS, which arrive a moment after the page.
  // The page waits for them too, briefly, so its first paint shows Secrets as it stays instead of opening it.
  const isHolding = useBriefHold(canSaveSecrets && plan.entries.length > 0 && secretsState !== 'waiting' && !isSettled);
  const toggle = (id: SectionId) => setOpenChoice((current) => ({ ...current, [id]: !isOpen(id) }));
  const goTo = (todo: Todo) => {
    setAsked((current) => new Set([...current, todo.section]));
    if (todo.section !== 'summary') setOpenChoice((current) => ({ ...current, [todo.section]: true }));
    focusField(todo);
  };

  // ── The deploy ─────────────────────────────────────────────────────────────────────────────────

  const notDeployable = state.composition?.deployable !== true;
  /** Nothing is left for the user. The page reads as ready while the file is rewritten and its stack checked again. */
  const isReady =
    shownFile !== undefined && todos.length === 0 && awsState === 'ready' && !notDeployable && isSettledSecrets();
  function isSettledSecrets() {
    return !hasSecretsSection || !canSaveSecrets || plan.entries.length === 0 || isSettled;
  }
  /** What the click started and has not finished: saving the secrets, then waiting for the deploy to begin. */
  const [phase, setPhase] = useState<'idle' | 'saving' | 'starting'>('idle');
  /** The AWS account Deploy was pressed for, while the page learns what signing in from the account modal changed. */
  const [resumesFor, setResumesFor] = useState<string | undefined>();
  const isWorking = phase !== 'idle' || busy === 'deploy' || resumesFor !== undefined;
  const isFormLocked = isLocked || isWorking;
  /** The stack as the page showed it when the button was pressed; the deploy goes only to that. */
  const [queued, setQueued] = useState<
    { status: string; stackId: string | undefined; accountId: string } | undefined
  >();
  const [stackChanged, setStackChanged] = useState(false);
  const [pressedFor, setPressedFor] = useState<string | undefined>();
  const [wasLetGo, setLetGo] = useState(() => kept.isLetGo === true);
  const isWaitingToDeploy = useRef(false);
  useEffect(() => {
    isWaitingToDeploy.current = phase === 'saving' || queued !== undefined;
  }, [phase, queued]);
  useEffect(() => {
    kept.isLetGo = false;
    return () => {
      kept.isLetGo = isWaitingToDeploy.current;
    };
  }, []);
  const canDeployNow = isReady && file !== undefined && target !== undefined && busy === undefined;
  // Signed in with the AWS account not connected, the deploy connects it first unless switched off here.
  const [connectsNot, setConnectsNot] = useState(() => kept.connectsNot === true);
  const offersConnection =
    state.stacktapeAccount?.signedIn === true && state.stacktapeAccount.connectsOnDeploy === true;
  const connectsAwsAccount = offersConnection && !connectsNot;
  const toggleConnection = () => {
    kept.connectsNot = !connectsNot;
    setConnectsNot(!connectsNot);
  };
  useEffect(() => {
    if (queued === undefined) return;
    if (!isReady || isLocked) {
      setQueued(undefined);
      setPhase('idle');
      return;
    }
    // A click while the file is written again waits for the new check.
    if (!canDeployNow || target === undefined) return;
    setQueued(undefined);
    const stackId = target.status === 'updateable' ? target.stackId : undefined;
    void (async () => {
      const isSame =
        target.status === queued.status &&
        stackId === queued.stackId &&
        'accountId' in target &&
        target.accountId === queued.accountId;
      const outcome = isSame ? await onDeploy(stage, region, expectationOf(target), connectsAwsAccount) : 'changed';
      if (outcome === 'changed') setStackChanged(true);
      setPhase('idle');
    })();
  }, [queued, isReady, isLocked, canDeployNow, target, stage, region, onDeploy, connectsAwsAccount]);
  // A check that failed after the click says nothing about the stack; the page shows why it failed.
  useEffect(() => {
    if (stackChanged && target?.status === 'unverified') setStackChanged(false);
  }, [stackChanged, target?.status]);
  // A file that could not be written again never gets its check; the click is let go, and the page says why.
  useEffect(() => {
    if (queued === undefined) return;
    const timer = setTimeout(() => {
      setQueued(undefined);
      setPhase('idle');
    }, 15_000);
    return () => clearTimeout(timer);
  }, [queued]);

  const press = async () => {
    const first = todos[0];
    if (first !== undefined) return goTo(first);
    if (!isReady || shownTarget === undefined) return;
    setStackChanged(false);
    setLetGo(false);
    if (toSave.length > 0) {
      setPhase('saving');
      const failed = await saveSecrets(toSave);
      if (failed !== undefined) {
        setPhase('idle');
        goTo({ section: 'secrets', field: FIELD.secret(failed), text: '' });
        return;
      }
    }
    setPhase('starting');
    setPressedFor(shownTarget.status);
    setQueued({
      status: shownTarget.status,
      stackId: shownTarget.status === 'updateable' ? shownTarget.stackId : undefined,
      accountId: account
    });
  };

  // A stack in the way that runs already gets updated once it is free again.
  const isUpdate =
    shownTarget?.status === 'updateable' ||
    (shownTarget?.status === 'blocked' &&
      shownTarget.reason === 'unsafe-status' &&
      /^(UPDATE|IMPORT)_/.test(shownTarget.stackStatus ?? ''));
  const verb = isUpdate ? 'Update' : 'Deploy to';
  // A person who is not signed in to Stacktape chooses first, once the click would deploy: with an account or without
  // one. Whoever chose to deploy without one is not asked again in this tab.
  const [isChoosing, setChoosing] = useState(false);
  const isAsked =
    state.stacktapeAccount?.signedIn === false && state.signIn !== undefined && kept.deploysWithoutAccount !== true;
  const [askedFrom, setAskedFrom] = useState('');
  /** Signing in moved the deploy to this account, so it was not started. */
  const [movedTo, setMovedTo] = useState<string | undefined>();
  const pressDeploy = () => {
    setMovedTo(undefined);
    if (isAsked && todos.length === 0 && isReady) {
      setAskedFrom(account);
      setChoosing(true);
    } else void press();
  };
  /** Signed in from the modal, which stays open until the deploy it started has its own screen, or did not start. */
  const [isModalFollowing, setModalFollowing] = useState(false);
  useEffect(() => {
    if (!isModalFollowing || isWorking) return;
    setModalFollowing(false);
    setChoosing(false);
  }, [isModalFollowing, isWorking]);
  const deployFromChoice = (withoutAccount: boolean) => {
    if (!withoutAccount) {
      setModalFollowing(true);
      setResumesFor(askedFrom);
      return;
    }
    setChoosing(false);
    kept.deploysWithoutAccount = true;
    void press();
  };
  // Signing in can make an account connected to Stacktape the one the deploy goes to. The click was for the account on
  // the page then, so the deploy goes on only if it is still that one.
  const settledAccount =
    state.awsIdentity === undefined || isSwitching
      ? undefined
      : state.awsIdentity.available
        ? state.awsIdentity.accountId
        : '';
  useEffect(() => {
    if (resumesFor === undefined || settledAccount === undefined) return;
    if (settledAccount !== resumesFor) {
      setResumesFor(undefined);
      setMovedTo(settledAccount);
      return;
    }
    if (todos.length === 0 && !isReady) return;
    setResumesFor(undefined);
    void press();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `press` is new on every render and reads the latest one.
  }, [resumesFor, settledAccount, todos.length, isReady]);
  useEffect(() => {
    if (resumesFor === undefined) return;
    const timer = setTimeout(() => setResumesFor(undefined), 15_000);
    return () => clearTimeout(timer);
  }, [resumesFor]);
  const deployButton = (className: string) => (
    <Button
      className={`w-deploy-button ${className}`}
      disabled={isLocked || isWorking || (todos.length === 0 && !isReady)}
      isLoading={isWorking}
      onClick={pressDeploy}
      variant={isReady || isWorking ? 'primary' : 'secondary'}
    >
      {phase === 'saving'
        ? 'Saving secrets'
        : isWorking
          ? 'Starting deploy'
          : stage === ''
            ? 'Deploy'
            : `${verb} ${stage}`}
    </Button>
  );

  const waitingText = isLocked
    ? 'Waiting for stacktape init in your terminal…'
    : shownFile === undefined
      ? `Saving ${configPath}…`
      : awsReadiness === 'checking'
        ? 'Checking your AWS account…'
        : stackProblem === 'busy'
          ? 'Waiting for AWS to finish with this stack…'
          : awsState === 'checking'
            ? 'Checking the stack…'
            : notDeployable
              ? "Your config isn't complete. Go back to Review to finish it."
              : 'Getting ready…';
  const isProtected = deletionProtectedResources(resources, stage || 'dev').length > 0;
  const profile = state.awsProfiles?.selected;
  const commandTarget = {
    configPath,
    projectName: state.projectName,
    stage: stage || 'dev',
    region,
    awsAccount: state.awsAccount,
    ...(profile === undefined ? {} : { profile })
  };
  const { count, next } = todoText(todos);
  const isActionFailure =
    failure !== undefined && (failure.label === 'deploy' || (!isWorking && !IN_PLACE.test(failure.label)));
  /** Under the button, at every width: what is missing, what the click waits for, or what it starts. */
  const note: ReactNode = isActionFailure ? (
    <span className="w-error-text" role="alert">
      {failure.message}
    </span>
  ) : todos.length > 0 ? (
    <>
      {count}{' '}
      <span className="w-bar-next">
        <span className="w-bar-next-label">Next:</span>{' '}
        <button className="w-link" onClick={() => goTo(todos[0]!)} type="button">
          {next}
        </button>
      </span>
    </>
  ) : !isReady ? (
    waitingText
  ) : movedTo !== undefined && movedTo === account && !isWorking ? (
    `Nothing is deployed yet: signing in changed the AWS account to ${identity?.available === true ? (identity.connectedAccount ?? groupedAccount(account)) : ''}.`
  ) : wasLetGo && !isWorking ? (
    // Leaving can come before, during or after the saving: only what AWS holds by now is called saved.
    `Nothing was deployed because you left before it started.${plan.entries.length > 0 && plan.entries.every((entry) => inAws.has(entry.name)) ? ' Your secrets were saved.' : ''}`
  ) : notSaved.length > 0 && !isWorking ? (
    <>
      <span className="w-error-text" role="alert">
        Couldn't save {notSaved.length === 1 ? 'a secret' : `${notSaved.length} secrets`} in AWS.
      </span>{' '}
      <button
        className="w-link"
        onClick={() => goTo({ section: 'secrets', field: FIELD.secret(notSaved[0]!.name), text: '' })}
        type="button"
      >
        See why
      </button>
    </>
  ) : isUpdate && !(areSavedByUser && plan.entries.length > 0) ? undefined : (
    // How to undo a first deploy; what costs what is in the summary above. An update says nothing but its warnings.
    <>
      {migrationNote !== undefined && !isUpdate && (
        <>
          <button
            className="w-link"
            onClick={() => goTo({ section: 'migrations', field: 'deploy-migrations', text: '' })}
            type="button"
          >
            Set up migrations
          </button>{' '}
          first, or your app starts with no tables.{' '}
        </>
      )}
      {areSavedByUser && plan.entries.length > 0 && "Secrets weren't checked. A missing one fails the deploy. "}
      {!isUpdate && (
        <>
          You can delete the stack with one{' '}
          <span className="w-keep">
            command.
            <InfoTip about="deleting the stack" size="small">
              <span className="w-code">{stackCommand('delete', commandTarget)}</span>
              {isProtected ? ' Turn off database deletion protection first.' : ''}
              {plan.entries.length > 0 ? ' Secrets stay in AWS until you delete them.' : ''}
            </InfoTip>
          </span>
        </>
      )}
    </>
  );

  // ── The page ───────────────────────────────────────────────────────────────────────────────────

  const [showTerminal, setShowTerminal] = useState(false);
  const hasDatabase = Object.values(resources).some((resource) => resource.type === 'relational-database');
  const duration = isUpdate
    ? 'a few minutes'
    : hasDatabase
      ? migrationDecision?.chosen === 'release-command'
        ? '12-18 minutes'
        : '10-15 minutes'
      : '3-6 minutes';
  const existingFilename = shownFile?.existingPath?.split(/[\\/]/).at(-1);
  // One wording for a click that did nothing, wherever it is said: on the card, in the summary and at the button.
  const stackChangedNote =
    shownTarget?.status === 'updateable'
      ? stackChangedText(pressedFor === 'absent')
      : "Couldn't deploy because the stack changed in AWS. Check Where it deploys, then try again.";
  const updateNotice = (idSuffix: string) =>
    shownTarget?.status === 'updateable' && isConnected ? (
      <StackUpdate
        existingFilename={existingFilename}
        filename={configPath}
        hasChanged={stackChanged}
        isNew={stackChanged && pressedFor === 'absent'}
        idSuffix={idSuffix}
        isAccepted={consentedTo === consentKey}
        isLocked={isFormLocked}
        onAccept={(accepted) => setConsentedTo(accepted ? consentKey : '')}
        resources={resources}
        showMissing={asked.has('summary')}
        target={shownTarget}
      />
    ) : stackChanged && shownTarget !== undefined && !isWorking ? (
      <p className="w-error-text" role="alert">
        {stackChangedNote}
      </p>
    ) : undefined;
  const summary = (inSide: boolean) => (
    <DeploySummary
      duration={duration}
      isUpdate={isUpdate}
      notice={updateNotice(inSide ? '-side' : '')}
      region={region}
      resources={resources}
      stackName={stage === '' ? `${state.projectName}-…` : (shownTarget?.stackName ?? `${state.projectName}-${stage}`)}
      stage={stage}
      state={state}
      {...(offersConnection
        ? {
            connection: {
              isOn: connectsAwsAccount,
              isLocked: isFormLocked,
              onToggle: toggleConnection
            }
          }
        : {})}
      {...(inSide ? { action: deployButton('w-summary-button'), footnote: note } : {})}
    />
  );
  const failureOf = (label: string) => (failure?.label === label ? failure.message : undefined);
  const secretsFailure =
    failure?.label.startsWith('dismiss-') === true || failure?.label === 'secrets' ? failure.message : undefined;
  const isShownAws = awsProblem !== undefined && (!isSwitching || state.awsKeys !== undefined);

  return (
    <div className="w-enter w-deploy" data-holding={isHolding ? '' : undefined}>
      <header className="w-hero">
        <h1 className="w-title">
          {awsProblem === 'missing' ? 'Sign in to AWS to deploy' : stage === '' ? 'Deploy' : `${verb} ${stage}`}
        </h1>
        <p className="w-lede">
          {failureOf('write') !== undefined ? (
            <span className="w-error-text">{failureOf('write')}</span>
          ) : shownFile === undefined ? (
            'Saving your config file…'
          ) : (
            <>
              <span className="w-code">{shownFile.filename}</span> is saved in your project
              {existingFilename === undefined ? '' : ` beside your ${existingFilename}`}. Deploying is optional.
            </>
          )}
        </p>
      </header>

      <div className="w-deploy-grid">
        <div className="w-deploy-main">
          <section aria-label="Deploy checklist" className="w-card">
            <ul className="w-checks">
              <Section
                id="aws"
                isOpen
                label="where it deploys"
                state={awsState}
                title={awsProblem === 'missing' ? 'Sign in to AWS' : 'Where it deploys'}
              >
                {identity === undefined && !isSwitching ? (
                  <p className="w-check-meta">Checking your AWS account…</p>
                ) : (
                  <>
                    {(awsProblem === undefined ||
                      isSwitching ||
                      awsProblem !== 'missing' ||
                      (state.awsProfiles?.available.length ?? 0) > 1 ||
                      state.awsConnectedAccounts !== undefined) && (
                      <DeployTarget
                        anotherLogin={
                          <AnotherAwsLogin
                            busy={busy}
                            failure={failureOf('aws-keys') ?? failureOf('aws-sso')}
                            isLocked={isFormLocked}
                            onAwsKeys={onAwsKeys}
                            onAwsSso={onAwsSso}
                            onSignIn={onAwsSignIn}
                            state={state}
                          />
                        }
                        identity={isSwitching ? undefined : identity}
                        isLocked={isFormLocked}
                        isSwitching={isSwitching}
                        onEditFile={onEditFile}
                        onConnectedAccount={onAwsConnectedAccount}
                        onProfile={onAwsProfile}
                        onRegion={onRegion}
                        onStageChange={(typed) => {
                          setStackChanged(false);
                          onStageChange(typed);
                        }}
                        region={region}
                        showRegionAndStage={isConnected || isSwitching}
                        stackLine={
                          isConnected && !isSwitching ? (
                            <StackStatus
                              commandTarget={commandTarget}
                              isChecking={isCheckingStack}
                              lastCheck={lastCheck}
                              onCheck={() => void checkStack()}
                              target={shownTarget}
                            />
                          ) : undefined
                        }
                        stage={stage}
                        stageProblem={
                          stage === '' && asked.has('aws')
                            ? 'Enter a stage name, such as dev.'
                            : stackProblem === 'name-taken' && shownTarget?.status === 'blocked'
                              ? withStackName(blockedTargetCopy(shownTarget).body, shownTarget.stackName)
                              : undefined
                        }
                        state={state}
                      />
                    )}
                    {failureText(failureOf('region') ?? failureOf('aws-profile'))}
                    {isShownAws && identity?.available === false && (
                      <AwsConnect
                        busy={busy}
                        failure={failureOf('aws-keys') ?? failureOf('aws-sign-in') ?? failureOf('aws-sso')}
                        identity={identity}
                        isLocked={isFormLocked}
                        lastCheck={lastCheck}
                        onAwsKeys={onAwsKeys}
                        onAwsSso={onAwsSso}
                        onProfile={onAwsProfile}
                        onRecheck={() => void recheck()}
                        onSignIn={onAwsSignIn}
                        state={state}
                      />
                    )}
                  </>
                )}
              </Section>

              {hasSecretsSection && (
                <Section
                  id="secrets"
                  isOpen={secretsState !== 'waiting' && isOpen('secrets')}
                  label="secrets"
                  missing={secretsState === 'todo' && !areSavedByUser ? `${missingSecrets.length} to enter` : undefined}
                  onToggle={secretsState === 'waiting' ? undefined : () => toggle('secrets')}
                  state={secretsState}
                  summary={
                    <p className="w-check-meta">
                      {secretsState === 'waiting'
                        ? `${plan.entries.length} ${plan.entries.length === 1 ? 'secret' : 'secrets'} to set up after you ${isUndecided ? 'choose an AWS account' : 'sign in to AWS'}.`
                        : areSavedByUser
                          ? 'You marked these as already in AWS (not checked).'
                          : plan.entries.length === 0
                            ? `${leftOut.length} skipped: ${leftOut.map((secret) => secret.variable).join(', ')}.`
                            : `${missingSecrets.length > 0 ? `${missingSecrets.length} to enter` : sentence(valueSources(plan.entries, drafts, inAws, environment?.file))}${leftOut.length === 0 ? '' : `, ${leftOut.length} skipped`}.`}
                    </p>
                  }
                  title={hasSettings ? 'Secrets and settings' : 'Secrets'}
                >
                  {!canSaveSecrets ? (
                    <>
                      <p className="w-check-meta">
                        Create these secrets in {region} from your terminal. Each command asks for the value.
                      </p>
                      <CommandLine
                        command={plan.entries
                          .map((entry) => secretCommand(entry.name, region, state.awsAccount))
                          .join('\n')}
                        fill
                        label="Copy commands to create secrets"
                      />
                    </>
                  ) : areSavedByUser ? (
                    <p className="w-check-meta">
                      {withCode(plainList(plan.entries.map((entry) => `\`${entry.name}\``)))}{' '}
                      {plan.entries.length === 1 ? 'is' : 'are'} marked as already in AWS.{' '}
                      <button className="w-link" onClick={() => onConfirmSecrets(false)} type="button">
                        Enter {plan.entries.length === 1 ? 'it' : 'them'} here instead
                      </button>
                    </p>
                  ) : (
                    <>
                      {plan.entries.length > 0 && (
                        <p className="w-check-meta">
                          Values are saved in AWS Secrets Manager in your account when you deploy ($0.40/month each).
                          They're never sent to Stacktape.
                        </p>
                      )}
                      <SecretsList
                        canLeaveOut={!isEdited}
                        drafts={drafts}
                        environmentFile={environment?.file}
                        failures={state.secrets?.failures ?? {}}
                        filename={configPath}
                        filled={filledRows}
                        inAws={inAws}
                        isLocked={isFormLocked}
                        leftOut={leftOut}
                        onDraft={(name, draft) => setDrafts((current) => ({ ...current, [name]: draft }))}
                        onLeaveOut={leaveOut}
                        onReplace={startReplacing}
                        open={openRows}
                        pendingName={pendingName}
                        readCommand={cli(`secret get --show-secrets --region ${region}`)}
                        readers={readerOf}
                        replacing={replacing}
                        savedHere={savedHere}
                        showMissing={asked.has('secrets')}
                      />
                      {failureText(secretsFailure)}
                      {isEdited && (
                        <p className="w-quiet">
                          These come from your edited config.{' '}
                          <button className="w-link" onClick={onEditFile} type="button">
                            Edit the file
                          </button>{' '}
                          to add or remove variables.
                        </p>
                      )}
                      {(plan.setByStacktape.length > 0 || notNeeded.length > 0) && (
                        <p className="w-secret-aside">
                          {plan.setByStacktape.length > 0 && (
                            <span>
                              Stacktape sets {withCode(plainList(plan.setByStacktape.map((name) => `\`${name}\``)))}{' '}
                              automatically.
                            </span>
                          )}
                          {notNeeded.length > 0 && (
                            <span>
                              Not needed to deploy: {withCode(plainList(notNeeded.map((name) => `\`${name}\``)))}.
                            </span>
                          )}
                        </p>
                      )}
                      {state.secrets?.lookup === 'unavailable' && missingSecrets.length > 0 && (
                        <p className="w-quiet">
                          {state.awsAccount === undefined
                            ? 'This AWS profile'
                            : `Stacktape's connection to ${state.awsAccount}`}{' '}
                          can't list existing secrets.{' '}
                          <button className="w-link" onClick={() => onConfirmSecrets(true)} type="button">
                            I already saved these in AWS
                          </button>
                        </p>
                      )}
                    </>
                  )}
                </Section>
              )}

              {migration !== undefined && (
                <MigrationSection
                  busy={busy}
                  docker={state.docker?.available}
                  edited={migrationInFile}
                  failure={failureOf(migration.decisionId) ?? state.configEdit?.refused}
                  isLocked={isFormLocked}
                  isOpen={isOpen('migrations')}
                  isUpdate={isUpdate}
                  migration={migration}
                  onDecision={onDecision}
                  onEditFile={onEditFile}
                  onRecheck={() => void recheck()}
                  onToggle={() => toggle('migrations')}
                />
              )}

              {migrationNote !== undefined && (
                <Section id="migrations" isOpen label="database migrations" state="note" title="Database migrations">
                  <MigrationNote message={migrationNote.message} />
                </Section>
              )}

              {noInternet.length > 0 && (
                <Section id="no-internet" isOpen label="internet access" state="note" title="No internet access">
                  <p className="w-check-meta">
                    {withCode(
                      plainList(noInternet.map((gap) => `\`${gap.subject.replace(/\.vpc-internet-access$/, '')}\``))
                    )}{' '}
                    {noInternet.length === 1 ? 'is' : 'are'} in the database's private network and can't reach external
                    services. If needed, make the database reachable from the internet in Review.
                  </p>
                </Section>
              )}

              {notes.length > 0 && <Notes notes={notes} />}
            </ul>
          </section>

          {/* Only on a narrow screen, where the side summary has no room. */}
          {summary(false)}

          <div className="w-terminal">
            <button
              aria-controls="deploy-terminal"
              aria-expanded={showTerminal}
              className="w-disclosure"
              onClick={() => setShowTerminal(!showTerminal)}
              type="button"
            >
              <BiChevronRight aria-hidden className="w-chevron" size={16} />
              Deploy from your terminal instead
            </button>
            <Expand id="deploy-terminal" isOpen={showTerminal}>
              <CommandLine command={stackCommand('deploy', commandTarget)} fill label="Copy deploy command" />
            </Expand>
          </div>
        </div>

        <aside className="w-deploy-side">{summary(true)}</aside>
      </div>

      <ActionBar
        align="column"
        className={`is-deploy${isReady ? ' is-ready' : ''}`}
        note={
          // On a narrow screen the summary that says so is at the end of the page.
          stackChanged && !isWorking && todos.length === 0 && !isActionFailure ? (
            <span>
              <span className="w-error-text" role="alert">
                {stackChangedNote}
              </span>
            </span>
          ) : note === undefined ? undefined : (
            <span>{note}</span>
          )
        }
        price={
          <MonthlyPrice
            missing={NO_PRICE_HELP}
            more="AWS bills only after you deploy; one command deletes the stack."
            state={state}
          />
        }
      >
        {deployButton('w-big')}
      </ActionBar>

      <AccountModal
        {...accountActions}
        busy={busy}
        connection={{ isOn: !connectsNot, accountId: account, onToggle: toggleConnection }}
        isLocked={isFormLocked}
        isOpen={isChoosing}
        onClose={() => setChoosing(false)}
        onDeploy={deployFromChoice}
        stage={stage}
        state={state}
      />
    </div>
  );
}

/** Actions whose failure is shown where they were taken, not under the Deploy button. */
const IN_PLACE = /^(write|region|aws-|secrets|dismiss-|migration-timing:)/;

const failureText = (message: string | undefined) =>
  message === undefined ? undefined : (
    <p className="w-error-text" role="alert">
      {message}
    </p>
  );

const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

const dropUndefined = <T,>(record: Readonly<Record<string, T | undefined>>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter((entry): entry is [string, T] => entry[1] !== undefined));

/** The one migration the page asks about: the service's command, the decision that times it, and how it can run. */
const migrationOf = (
  gap: { service: string; command: string } | undefined,
  decision: NonNullable<WizardState['facts']>['decisions'][number] | undefined,
  resources: ReturnType<typeof resourcesOf>
): Migration | undefined => {
  if (gap === undefined && decision === undefined) return undefined;
  const named = decision?.parameters.serviceName;
  const service = gap?.service ?? (typeof named === 'string' ? named : undefined);
  const id = gap === undefined ? decision!.id : `migration-timing:${gap.service}`;
  return {
    command: gap?.command ?? String(decision?.parameters.command ?? 'the migration'),
    decisionId: id,
    chosen: decision?.chosen,
    runner: migrationRunnerOf(resources, service)
  };
};

/**
 * Puts the control a todo points at in view and focuses it: the field itself, or the first one inside a section. Two
 * of the same control (the summary is printed twice, for two widths) means the one on the page.
 */
const focusField = (todo: Todo) => {
  // After the section it is in has opened.
  setTimeout(() => {
    const candidates = [todo.field, `${todo.field}-side`]
      .map((id) => document.getElementById(id))
      .filter((element): element is HTMLElement => element !== null);
    const element =
      candidates.find((candidate) => candidate.closest('.w-summary')?.getClientRects().length !== 0) ?? candidates[0];
    if (element === undefined) return;
    const inputs = [...element.querySelectorAll<HTMLInputElement>('input:not(:disabled)')];
    const control = element.matches('input, button')
      ? element
      : (inputs.find((input) => input.type !== 'radio' && input.type !== 'checkbox' && input.value === '') ??
        element.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled)'));
    element.scrollIntoView({ behavior: 'smooth', block: 'center' });
    control?.focus({ preventScroll: true });
  }, 60);
};

/** How long a page waits, at most, for what decides how it first shows. */
const HOLD_MS = 400;

/**
 * True while `isWaiting` and the page has been up for less than `HOLD_MS`. Once false it stays false: a page that has
 * shown is never hidden again.
 */
function useBriefHold(isWaiting: boolean): boolean {
  const [isOver, setOver] = useState(false);
  const isHolding = isWaiting && !isOver;
  useEffect(() => {
    if (!isHolding) {
      setOver(true);
      return;
    }
    const timer = setTimeout(() => setOver(true), HOLD_MS);
    return () => clearTimeout(timer);
  }, [isHolding]);
  return isHolding;
}

/**
 * The last value given for the same key, while the value is away: a file being written again, a check running again.
 * A different key (another stage, region or account) drops it.
 */
function useHeld<T>(value: T | undefined, key: string): T | undefined {
  const [held, setHeld] = useState<{ key: string; value: T } | undefined>(() =>
    value === undefined ? undefined : { key, value }
  );
  // Adjusted while rendering, as React recommends for state derived from a change: no paint without it.
  if (value !== undefined && (held?.value !== value || held.key !== key)) setHeld({ key, value });
  return value ?? (held?.key === key ? held.value : undefined);
}
