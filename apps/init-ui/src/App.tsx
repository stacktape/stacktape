import { Button } from '@stacktape/ui-react/button';
import { CommandLine } from '@stacktape/ui-react/command-line';
import { CopyButton } from '@stacktape/ui-react/copy-button';
import { Spinner } from '@stacktape/ui-react/spinner';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AccountActions } from './components/AccountBox';
import { Frame, StoppedBar, type Layout } from './components/Frame';
import { groupedAccount } from './components/TargetFacts';
import { setCrashScreen } from './crash-report';
import { cli, stackCommand } from './deploy-commands';
import { buildDeployModel, withConnectionPhase, type DeployRecord } from './deploy-model';
import { pathFor, screenFor, useNavigation, type Screen, type Step } from './navigation';
import { documentTitle, tabIcon } from './page-title';
import {
  connect,
  LinkUsedError,
  SessionError,
  type AccessKey,
  type ConnectionState,
  type Session,
  type WizardState
} from './session';
import { closeSignInWindow } from './sign-in-window';
import { AnalyzeFailedStep } from './steps/AnalyzeFailedStep';
import { DeployStep } from './steps/DeployStep';
import { EmptyStep } from './steps/EmptyStep';
import { leftBehind } from './steps/run/aftermath';
import { DeployFailedStep } from './steps/run/DeployFailedStep';
import { RunStep } from './steps/RunStep';
import { useNow } from './steps/run/use-now';
import { defaultModel } from './steps/start/analyzer';
import { StartStep } from './steps/StartStep';
import { Workspace } from './workspace/Workspace';

/**
 * How each screen sits under the header. Start is a wide page that fills the window; Deploy, Live and the failures are
 * one centred column; Analyze, Review and Deploying are the two-pane workspace that fills the window.
 */
const LAYOUT: Record<Screen, Layout> = {
  start: 'start',
  analyze: 'workspace',
  'analyze-failed': 'form',
  empty: 'form',
  review: 'workspace',
  deploy: 'form',
  deploying: 'workspace',
  live: 'workspace',
  failed: 'form'
};

/** The format the file is saved in: the edited one while there is an edit, the picked one otherwise. */
const writtenFormat = (state: WizardState, format: 'yaml' | 'typescript'): 'yaml' | 'typescript' =>
  state.configEdit === undefined ? format : state.configEdit.typescript === undefined ? 'yaml' : 'typescript';

/**
 * The wizard: four steps across the top, one step on the page at a time.
 *
 * Each step shows only itself. What earlier steps decided is one line at most (who read the code, which file was
 * saved), because the user is looking at the result of those steps, not a record of them.
 */
export function App() {
  const [session, setSession] = useState<Session | undefined>();
  const [received, setState] = useState<WizardState | undefined>();
  /** Why there is no session to show: the link was spent in another browser, or the CLI does not answer. */
  const [failure, setFailure] = useState<'link-used' | 'unreachable' | undefined>();
  /** What the last click could not do, and which action it was. */
  const [actionFailure, setActionFailure] = useState<{ action: string; text: string } | undefined>();
  const [connection, setConnection] = useState<ConnectionState>('connected');
  const [busy, setBusy] = useState<string | undefined>();
  const isStopped = connection === 'stopped';
  const state = useMemo(
    () => (isStopped && received !== undefined ? leftBehind(received) : received),
    [isStopped, received]
  );
  const { step, go, open } = useNavigation(state);
  const [format, setFormat] = useState<'yaml' | 'typescript'>('yaml');
  const [stage, setStage] = useState('dev');
  /** The line of the file a failed deploy sends the person to. */
  const [fileLine, setFileLine] = useState<number | undefined>();
  /** The analysis result is still being told on the workspace: the navigation stays on Analyze until it ends. */
  const [isRevealing, setRevealing] = useState(false);

  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    void (async () => {
      try {
        const connected = await connect();
        setSession(connected);
        setState(connected.state);
        open(connected.state);
        if (connected.state.configFile !== undefined) setFormat(connected.state.configFile.format);
        // The stage that was typed survives a reload: the CLI remembers the one it looked at last.
        const reached = connected.state.deployment?.stage ?? connected.state.deployTarget?.stage;
        if (reached !== undefined) setStage(reached);
        unsubscribe = connected.subscribe(setState, setConnection);
      } catch (error: unknown) {
        setFailure(error instanceof LinkUsedError ? 'link-used' : 'unreachable');
      }
    })();
    return () => unsubscribe?.();
  }, [open]);

  const deploymentStatus = state?.deployment?.status;
  useEffect(() => setFileLine(undefined), [deploymentStatus]);
  // The sign-in window goes with the step that needs it: signed in, cancelled, or the sign-in given up another way.
  const needsSignInWindow = state?.signIn?.step === 'window' || state?.signIn?.step === 'waiting';
  useEffect(() => (needsSignInWindow ? closeSignInWindow : undefined), [needsSignInWindow]);

  const run = useCallback(async (label: string, action: () => Promise<unknown>, whenItFails: string) => {
    setBusy(label);
    setActionFailure(undefined);
    try {
      await action();
      return true;
    } catch (error) {
      setActionFailure({ action: label, text: error instanceof SessionError ? error.message : whenItFails });
      return false;
    } finally {
      setBusy(undefined);
    }
  }, []);

  const screen = state === undefined || step === undefined ? undefined : screenFor(state, step);
  // While rendering, not in an effect: a screen that cannot be drawn never gets to its effects.
  if (screen !== undefined) setCrashScreen(screen);

  // A new step starts at its top: on a phone the deploy's progress is long, and Live must not open halfway down its
  // card. Analyze becoming Review is the one exception: it is the same workspace, changing in place.
  const shownScreen = useRef<Screen | undefined>(undefined);
  useLayoutEffect(() => {
    if (screen === undefined) return;
    const before = shownScreen.current;
    shownScreen.current = screen;
    if (before === undefined || before === screen || (before === 'analyze' && screen === 'review')) return;
    window.scrollTo({ top: 0 });
  }, [screen]);

  // On the Deploy step the file has to be on disk. A setting changed there (the region, the migration) recomposes it,
  // which drops the old file; it is written again here, once per configuration, so the target check can run.
  const rewroteFor = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (state === undefined || session === undefined || screen !== 'deploy') return;
    if (state.configFile !== undefined || busy !== undefined || connection !== 'connected') return;
    const key = `${state.region}|${state.configEdit?.typescript ?? state.configEdit?.yaml ?? state.composition?.configText?.yaml ?? ''}`;
    if (rewroteFor.current === key) return;
    rewroteFor.current = key;
    void run('write', () => session.write(writtenFormat(state, format)), "Couldn't save the file. Try again.");
  }, [state, session, screen, busy, connection, format, run]);

  const model = useMemo(() => {
    const deployment = state?.deployment;
    return deployment === undefined
      ? undefined
      : withConnectionPhase(
          buildDeployModel(deployment.events as DeployRecord[], {
            lines: deployment.lines,
            ...(deployment.status === 'running'
              ? {}
              : { stopped: deployment.status === 'succeeded' ? 'succeeded' : 'failed' }),
            resources: deployment.resources ?? [],
            update: state?.deployTarget?.status === 'updateable'
          }),
          deployment.connection,
          `Connecting AWS account ${groupedAccount(deployment.connection?.accountId ?? '')} to Stacktape`
        );
  }, [state?.deployment, state?.deployTarget?.status]);

  // The tab says where the run is, for someone who does something else while it works.
  const isWorking = !isStopped && (deploymentStatus === 'running' || deploymentStatus === 'repairing');
  const now = useNow(isWorking);
  const title = documentTitle({ state, screen, isStopped, now });
  useEffect(() => {
    document.title = title;
  }, [title]);
  const icon = tabIcon(screen);
  useEffect(() => {
    document.querySelector('link[rel="icon"]')?.setAttribute('href', icon);
  }, [icon]);

  if (failure !== undefined) {
    return (
      <Frame layout="form">
        <div className="w-enter">
          <header className="w-hero">
            <h1 className="w-title">
              {failure === 'link-used' ? 'This link was already used' : 'stacktape init has stopped'}
            </h1>
            <p className="w-lede">
              {failure === 'link-used'
                ? 'Each link only works in one browser. To start over here, run this in your project folder:'
                : 'To start over, run this in your project folder:'}
            </p>
          </header>
          <CommandLine command={cli('init')} fill label="Copy command" />
        </div>
      </Frame>
    );
  }

  if (state === undefined || session === undefined || screen === undefined || step === undefined) {
    return (
      <Frame layout="form">
        <Connecting />
      </Frame>
    );
  }

  const isLocked = connection !== 'connected';
  const isDeployed = deploymentStatus !== undefined && deploymentStatus !== 'failed';
  const deployment = state.deployment;
  const accountActions: AccountActions = {
    onSignIn: (request) => session.signIn(request),
    onRecheck: () =>
      void run('recheck', () => session.recheck(), "Couldn't check if you're signed in to Stacktape. Try again."),
    onShown: session.accountBoxShown
  };
  const startAnalysis = (agentId: string, modelId: string, label = 'start') => {
    const again = Object.keys(state.composition?.resources ?? {}).length > 0;
    void run(label, () => session.start(agentId, modelId, again), "Couldn't start the analysis. Try again.");
  };
  /** `changed`: the deploy did not start, because AWS no longer has what the page showed. */
  const deployTo = async (
    deployStage: string,
    region: string,
    expected: Parameters<Session['deploy']>[2],
    connectAwsAccount: boolean
  ): Promise<'started' | 'changed' | 'failed'> => {
    let isStarted = false;
    const isAnswered = await run(
      'deploy',
      async () => {
        const next = await session.deploy(deployStage, region, expected, connectAwsAccount);
        isStarted = next.deployment !== undefined && next.deployment.startedAt !== state.deployment?.startedAt;
      },
      "Couldn't start the deploy. Try again."
    );
    return isStarted ? 'started' : isAnswered ? 'changed' : 'failed';
  };
  /**
   * Deploys again after a failure, to the target the last attempt had. The CLI starts only what the page showed, so it
   * looks at AWS and stops when that changed: the file was edited, or the failed stack is gone. For a first deploy that
   * needs no new answer, as there is nothing to replace, so it is asked once more; anything else goes to the Deploy
   * step, which shows the target. A stack AWS is still working on is said on the failed screen.
   */
  const deployAgain = (deployStage: string, region: string) => {
    const attempt = (from: WizardState) => {
      const target = from.deployTarget;
      return session.deploy(
        deployStage,
        region,
        target?.status === 'absent'
          ? { kind: 'create' }
          : target?.status === 'updateable'
            ? { kind: 'update', stackId: target.stackId }
            : { kind: 'check' }
      );
    };
    void run(
      'deploy',
      async () => {
        let next = await attempt(state);
        if (next.deployment?.status === 'failed' && next.deployTarget?.status === 'absent') next = await attempt(next);
        const target = next.deployTarget;
        const isAwsBusy = target?.status === 'blocked' && (target.stackStatus ?? '').endsWith('IN_PROGRESS');
        if (next.deployment?.status === 'failed' && !isAwsBusy) go('deploy');
      },
      "Couldn't start the deploy. Try again."
    );
  };

  return (
    <Frame
      bar={
        isStopped && screen !== 'empty' ? <Stopped go={go} screen={screen} stage={stage} state={state} /> : undefined
      }
      connection={connection}
      isStopSaid={screen !== 'empty' && screen !== 'failed' && screen !== 'live'}
      // The deploy's own screens say what a stopped CLI means for them, and stay readable.
      isFrozen={isStopped && step !== 'run' && screen !== 'empty'}
      layout={LAYOUT[screen]}
      notice={
        // While the CLI does not answer, that is the only thing to say. Start and Deploy say a failure where it happened.
        actionFailure !== undefined && connection === 'connected' && screen !== 'start' && screen !== 'deploy'
          ? { text: actionFailure.text, onDismiss: () => setActionFailure(undefined) }
          : undefined
      }
      // Analyze turns into Review in place, and Deploying into Live: one page each.
      page={screen === 'analyze' ? 'review' : screen === 'live' ? 'deploying' : screen}
      path={pathFor(state, step, isStopped ? undefined : go, isRevealing)}
      projectName={state.projectName}
      repositoryPath={state.repositoryPath}
      stage={step === 'run' ? state.deployment?.stage : undefined}
    >
      {screen === 'start' && (
        <StartStep
          failure={actionFailure?.action === 'start' ? actionFailure.text : undefined}
          isBusy={busy === 'start'}
          isLocked={isLocked}
          onStart={(agentId, modelId) => startAnalysis(agentId, modelId)}
          state={state}
        />
      )}
      {screen === 'analyze-failed' && (
        <AnalyzeFailedStep
          busy={busy}
          onRetry={(modelId) => startAnalysis(state.choice?.agentId ?? 'none', modelId)}
          onWithAgent={(agentId) => startAnalysis(agentId, defaultModel(state.agents ?? [], agentId), 'start-agent')}
          onWithoutAi={() => startAnalysis('none', 'default', 'start-plain')}
          state={state}
        />
      )}
      {screen === 'empty' && (
        <EmptyStep
          busy={busy}
          onAnalyzeWithAgent={(agentId) => startAnalysis(agentId, defaultModel(state.agents ?? [], agentId))}
          onOpenFolder={(folder) =>
            void run(`open:${folder}`, () => session.openFolder(folder), "Couldn't open that folder. Try again.")
          }
          state={state}
        />
      )}
      {(screen === 'analyze' || screen === 'review') && (
        // One element for both screens: Analyze turns into Review in place.
        <Workspace
          busy={busy}
          format={format}
          isLocked={isLocked || isDeployed}
          isStopped={isStopped}
          onConfigText={(edit) =>
            run(
              'config-text',
              () => session.setConfigText(edit),
              "Couldn't apply your config edit. Your text is still here."
            )
          }
          onContinue={() =>
            void (async () => {
              const ok = await run(
                'write',
                () => session.write(writtenFormat(state, format)),
                "Couldn't save the file. Try again."
              );
              if (ok) go('deploy');
            })()
          }
          onDecision={(id, value) => void run(id, () => session.answer(id, value), "Couldn't save that choice.")}
          onFormatChange={setFormat}
          openAtLine={fileLine}
          onSetting={(change) => void run('setting', () => session.setSetting(change), "Couldn't update that setting.")}
          onReturn={isDeployed ? () => go('run') : undefined}
          onRevealing={setRevealing}
          onStop={() =>
            void run('stop-analysis', () => session.stopAnalysis(), "Couldn't stop the analysis. Try again.")
          }
          onWithoutAgent={() =>
            void run(
              'start-plain',
              () => session.start('none', 'default', true),
              "Couldn't start the analysis. Try again."
            )
          }
          session={session}
          state={state}
        />
      )}
      {screen === 'deploy' && (
        <DeployStep
          accountActions={accountActions}
          busy={busy}
          failure={
            actionFailure === undefined ? undefined : { label: actionFailure.action, message: actionFailure.text }
          }
          isLocked={isLocked}
          onAwsKeys={(id, secret) =>
            void run('aws-keys', () => session.saveAwsKeys(id, secret), "Couldn't save your access keys. Try again.")
          }
          onAwsProfile={(profile) =>
            void run('aws-profile', () => session.setAwsProfile(profile), "Couldn't switch to that AWS profile.")
          }
          onAwsConnectedAccount={(name) =>
            void run('aws-profile', () => session.setAwsConnectedAccount(name), "Couldn't switch to that AWS account.")
          }
          onAwsSignIn={(action) =>
            void run('aws-sign-in', () => session.signInToAws(action), "Couldn't start AWS sign-in.")
          }
          onAwsSso={(request) => void run('aws-sso', () => session.awsSso(request), "Couldn't sign in to AWS.")}
          onCheckTarget={async (checkStage, region) => {
            try {
              await session.deploy(checkStage, region, { kind: 'check' });
            } catch {
              // The target line says "could not be checked" from the state; nothing more to show here.
            }
          }}
          onConfirmSecrets={(confirmed) =>
            void run('secrets', () => session.confirmSecrets(confirmed), "Couldn't save that choice. Try again.")
          }
          onDecision={(id, value) => void run(id, () => session.answer(id, value), "Couldn't save that choice.")}
          onDeploy={deployTo}
          onDismissSecret={async (name, dismissed) => {
            await run(
              `dismiss-${name}`,
              () => session.dismissSecret(name, dismissed),
              dismissed
                ? "Couldn't remove that secret from config. Try again."
                : "Couldn't add that secret back to config. Try again."
            );
          }}
          onEditFile={() => go('review')}
          onLoadEnvironment={session.readEnvironmentValues}
          onRecheck={async () => {
            await run('recheck', () => session.recheck(), "Couldn't run the check. Try again.");
          }}
          onRegion={(region) => void run('region', () => session.setRegion(region), "Couldn't switch to that region.")}
          onSecret={async (name, value, replace) => {
            try {
              const next = await session.setSecret(name, value, replace);
              return next.secrets?.set.includes(name) === true && next.secrets.failures?.[name] === undefined;
            } catch (error) {
              setActionFailure({
                action: 'secret',
                text: error instanceof SessionError ? error.message : "Couldn't save the secret. Try again."
              });
              return false;
            }
          }}
          onStageChange={setStage}
          stage={stage}
          state={state}
        />
      )}
      {screen === 'failed' && model !== undefined && deployment !== undefined && (
        <DeployFailedStep
          accountActions={accountActions}
          busy={busy}
          model={model}
          onBackToDeploy={() => go('deploy')}
          onBackToFile={(line) => {
            setFileLine(line);
            go('review');
          }}
          isStopped={isStopped}
          onDeployAgain={() => deployAgain(deployment.stage, deployment.region)}
          onAwsSignIn={(action) =>
            void run('aws-sign-in', () => session.signInToAws(action), "Couldn't start AWS sign-in.")
          }
          state={state}
        />
      )}
      {(screen === 'deploying' || screen === 'live') && model !== undefined && (
        <RunStep
          busy={busy}
          isStopped={isStopped}
          model={model}
          onConnectCodingAgent={() =>
            void run(
              'coding-agent',
              () => session.connectCodingAgent(),
              `Couldn't add Stacktape to your coding agent. Try again, or run ${cli('mcp add')}.`
            )
          }
          onConnectConsole={async () => {
            let next: WizardState | undefined;
            await run(
              'console-connect',
              async () => {
                next = await session.connectConsole();
              },
              `Couldn't connect to the Console. Try again, or run ${cli('connect')}.`
            );
            return next;
          }}
          onPipeline={(pipelineStage, region) =>
            void run(
              'pipeline',
              () => session.pipeline(pipelineStage, region),
              "Couldn't create the pipeline file. Check that your project folder is writable, then try again."
            )
          }
          onPipelineAccess={async (newKey) => {
            let accessKey: AccessKey | undefined;
            await run(
              'pipeline-access',
              async () => {
                ({ accessKey } = await session.pipelineAccess(newKey));
              },
              "Couldn't set up AWS access. Try again."
            );
            return accessKey;
          }}
          onRecheck={accountActions.onRecheck}
          onSignIn={accountActions.onSignIn}
          state={state}
        />
      )}
    </Frame>
  );
}

/** The bottom bar once the CLI has stopped. The deploy's own screens have none: they say themselves what is true. */
function Stopped({
  state,
  screen,
  stage,
  go
}: {
  state: WizardState;
  screen: Screen;
  stage: string;
  go: (step: Step) => void;
}): ReactNode {
  const file = state.configFile;
  switch (screen) {
    case 'start':
    case 'analyze':
    case 'analyze-failed':
      return (
        <StoppedBar text="Run it again in your terminal to start over.">
          <CommandLine command={cli('init')} fill label="Copy command" />
        </StoppedBar>
      );
    case 'review':
      if (state.deployment !== undefined) {
        return (
          <StoppedBar text="This doesn't undo or cancel anything on AWS.">
            <Button onClick={() => go('run')} variant="primary">
              Go to deploy page
            </Button>
          </StoppedBar>
        );
      }
      break;
    case 'deploy':
      if (file !== undefined) {
        return (
          <StoppedBar text={`${file.filename} is saved. You can deploy from your terminal.`}>
            <CopyButton
              label="Copy deploy command"
              value={stackCommand('deploy', {
                configPath: file.filename,
                projectName: state.projectName,
                stage: stage || 'dev',
                region: state.region ?? file.region ?? '',
                awsAccount: state.awsAccount,
                profile: state.awsProfiles?.selected
              })}
              variant="primary"
            />
          </StoppedBar>
        );
      }
      break;
    default:
      return null;
  }
  // Review, and Deploy while its file is being saved again: what was decided here is nowhere but on this page.
  const edit = state.configEdit;
  const text = edit?.typescript ?? edit?.yaml ?? state.composition?.configText?.yaml ?? '';
  const name = file?.filename ?? (edit?.typescript === undefined ? 'stacktape.yml' : 'stacktape.ts');
  return file !== undefined ? (
    <StoppedBar text={`${file.filename} is saved. Run this command to start over.`}>
      <CommandLine command={cli('init')} fill label="Copy command" />
    </StoppedBar>
  ) : (
    <StoppedBar text="Your config wasn't saved. Copy it before you close this page.">
      <CopyButton label={`Copy ${name}`} value={text} variant="primary" />
    </StoppedBar>
  );
}

/**
 * The page before the session answers. The local server answers within a few frames, so the line shows only when it
 * does not: a flash of it before the first screen read as a loading step.
 */
function Connecting() {
  const [isSlow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 600);
    return () => clearTimeout(timer);
  }, []);
  if (!isSlow) return null;
  return (
    <div className="w-enter flex min-h-[50dvh] items-center justify-center gap-3 text-[var(--w-muted)]">
      <Spinner /> Connecting to stacktape init…
    </div>
  );
}
