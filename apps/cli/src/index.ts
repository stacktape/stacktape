import { publicCommandName } from './config/cli/public-names';
import type { RunCommandOptions } from '@application-services/global-state-manager/types';
import type { StacktapeCommand } from 'src/config/cli/types';
import { announcementsManager } from '@application-services/announcements-manager';
import { applicationManager } from '@application-services/application-manager';
import { commandLifecycle, type HookFailure } from '@application-services/command-lifecycle';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { tuiDebug } from '@application-services/tui-manager/debug';
import { commandsWithDisabledAnnouncements } from './config/cli/commands';
import { CliError } from '@utils/errors';
import { deleteTempFolder } from '@utils/temp-files';
import { markTiming, startTiming } from '@utils/timings';
import { showTelemetryNoticeOnce } from '@utils/telemetry-notice';

/**
 * How each command presents itself in an interactive terminal.
 *
 *   progress — mounts the phase/event progress TUI before the executor runs.
 *              `phases` picks the phase-bar preset; omitted = simple mode
 *              (events stream without phase structure). Remote deploy runners
 *              switch preset at runtime via setPhasePreset().
 *   none     — no TUI is mounted by the dispatcher: plain messages, tables and
 *              prompts only. Commands with their own UI (dev dashboard,
 *              interactive launcher) or that take over the terminal
 *              (bastion/container sessions, mcp) also belong here; some of
 *              them (dev, mcp:add) mount a TUI themselves mid-flow.
 *
 * Exhaustive on purpose: adding a command forces an explicit decision here.
 */
type CommandUi = { ui: 'progress'; phases?: 'deploy' | 'delete' } | { ui: 'none' };

const commandUi: Record<StacktapeCommand, CommandUi> = {
  deploy: { ui: 'progress', phases: 'deploy' },
  delete: { ui: 'progress', phases: 'delete' },
  rollback: { ui: 'progress', phases: 'deploy' },
  'cf:rollback': { ui: 'progress' },
  package: { ui: 'progress' },
  diff: { ui: 'progress' },
  validate: { ui: 'progress' },
  synth: { ui: 'none' },
  'script:run': { ui: 'progress' },
  'deployment-script:run': { ui: 'progress' },
  'bucket:sync': { ui: 'progress' },
  'info:stack': { ui: 'progress' },
  dev: { ui: 'none' },
  'dev:stop': { ui: 'none' },
  'dev:network': { ui: 'none' },
  'dev:network:delete': { ui: 'none' },
  tunnel: { ui: 'none' },
  'tunnel:list': { ui: 'none' },
  'tunnel:delete': { ui: 'none' },
  help: { ui: 'none' },
  version: { ui: 'none' },
  login: { ui: 'none' },
  logout: { ui: 'none' },
  connect: { ui: 'none' },
  upgrade: { ui: 'none' },
  init: { ui: 'none' },
  'defaults:configure': { ui: 'none' },
  'defaults:list': { ui: 'none' },
  'aws-profile:create': { ui: 'none' },
  'aws-profile:delete': { ui: 'none' },
  'aws-profile:update': { ui: 'none' },
  'aws-profile:list': { ui: 'none' },
  'org:create': { ui: 'none' },
  'org:list': { ui: 'none' },
  'org:delete': { ui: 'none' },
  'project:create': { ui: 'none' },
  'project:delete': { ui: 'none' },
  'project:list': { ui: 'none' },
  'alarms:export': { ui: 'none' },
  'info:whoami': { ui: 'none' },
  'ai:connect': { ui: 'none' },
  'ai:disconnect': { ui: 'none' },
  'info:operations': { ui: 'none' },
  'info:stacks': { ui: 'none' },
  cost: { ui: 'none' },
  mcp: { ui: 'none' },
  'mcp:add': { ui: 'none' },
  'mcp:remove': { ui: 'none' },
  'param:get': { ui: 'none' },
  'secret:set': { ui: 'none' },
  'secret:delete': { ui: 'none' },
  'secret:get': { ui: 'none' },
  incidents: { ui: 'none' },
  'incidents:show': { ui: 'none' },
  'incidents:watch': { ui: 'none' },
  'incidents:ack': { ui: 'none' },
  'incidents:resolve': { ui: 'none' },
  'errors:list': { ui: 'none' },
  'errors:resolve': { ui: 'none' },
  'errors:ignore': { ui: 'none' },
  'errors:reopen': { ui: 'none' },
  logs: { ui: 'none' },
  alarms: { ui: 'none' },
  metrics: { ui: 'none' },
  'container:exec': { ui: 'none' },
  'query:sql': { ui: 'none' },
  'aws:call': { ui: 'none' },
  'query:dynamodb': { ui: 'none' },
  'query:redis': { ui: 'none' },
  'query:opensearch': { ui: 'none' },
  'bastion:session': { ui: 'none' },
  'bastion:tunnel': { ui: 'none' },
  'container:session': { ui: 'none' },
  'domain:add': { ui: 'none' },
  'cf-module:update': { ui: 'none' },
  'stage:status': { ui: 'none' },
  'stage:sleep': { ui: 'none' },
  'stage:wake': { ui: 'none' },
  'database:resize': { ui: 'none' },
  'workflow:start': { ui: 'none' },
  'workflow:runs': { ui: 'none' },
  'workflow:show': { ui: 'none' },
  'workflow:stop': { ui: 'none' },
  'workflow:resume': { ui: 'none' },
  'workflow:rerun': { ui: 'none' },
  'workflow:approve': { ui: 'none' },
  'workflow:reject': { ui: 'none' },
  'database:proposals': { ui: 'none' },
  'database:approve': { ui: 'none' },
  'database:reject': { ui: 'none' },
  'spend:list': { ui: 'none' },
  'spend:approve': { ui: 'none' },
  'spend:reject': { ui: 'none' },
  'spend:undo': { ui: 'none' }
};

export const runCommand = async (opts: RunCommandOptions, bootstrapError?: unknown) => {
  // Spawned by a coding agent as its MCP server, not invoked by a person. Triggered by environment
  // rather than by a subcommand so it needs no entry in the command registry and cannot be reached
  // by anyone reading `--help`; it speaks MCP on stdout and would be meaningless to a human.
  if (process.env.STACKTAPE_INIT_MCP === '1') {
    const { runInitMcpServer } = await import('./init/mcp/bin');
    await runInitMcpServer();
    return null;
  }

  // `stacktape mcp` speaks MCP on stdout. Reserve it before anything configures output, so startup and completion
  // lines go to stderr instead of corrupting the protocol stream.
  if (opts.commands[0] === 'mcp') {
    const { reserveStdoutForProtocol } = await import('./commands/mcp/protocol-stdout');
    reserveStdoutForProtocol();
  }

  let commandResult: any = null;
  let completedCommandError: Error | undefined;
  try {
    await applicationManager.init();
    const isAgentInvocation = opts.args.agent || opts.args.agentPort !== undefined;
    const requestedOutputMode = opts.args.outputFormat || (isAgentInvocation ? 'jsonl' : undefined);
    if (requestedOutputMode && ['jsonl', 'plain', 'tty'].includes(requestedOutputMode)) {
      tuiManager.setOutputFormat(requestedOutputMode);
    }
    if (opts.args.ui) tuiManager.setTtyView(opts.args.ui);
    // Output must be configured before argument validation so early failures use the requested machine format.
    tuiManager.init({ logLevel: opts.args.logLevel, quiet: opts.args.quiet });
    if (bootstrapError) throw bootstrapError;
    for (const warning of opts.warnings ?? []) tuiManager.warn(warning);
    const endDeleteTemp = startTiming('command:delete-temp-folder');
    await deleteTempFolder();
    endDeleteTemp();
    const endGlobalState = startTiming('command:init-global-state');
    await globalStateManager.init(opts);
    endGlobalState();
    await showTelemetryNoticeOnce();
    await commandLifecycle.init();
    const command = globalStateManager.command;
    if (['deploy', 'delete', 'rollback', 'package', 'synth', 'diff', 'validate'].includes(command)) {
      const { installCodeSwap } = await import('./domain/code-swap/install');
      installCodeSwap();
    }
    const showsNotices = !commandsWithDisabledAnnouncements.includes(command) && tuiManager.mode !== 'jsonl';
    await announcementsManager.init({ enabled: showsNotices });
    const ui = commandUi[command];
    if (ui.ui === 'progress') {
      tuiDebug('MAIN', 'starting TUI', { command: globalStateManager.command, phases: ui.phases });
      tuiManager.start({ phases: ui.phases });
    }
    const endLoadCommand = startTiming('command:load-module', { command });
    const executor = await getCommandExecutor(globalStateManager.command);
    endLoadCommand();
    const endExecute = startTiming('command:execute', { command });
    commandResult = await executor();
    endExecute();
    // A deployment that ran its hooks is finished and live. A failing `afterDeploy` hook therefore fails the command
    // without reporting or cleaning up the deployment as failed.
    let failedAfterDeployHook: HookFailure | undefined;
    try {
      await commandLifecycle.processHooks({ captureType: 'FINISH' });
    } catch (error) {
      if (globalStateManager.command !== 'deploy' || !commandLifecycle.failedHook) throw error;
      failedAfterDeployHook = commandLifecycle.failedHook;
    }

    tuiManager.commitPendingCompletion({ failedHookName: failedAfterDeployHook?.scriptName });

    const endFinalActions = startTiming('command:final-actions');
    await commandLifecycle.processFinalActions();
    endFinalActions();

    const hookFailures = commandLifecycle.hookFailures.map(({ hookEvent, scriptName, error }) => ({
      hookEvent,
      scriptName,
      message: error instanceof Error ? error.message : `${error}`
    }));

    if (failedAfterDeployHook) {
      const { scriptName, error } = failedAfterDeployHook;
      const returnableError = await applicationManager.failAfterCompletedCommand(
        new CliError({
          category: 'HOOK',
          code: 'AFTER_DEPLOY_HOOK_FAILED',
          message: `The deployment finished, but the afterDeploy hook ${scriptName} failed.\n${error instanceof Error ? error.message : `${error}`}`,
          hints: [
            'The stack is deployed and runs the new version. Nothing was rolled back, and hooks listed after this one did not run.',
            `Fix the problem, then run the script again with \`stacktape ${publicCommandName('script:run')} --scriptName ${scriptName}\`.`,
            'If a failure of this hook should not fail the deploy, set `onFailure: continue` on it.'
          ],
          cause: error
        })
      );
      completedCommandError = returnableError;
      // Loaded only on failure, like the report of a failed command below.
      const { notificationManager } = await import('@domain-services/notification-manager');
      await notificationManager.reportFailedAfterDeployHook({
        scriptName,
        errorMessage: error instanceof Error ? error.message : `${error}`
      });
      const errorDetails = (returnableError as any).details || {};
      tuiManager.emitJsonlResult({
        ok: false,
        code: errorDetails.code || 'AFTER_DEPLOY_HOOK_FAILED',
        message: returnableError.message,
        data: {
          ...(commandResult !== undefined ? { result: commandResult } : {}),
          failedHook: { hookEvent: 'afterDeploy', scriptName },
          ...(hookFailures.length ? { hookFailures } : {}),
          ...(errorDetails.hints ? { hints: errorDetails.hints } : {})
        }
      });
      throw returnableError;
    }

    tuiDebug('MAIN', 'success path — calling tuiManager.stop()');
    const endStopOutput = startTiming('command:stop-output');
    await tuiManager.stop();
    endStopOutput();

    await applicationManager.cleanUpAfterSuccess();
    if (showsNotices) {
      announcementsManager.printNotices();
    }

    tuiManager.emitJsonlResult({
      ok: true,
      code: 'OK',
      message: `${publicCommandName(globalStateManager.command)} completed`,
      ...((commandResult !== undefined || hookFailures.length) && {
        data: {
          ...(commandResult !== undefined ? { result: commandResult } : {}),
          ...(hookFailures.length ? { hookFailures } : {})
        }
      })
    });
  } catch (err) {
    // Already reported: the command's own work succeeded.
    if (completedCommandError && err === completedCommandError) throw err;
    markTiming('command:failed');
    tuiDebug('MAIN', 'catch block entered', {
      isInterrupted: applicationManager.isInterrupted,
      message: (err as Error)?.message?.slice(0, 200)
    });
    if (applicationManager.isInterrupted) {
      tuiManager.emitJsonlResult(applicationManager.interruptionResult());
      return;
    }
    const returnableError = await applicationManager.handleError(err);
    if (applicationManager.isInterrupted || !returnableError) {
      tuiManager.emitJsonlResult(applicationManager.interruptionResult());
      return;
    }
    const endReportError = startTiming('notifications:report-error');
    // Loaded only on failure: the notification manager's AWS dependencies would otherwise load with every command.
    const { notificationManager } = await import('@domain-services/notification-manager');
    await notificationManager.reportError(returnableError.stack || returnableError.message || String(returnableError));
    endReportError();
    // stop() already called (and awaited) inside handleError() — no need to call again
    const errorDetails = (returnableError as any).details || {};
    tuiManager.emitJsonlResult({
      ok: false,
      code: errorDetails.code || 'INTERNAL_ERROR',
      message: returnableError.message || 'Command failed',
      data: {
        ...errorDetails.data,
        ...(errorDetails.errorId ? { errorId: errorDetails.errorId } : {}),
        ...(errorDetails.hints ? { hints: errorDetails.hints } : {})
      }
    });
    throw returnableError;
  } finally {
    // A notices refresh still in flight must not outlive the command or keep the process running.
    announcementsManager.stop();
  }
};

type CommandExecutor = () => unknown;

/**
 * Keep command modules out of the startup path. Bun embeds these dynamic imports in the compiled executable and only
 * initializes the module selected by the parsed command. The exhaustive record makes a new command fail typechecking
 * until it gets a loader.
 */
const commandLoaders = {
  synth: async () => (await import('./commands/synth')).commandSynth,
  validate: async () => (await import('./commands/validate')).commandValidate,
  'defaults:configure': async () => (await import('./commands/defaults-configure')).commandDefaultsConfigure,
  'defaults:list': async () => (await import('./commands/defaults-list')).commandDefaultsList,
  'aws-profile:create': async () => (await import('./commands/aws-profile-create')).commandAwsProfileCreate,
  'aws-profile:delete': async () => (await import('./commands/aws-profile-delete')).commandAwsProfileDelete,
  'aws-profile:update': async () => (await import('./commands/aws-profile-update')).commandAwsProfileUpdate,
  'aws-profile:list': async () => (await import('./commands/aws-profile-list')).commandAwsProfileList,
  delete: async () => (await import('./commands/delete')).commandDelete,
  deploy: async () => (await import('./commands/deploy')).commandDeploy,
  'deployment-script:run': async () => (await import('./commands/deployment-script-run')).commandDeploymentScriptRun,
  'domain:add': async () => (await import('./commands/domain-add')).commandDomainAdd,
  help: async () => (await import('./commands/help')).commandHelp,
  init: async () => (await import('./commands/init')).commandInit,
  dev: async () => (await import('./commands/dev')).commandDev,
  'dev:stop': async () => (await import('./commands/dev-stop')).commandDevStop,
  'dev:network': async () => (await import('./commands/dev-network')).commandDevNetwork,
  'dev:network:delete': async () => (await import('./commands/dev-network')).commandDevNetworkDelete,
  tunnel: async () => (await import('./commands/tunnel')).commandTunnel,
  'tunnel:list': async () => (await import('./commands/tunnel')).commandTunnelList,
  'tunnel:delete': async () => (await import('./commands/tunnel')).commandTunnelDelete,
  package: async () => (await import('./commands/package')).commandPackage,
  diff: async () => (await import('./commands/diff')).commandDiff,
  logs: async () => (await import('./commands/logs')).commandLogs,
  alarms: async () => (await import('./commands/alarms')).commandAlarms,
  'alarms:export': async () => (await import('./commands/alarms-export')).commandAlarmsExport,
  metrics: async () => (await import('./commands/metrics')).commandMetrics,
  'container:exec': async () => (await import('./commands/container-exec')).commandContainerExec,
  'query:sql': async () => (await import('./commands/query-sql')).commandQuerySql,
  'aws:call': async () => (await import('./commands/aws-call')).commandAwsCall,
  'query:dynamodb': async () => (await import('./commands/query-dynamodb')).commandQueryDynamodb,
  'query:redis': async () => (await import('./commands/query-redis')).commandQueryRedis,
  'query:opensearch': async () => (await import('./commands/query-opensearch')).commandQueryOpensearch,
  rollback: async () => (await import('./commands/rollback')).commandRollback,
  'cf:rollback': async () => (await import('./commands/cf-rollback')).commandCfRollback,
  'secret:set': async () => (await import('./commands/secret-set')).commandSecretSet,
  'secret:delete': async () => (await import('./commands/secret-delete')).commandSecretDelete,
  'secret:get': async () => (await import('./commands/secret-get')).commandSecretGet,
  'bucket:sync': async () => (await import('./commands/bucket-sync')).commandBucketSync,
  'bastion:session': async () => (await import('./commands/bastion-session')).commandBastionSession,
  'bastion:tunnel': async () => (await import('./commands/bastion-tunnel')).commandBastionTunnel,
  'container:session': async () => (await import('./commands/container-session')).commandContainerSession,
  'cf-module:update': async () => (await import('./commands/cf-module-update')).commandCfModuleUpdate,
  'script:run': async () => (await import('./commands/script-run')).commandScriptRun,
  'param:get': async () => (await import('./commands/param-get')).commandParamGet,
  'info:stacks': async () => (await import('./commands/info-stacks')).commandInfoStacks,
  cost: async () => (await import('./commands/cost')).commandCost,
  version: async () => (await import('./commands/version')).commandVersion,
  login: async () => (await import('./commands/login')).commandLogin,
  logout: async () => (await import('./commands/logout')).commandLogout,
  connect: async () => (await import('./commands/connect')).commandConnect,
  'org:create': async () => (await import('./commands/org-create')).commandOrgCreate,
  'org:list': async () => (await import('./commands/org-list')).commandOrgList,
  'org:delete': async () => (await import('./commands/org-delete')).commandOrgDelete,
  'project:create': async () => (await import('./commands/project-create')).commandProjectCreate,
  'project:delete': async () => (await import('./commands/project-delete')).commandProjectDelete,
  'project:list': async () => (await import('./commands/project-list')).commandProjectList,
  upgrade: async () => (await import('./commands/upgrade')).commandUpgrade,
  'info:whoami': async () => (await import('./commands/info-whoami')).commandInfoWhoami,
  'ai:connect': async () => (await import('./commands/ai-connect')).commandAiConnect,
  'ai:disconnect': async () => (await import('./commands/ai-disconnect')).commandAiDisconnect,
  'info:operations': async () => (await import('./commands/info-operations')).commandInfoOperations,
  incidents: async () => (await import('./commands/incidents-list')).commandIncidentsList,
  'incidents:show': async () => (await import('./commands/incidents-show')).commandIncidentsShow,
  'incidents:watch': async () => (await import('./commands/incidents-watch')).commandIncidentsWatch,
  'incidents:ack': async () => (await import('./commands/incidents-ack')).commandIncidentsAck,
  'incidents:resolve': async () => (await import('./commands/incidents-resolve')).commandIncidentsResolve,
  'errors:list': async () => (await import('./commands/errors-list')).commandErrorsList,
  'errors:resolve': async () => (await import('./commands/errors-resolve')).commandErrorsResolve,
  'errors:ignore': async () => (await import('./commands/errors-ignore')).commandErrorsIgnore,
  'errors:reopen': async () => (await import('./commands/errors-reopen')).commandErrorsReopen,
  'info:stack': async () => (await import('./commands/info-stack')).commandInfoStack,
  mcp: async () => (await import('./commands/mcp')).commandMcp,
  'mcp:add': async () => (await import('./commands/mcp-add')).commandMcpAdd,
  'mcp:remove': async () => (await import('./commands/mcp-add')).commandMcpRemove,
  'stage:status': async () => (await import('./commands/stage')).commandStageStatus,
  'stage:sleep': async () => (await import('./commands/stage')).commandStageSleep,
  'stage:wake': async () => (await import('./commands/stage')).commandStageWake,
  'database:resize': async () => (await import('./commands/database-resize')).commandDatabaseResize,
  'workflow:start': async () => (await import('./commands/workflow')).commandWorkflowStart,
  'workflow:runs': async () => (await import('./commands/workflow')).commandWorkflowRuns,
  'workflow:show': async () => (await import('./commands/workflow')).commandWorkflowShow,
  'workflow:stop': async () => (await import('./commands/workflow')).commandWorkflowStop,
  'workflow:resume': async () => (await import('./commands/workflow')).commandWorkflowResume,
  'workflow:rerun': async () => (await import('./commands/workflow')).commandWorkflowRerun,
  'workflow:approve': async () => (await import('./commands/workflow')).commandWorkflowApprove,
  'workflow:reject': async () => (await import('./commands/workflow')).commandWorkflowReject,
  'database:proposals': async () => (await import('./commands/database-resize/proposals')).commandDatabaseProposals,
  'database:approve': async () => (await import('./commands/database-resize/proposals')).commandDatabaseApprove,
  'database:reject': async () => (await import('./commands/database-resize/proposals')).commandDatabaseReject,
  'spend:list': async () => (await import('./commands/spend')).commandSpendList,
  'spend:approve': async () => (await import('./commands/spend')).commandSpendApprove,
  'spend:reject': async () => (await import('./commands/spend')).commandSpendReject,
  'spend:undo': async () => (await import('./commands/spend')).commandSpendUndo
} satisfies Record<StacktapeCommand, () => Promise<CommandExecutor>>;

const getCommandExecutor = (command: StacktapeCommand): Promise<CommandExecutor> => commandLoaders[command]();
