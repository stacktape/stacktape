import type {
  Hook,
  HookStatus,
  LocalResource,
  LogEntry,
  RebuildStep,
  ResourceStatus,
  SetupStep,
  SetupStepStatus,
  Workload,
  WorkloadType
} from './types';
import { applicationManager } from '@application-services/application-manager';
import { tuiManager } from '@application-services/tui-manager';
import { formatSectionHeaderLine } from '../format/blocks';
import { TtyRuntime } from '../runtime/lifecycle';
import { setSpinnerDevTuiActive } from '../spinner';
import { formatDuration, normalizeLogLines, resetWorkloadColors } from './utils';
import { devTuiState } from './state';
import { agentLog } from 'src/commands/dev/agent-logger';
import { reportDevStartup } from 'src/commands/dev/startup-progress';
import { formatIsoLocalTime } from '@utils/formatting';
import { withHintLines } from '@utils/errors';

type RebuildHandler = (workloadName: string | null) => Promise<void>;
type ReadyHandler = () => void;
type DevPhase = 'startup' | 'running' | 'rebuilding';

interface DevTuiRendererInterface {
  start: () => void;
  stop: () => void | Promise<void>;
}

class DevTuiRenderer {
  private runtime = new TtyRuntime();
  private rebuildHandler: RebuildHandler | null = null;
  private quitHandler: (() => void) | null = null;
  private errorHandler: ((error: Error) => void) | null = null;

  setHandlers(config: { onRebuild?: RebuildHandler; onQuit?: () => void; onRenderError?: (error: Error) => void }) {
    this.rebuildHandler = config.onRebuild || null;
    this.quitHandler = config.onQuit || null;
    this.errorHandler = config.onRenderError || null;
  }

  start() {
    this.runtime.start(
      async () => {
        // OpenTUI process configuration must run before view modules evaluate.
        const { createOpenTuiApp } = await import('../runtime/opentui');
        const { DevDashboard } = await import('./views/dashboard');

        const rebuildHandler = this.rebuildHandler;
        const quitHandler = this.quitHandler;
        const errorHandler = this.errorHandler;

        return createOpenTuiApp(
          () =>
            DevDashboard({
              onRebuild: (name: string | null) => {
                void rebuildHandler?.(name);
              },
              onQuit: () => {
                quitHandler?.();
              },
              onRenderError: (error: Error) => {
                errorHandler?.(error);
              }
            }),
          { screenMode: 'alternate-screen', useMouse: true, forceFullRenders: true }
        );
      },
      {
        onStartError: (err) => {
          console.error('Failed to start dev TUI renderer:', err?.message || err);
          this.errorHandler?.(err);
        }
      }
    );
  }

  async stop() {
    await this.runtime.stop();
  }

  suspend() {
    this.runtime.suspend();
  }

  resume() {
    this.runtime.resume();
  }
}

class DevTuiNonTtyRenderer implements DevTuiRendererInterface {
  private printedItems = new Set<string>();
  private unsubscribe: (() => void) | null = null;

  start() {
    this.printedItems.clear();
    this.unsubscribe = devTuiState.subscribe(() => this.render());
    this.render();
  }

  stop() {
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
    this.render();
  }

  render() {
    const state = devTuiState.getState();
    this.renderLocalResources(state.localResources);
    this.renderSetupSteps(state.setupSteps);
    this.renderHooks(state.hooks);
    this.renderWorkloads(state.workloads);
  }

  private log(message: string) {
    console.info(message);
  }

  private renderLocalResources(resources: LocalResource[]) {
    for (const r of resources) {
      const key = `local-${r.name}-${r.status}`;
      if (this.printedItems.has(key)) continue;

      if (r.status === 'starting') {
        this.log(`[i] Local resource "${r.name}" (${r.type}): starting`);
        this.printedItems.add(key);
      } else if (r.status === 'running') {
        const port = r.port ? ` on localhost:${r.port}` : '';
        this.log(`[+] Local resource "${r.name}" (${r.type}): running${port}`);
        this.printedItems.add(key);
      } else if (r.status === 'error') {
        this.log(`[x] Local resource "${r.name}" (${r.type}): error - ${r.error || 'Failed'}`);
        this.printedItems.add(key);
      }
    }
  }

  private renderSetupSteps(steps: SetupStep[]) {
    for (const step of steps) {
      const key = `setup-${step.id}-${step.status}`;
      if (this.printedItems.has(key)) continue;

      if (step.status === 'running') {
        this.log(`[i] Setup "${step.label}": running`);
        this.printedItems.add(key);
      } else if (step.status === 'done') {
        const detail = step.detail ? ` - ${step.detail}` : '';
        this.log(`[+] Setup "${step.label}": done${detail}`);
        this.printedItems.add(key);
      } else if (step.status === 'skipped') {
        this.log(`[-] Setup "${step.label}": skipped`);
        this.printedItems.add(key);
      }
    }
  }

  private renderHooks(hooks: Hook[]) {
    for (const hook of hooks) {
      const key = `hook-${hook.name}-${hook.status}`;
      if (this.printedItems.has(key)) continue;

      if (hook.status === 'running') {
        this.log(`[i] Hook "${hook.name}": running`);
        this.printedItems.add(key);
      } else if (hook.status === 'success') {
        const duration = hook.duration ? ` (${formatDuration(hook.duration)})` : '';
        this.log(`[+] Hook "${hook.name}": success${duration}`);
        this.printedItems.add(key);
      } else if (hook.status === 'error') {
        this.log(`[x] Hook "${hook.name}": error - ${hook.error || 'Failed'}`);
        this.printedItems.add(key);
      }
    }
  }

  private renderWorkloads(workloads: Workload[]) {
    for (const w of workloads) {
      const key = `workload-${w.name}-${w.status}`;
      if (this.printedItems.has(key)) continue;

      if (w.status === 'starting') {
        const msg = w.statusMessage ? ` - ${w.statusMessage}` : '';
        this.log(`[i] Workload "${w.name}" (${w.type}): starting${msg}`);
        this.printedItems.add(key);
      } else if (w.status === 'running') {
        const url = w.url ? ` at ${w.url}` : '';
        const publicAt = w.publicUrl ? `, public at ${w.publicUrl}` : '';
        const size = w.size ? ` [${w.size}]` : '';
        this.log(`[+] Workload "${w.name}" (${w.type}): running${url}${publicAt}${size}`);
        this.printedItems.add(key);
      } else if (w.status === 'error') {
        this.log(`[x] Workload "${w.name}" (${w.type}): error - ${w.error || 'Failed'}`);
        this.printedItems.add(key);
      }
    }
  }
}

class DevTuiManager {
  private renderer: DevTuiRenderer | DevTuiNonTtyRenderer | null = null;
  private rebuildHandler: RebuildHandler | null = null;
  private readyHandler: ReadyHandler | null = null;
  private isRunning = false;
  private phase: DevPhase = 'startup';
  private workloadTypes: Map<string, WorkloadType> = new Map();
  private localResourceStatusSignatures: Map<string, string> = new Map();
  private setupStepStatusSignatures: Map<string, string> = new Map();
  private workloadStatusSignatures: Map<string, string> = new Map();
  /** What was last reported of each workload's status, without the request error a running frontend printed. */
  private workloadReportSignatures: Map<string, string> = new Map();
  private hookStatusSignatures: Map<string, string> = new Map();
  private _agentMode = false;

  start(config: { projectName: string; stageName: string; onReady?: ReadyHandler; agentMode?: boolean }) {
    if (this.isRunning) return;

    this.isRunning = true;
    this.phase = 'startup';
    this.readyHandler = config.onReady || null;
    this._agentMode = config.agentMode ?? false;
    this.localResourceStatusSignatures.clear();
    this.setupStepStatusSignatures.clear();
    this.workloadStatusSignatures.clear();
    this.workloadReportSignatures.clear();
    this.hookStatusSignatures.clear();

    tuiManager.setDevTuiActive(true);
    setSpinnerDevTuiActive(true);

    resetWorkloadColors();
    devTuiState.init({
      projectName: config.projectName,
      stageName: config.stageName
    });
  }

  startRenderer() {
    if (this.renderer) return;

    if (this.plainOutput) {
      this.renderer = new DevTuiNonTtyRenderer();
    } else {
      const ttyRenderer = new DevTuiRenderer();
      ttyRenderer.setHandlers({
        onRebuild: async (name: string | null) => {
          await this.rebuildHandler?.(name);
        },
        onQuit: () => {
          void applicationManager.handleExitSignal('SIGINT');
        },
        onRenderError: (error: Error) => {
          console.error('Dev TUI render error:', error.message);
          void this.stop();
        }
      });
      this.renderer = ttyRenderer;
    }
    this.renderer.start();
  }

  get agentMode(): boolean {
    return this._agentMode;
  }

  /**
   * Plain lines instead of the full-screen interface: in agent mode, and whenever stdout is not a terminal (CI,
   * `| tee`, a coding agent's shell), where the interface would write its terminal queries and redraws into the pipe.
   */
  private get plainOutput(): boolean {
    return this._agentMode || !process.stdout.isTTY;
  }

  async stop() {
    if (this.renderer) {
      await this.renderer.stop();
      this.renderer = null;
    }
    this.isRunning = false;
    this.phase = 'startup';
    this.localResourceStatusSignatures.clear();
    this.setupStepStatusSignatures.clear();
    this.workloadStatusSignatures.clear();
    this.workloadReportSignatures.clear();
    this.hookStatusSignatures.clear();
    devTuiState.reset();
    tuiManager.setDevTuiActive(false);
    setSpinnerDevTuiActive(false);
  }

  get running(): boolean {
    return this.isRunning;
  }

  get inStartupPhase(): boolean {
    return this.phase === 'startup';
  }

  transitionToRunning() {
    if (this.phase === 'running') return;

    this.phase = 'running';
    devTuiState.setPhase('running');

    const runningCount = devTuiState.getState().workloads.filter((w) => w.status === 'running').length;
    this.pushStatus('success', `Dev mode ready — ${runningCount} workload${runningCount === 1 ? '' : 's'} running`);

    if (this.readyHandler) {
      this.readyHandler();
    }

    if (this.plainOutput) {
      this.printAgentRunningSummary();
    }
  }

  private printAgentRunningSummary() {
    const state = devTuiState.getState();
    const runningWorkloads = state.workloads.filter((w) => w.status === 'running');
    const failedWorkloads = state.workloads.filter((w) => w.status === 'error');

    console.info('');
    console.info(formatSectionHeaderLine(failedWorkloads.length ? 'Dev mode started with failures' : 'Dev mode ready'));
    console.info(`Workloads running: ${runningWorkloads.length}`);
    for (const workload of runningWorkloads) {
      const url = workload.url ? ` at ${workload.url}` : '';
      const publicAt = workload.publicUrl ? `, public at ${workload.publicUrl}` : '';
      console.info(`  ${workload.name} (${workload.type}): running${url}${publicAt}`);
    }
    if (failedWorkloads.length) {
      console.info(`Workloads failed: ${failedWorkloads.length}`);
      for (const workload of failedWorkloads) {
        console.info(`  ${workload.name} (${workload.type}): ${workload.error || 'unknown error'}`);
      }
    }
    console.info('');
  }

  setRebuildHandler(handler: RebuildHandler) {
    this.rebuildHandler = handler;
  }

  startRebuild(workloadNames: string[]) {
    if (this.phase === 'rebuilding') return;
    this.phase = 'rebuilding';
    agentLog('dev', `Rebuild started: ${workloadNames.join(', ')}`);

    if (this.plainOutput) {
      console.info(`[i] Rebuilding workloads: ${workloadNames.join(', ')}`);
      return;
    }

    this.pushStatus('info', `Rebuilding ${workloadNames.join(', ')}...`);
    devTuiState.startRebuild(workloadNames, this.workloadTypes);
  }

  setRebuildStep(name: string, step: RebuildStep, detail?: string) {
    if (this.phase !== 'rebuilding') return;

    if (this.plainOutput) {
      const detailStr = detail ? ` - ${detail}` : '';
      console.info(`[i] ${name}: ${step}${detailStr}`);
      return;
    }

    devTuiState.setRebuildWorkloadStep(name, step, detail);
  }

  setRebuildSize(name: string, size: string) {
    if (this.phase !== 'rebuilding') return;
    if (this.plainOutput) return;
    devTuiState.setRebuildWorkloadSize(name, size);
  }

  setRebuildDone(name: string, size?: string) {
    if (this.phase !== 'rebuilding') return;
    agentLog('dev', `Rebuild finished: ${name}${size ? ` [${size}]` : ''}`);

    if (this.plainOutput) {
      const sizeStr = size ? ` [${size}]` : '';
      console.info(`[+] ${name}: rebuild complete${sizeStr}`);
      return;
    }

    const rebuilding = devTuiState.getState().rebuildingWorkloads.find((w) => w.name === name);
    const duration = rebuilding ? ` (${formatDuration(Date.now() - rebuilding.startTime)})` : '';
    const sizeStr = size ? ` [${size}]` : '';
    this.pushStatus('success', `${name} rebuilt${sizeStr}${duration}`);
    devTuiState.setRebuildWorkloadDone(name, size);
  }

  setRebuildError(name: string, error: string) {
    if (this.phase !== 'rebuilding') return;
    agentLog('dev', `Rebuild failed: ${name}: ${error}`, 'error');

    if (this.plainOutput) {
      console.info(`[x] ${name}: rebuild failed - ${error}`);
      return;
    }

    this.pushStatus('error', `${name} rebuild failed — ${error}`);
    devTuiState.setRebuildWorkloadError(name, error);
  }

  bufferRebuildLog(source: string, message: string, level: 'info' | 'warn' | 'error' = 'info') {
    if (this.phase !== 'rebuilding') return;
    this.pushLogLines(source, 'workload', message, level);
  }

  async finishRebuild() {
    if (this.phase !== 'rebuilding') return;

    if (!this.plainOutput) {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }

    devTuiState.finishRebuild();
    this.phase = 'running';
  }

  get inRebuildPhase(): boolean {
    return this.phase === 'rebuilding';
  }

  addLocalResource(resource: { name: string; type: LocalResource['type'] }) {
    devTuiState.addLocalResource(resource);
  }

  setLocalResourceStatus(
    name: string,
    status: ResourceStatus,
    extras?: { port?: number; host?: string; connectionString?: string; error?: string }
  ) {
    const signature = JSON.stringify({ status, extras: extras || null });
    if (this.localResourceStatusSignatures.get(name) === signature) return;
    this.localResourceStatusSignatures.set(name, signature);
    devTuiState.setLocalResourceStatus(name, status, extras);

    const resource = devTuiState.getState().localResources.find((r) => r.name === name);
    const type = resource?.type || 'resource';
    this.reportResourceStatus('DEV_DATABASE', `Local ${type} ${name}`, name, status, {
      ...extras,
      url: extras?.port ? `localhost:${extras.port}` : undefined
    });
    if (status === 'running') {
      const port = extras?.port ? ` on localhost:${extras.port}` : '';
      this.pushStatus('success', `Local ${type} "${name}" running${port}`);
    } else if (status === 'error') {
      this.pushStatus('error', `Local ${type} "${name}" failed — ${extras?.error || 'unknown error'}`);
    }
  }

  addSetupStep(id: string, label: string) {
    devTuiState.addSetupStep({ id, label });
  }

  setSetupStepStatus(id: string, status: SetupStepStatus, detail?: string) {
    const signature = JSON.stringify({ status, detail: detail || null });
    if (this.setupStepStatusSignatures.get(id) === signature) return;
    const firstReport = !this.setupStepStatusSignatures.has(id);
    this.setupStepStatusSignatures.set(id, signature);
    devTuiState.setSetupStepStatus(id, status, detail);

    const step = devTuiState.getState().setupSteps.find((s) => s.id === id);
    const label = step?.label || id;
    if (status !== 'pending') {
      reportDevStartup({
        step: id === 'dev-box' ? 'DEV_BOX' : 'DEV_SESSION',
        key: id,
        status: status === 'running' ? (firstReport ? 'started' : 'running') : 'completed',
        message: `${label}: ${status === 'running' ? detail || 'running' : status}${status !== 'running' && detail ? ` (${detail})` : ''}`
      });
    }
    if (status === 'done') {
      this.pushStatus('success', `${label}${detail ? ` — ${detail}` : ''}`);
    } else if (status === 'skipped') {
      this.pushStatus('info', `${label} — skipped`);
    }
  }

  addWorkload(workload: { name: string; type: WorkloadType; hostingContentType?: string; publicUrl?: string }) {
    devTuiState.addWorkload(workload);
    this.workloadTypes.set(workload.name, workload.type);
  }

  /** The public URL of a workload (`--public`), and why it does not reach this session when it does not. */
  setWorkloadPublicUrl(
    name: string,
    {
      publicUrl,
      publicUrlProblem,
      publicUrlWebSockets
    }: { publicUrl: string; publicUrlProblem?: string; publicUrlWebSockets?: boolean }
  ) {
    devTuiState.updateWorkload(name, { publicUrl, publicUrlProblem, publicUrlWebSockets });
  }

  /** ` (public at <url>)` for a workload with a public URL, for messages that name where it runs. */
  private publicSuffix(name: string) {
    const publicUrl = devTuiState.getState().workloads.find((workload) => workload.name === name)?.publicUrl;
    return publicUrl ? `, public at ${publicUrl}` : '';
  }

  setWorkloadStatus(
    name: string,
    status: ResourceStatus,
    extras?: {
      url?: string;
      port?: number;
      statusMessage?: string;
      error?: string;
      hints?: string[];
      size?: string;
      /** The last error a running frontend printed; see `Workload.requestError`. */
      requestError?: string;
    }
  ) {
    const signature = JSON.stringify({ status, extras: extras || null });
    if (this.workloadStatusSignatures.get(name) === signature) return;
    this.workloadStatusSignatures.set(name, signature);
    // Hints belong to the error they come with, and a request error to the server that printed it; a status without
    // them clears the previous ones.
    devTuiState.setWorkloadStatus(name, status, { hints: undefined, requestError: undefined, ...extras });
    // A request that failed or succeeded since does not change whether the workload runs: nothing to report.
    const { requestError: _requestError, ...reported } = extras ?? {};
    const reportSignature = JSON.stringify({ status, extras: reported });
    if (this.workloadReportSignatures.get(name) === reportSignature) return;
    this.workloadReportSignatures.set(name, reportSignature);
    this.reportResourceStatus('DEV_WORKLOAD', `Workload ${name}`, name, status, extras);

    if (status === 'running') {
      const url = extras?.url ? ` at ${extras.url}` : '';
      const size = extras?.size ? ` [${extras.size}]` : '';
      this.pushStatus('success', `${name} running${url}${this.publicSuffix(name)}${size}`);
    } else if (status === 'error') {
      this.pushStatus('error', `${name} failed — ${extras?.error || 'unknown error'}`);
    }
  }

  addHook(hook: { name: string }) {
    devTuiState.addHook(hook);
  }

  setHookStatus(name: string, status: HookStatus, extras?: { duration?: number; message?: string; error?: string }) {
    const signature = JSON.stringify({ status, extras: extras || null });
    if (this.hookStatusSignatures.get(name) === signature) return;
    this.hookStatusSignatures.set(name, signature);
    devTuiState.setHookStatus(name, status, extras);

    if (status === 'success') {
      const duration = extras?.duration ? ` (${formatDuration(extras.duration)})` : '';
      this.pushStatus('success', `Hook "${name}" completed${duration}`);
    } else if (status === 'error') {
      this.pushStatus('error', `Hook "${name}" failed — ${extras?.error || 'unknown error'}`);
    }
  }

  /** `timestamp` is when the line was produced, when that is not now: a deployed function's CloudWatch event time. */
  log(source: string, message: string, level: LogEntry['level'] = 'info', timestamp?: number) {
    if (this.plainOutput) {
      agentLog(source, message, level === 'debug' ? 'info' : level, timestamp);
      const time = formatIsoLocalTime(new Date());
      const levelPrefix = level === 'error' ? '[ERROR] ' : level === 'warn' ? '[WARN] ' : '';
      console.info(`${time} [${source}] ${levelPrefix}${message}`);
      return;
    }

    this.pushLogLines(source, 'workload', message, level, timestamp);
  }

  systemLog(message: string, level: LogEntry['level'] = 'info') {
    if (this.plainOutput) {
      agentLog('system', message, level === 'debug' ? 'info' : level);
      console.info(`${formatIsoLocalTime(new Date())} [system] ${message}`);
      return;
    }

    this.pushLogLines('system', 'system', message, level);
  }

  logLines(source: string, lines: string[], level: LogEntry['level'] = 'info') {
    for (const line of lines) {
      if (line.trim()) {
        this.log(source, line, level);
      }
    }
  }

  private pushLogLines(
    source: string,
    sourceType: 'workload' | 'system',
    message: string,
    level: LogEntry['level'],
    timestamp?: number
  ) {
    const lines = normalizeLogLines(message);
    for (const line of lines) {
      devTuiState.addLog({ source, sourceType, level, message: line, timestamp: Date.now() });
    }
    // Mirror to the agent JSONL log file as one entry, so a multi-line error stays one (no-op without the agent logger).
    if (lines.length) agentLog(source, lines.join('\n'), level === 'debug' ? 'info' : level, timestamp);
  }

  /** Records a workload's or local database's state change in the session log and the startup progress. */
  private reportResourceStatus(
    step: 'DEV_WORKLOAD' | 'DEV_DATABASE',
    label: string,
    name: string,
    status: ResourceStatus,
    extras?: { url?: string; statusMessage?: string; error?: string; hints?: string[] }
  ) {
    if (status === 'starting') {
      const detail = extras?.statusMessage ? `: ${extras.statusMessage}` : '';
      reportDevStartup({ step, status: 'started', resource: name, message: `${label} starting${detail}` });
    } else if (status === 'running') {
      const at = extras?.url ? ` at ${extras.url}` : '';
      const publicAt = step === 'DEV_WORKLOAD' ? this.publicSuffix(name) : '';
      reportDevStartup({ step, status: 'completed', resource: name, message: `${label} running${at}${publicAt}` });
    } else if (status === 'error') {
      reportDevStartup({
        step,
        status: 'completed',
        resource: name,
        level: 'error',
        message: `${label} failed: ${withHintLines(extras?.error || 'unknown error', extras?.hints)}`
      });
    }
  }

  private pushStatus(level: 'info' | 'success' | 'error' | 'warn', text: string) {
    devTuiState.addLog({
      source: 'stacktape',
      sourceType: 'system',
      level: level === 'success' ? 'info' : level,
      message: text,
      timestamp: Date.now()
    });
  }
}

export const devTuiManager = new DevTuiManager();
