import { setSpinnerQuiet } from './spinner';
import type { LogLevel } from 'src/config/cli/types';
import { CliError, getErrorDetails, type HandledError } from '@utils/errors';
import {
  legacyActivityFields,
  operationSession,
  selectActivityStackProgress,
  selectAgentStackProgress,
  type DeploymentPhase,
  type OperationRecord,
  type TtyView
} from '@application-services/operation-manager';
import { ARE_NOTIFICATIONS_DISABLED, IS_DEV, NOTIFICATION_MIN_DURATION_MS } from '@config';
import { tuiDebug } from './debug';
import { glyphs } from './ui/glyphs';
import { renderErrorToString, renderStackErrorsToString, type ErrorDisplayData } from './format/errors';
import {
  formatAsciiTable,
  formatCommandHeaderProgressMessage,
  renderCommandHeaderBox,
  renderTitledBox
} from './format/blocks';
import * as fmt from './format/text';
import {
  getOutputModeProfile,
  resolveOutputMode,
  shouldWriteTerminalControlSequences,
  type OutputMode
} from './output/mode';
import type { OutputRecord } from './output/record';
import { OutputRouter } from './output/router';
import { ConsoleInterceptor, JsonlStdioGuard } from './output/stdio-guard';
import { renderExitSummaryLines } from './progress/exit-summary';
import { TuiStateSink } from './progress/sink';
import { tuiState } from './progress/state';
import type { PhasePreset, TuiCancelDeployment, TuiState } from './progress/types';
import { sessionElapsedMs } from './progress/types';
import { PromptSink } from './prompt/sink';
import { UserCancelledError } from './prompt/inline';
import { forceRestoreTerminal } from './runtime/lifecycle';
import { PresentationController } from './runtime/presentation-controller';
import { interactionCoordinator } from './interaction/coordinator';
import {
  createSpinner,
  createSpinnerActivity,
  MultiSpinner,
  setSpinnerAgentMode,
  setSpinnerTuiMessageSink
} from './spinner';
import type { TuiDeploymentHeader, TuiLink, TuiMessageType, TuiSelectOption } from './types';

export { UserCancelledError };
export type { Spinner } from './spinner';

/**
 * The CLI presentation facade. Every part of the application talks to the
 * terminal through this singleton; it routes output to the right surface for
 * the resolved output mode:
 *
 *   tty   -> switchable primary-screen stream and alternate-screen dashboard
 *   plain -> line-oriented stdout (output/plain)
 *   jsonl -> machine-readable records on stdout (output/jsonl)
 *
 * All modes additionally stream structured records to the log collector file
 * through the OutputRouter. The facade owns no rendering logic itself — it
 * composes the output pipeline (output/), the renderer runtime (runtime/), the
 * progress model (progress/), prompts (prompt/) and formatting (format/).
 */
// Progress-style messages `--quiet` hides. `info` stays: commands print their data through it.
const QUIET_HIDDEN_MESSAGES = new Set<TuiMessageType>(['success', 'hint', 'start', 'announcement']);

class TuiManager {
  private presentation = new PresentationController();
  private outputMode: OutputMode = resolveOutputMode({ forceTty: process.env.FORCE_TTY === '1' });
  private outputRouter: OutputRouter;
  private stateSink = new TuiStateSink();
  private promptSink = new PromptSink(
    (message) => this.log('info', message),
    (run) => this.presentation.withDashboardPrompt(run)
  );
  private consoleInterceptor = new ConsoleInterceptor();
  private jsonlStdioGuard = new JsonlStdioGuard();
  private teardownDone = false;
  private _pendingErrorData?: ErrorDisplayData;
  private explicitOutputMode?: OutputMode;
  private _isEnabled = false;
  private _wasEverStarted = false;
  private _devTuiActive = false;
  private logLevel: LogLevel = 'info';
  /** `--quiet`: no progress UI, banners, success messages or hints; command output, warnings and errors stay. */
  private quiet = false;
  private ttyView: TtyView = 'auto';

  constructor() {
    this.outputRouter = new OutputRouter(this.outputMode);
    fmt.setTextStylingEnabled(this.isTTY);
    operationSession.journal.subscribe((record) => this.routeOperationRecord(record));
  }

  get isTTY(): boolean {
    return this.outputMode === 'tty';
  }

  get mode(): OutputMode {
    return this.outputMode;
  }

  get enabled(): boolean {
    return this._isEnabled;
  }

  get wasEverStarted(): boolean {
    return this._wasEverStarted;
  }

  get devTuiActive(): boolean {
    return this._devTuiActive;
  }

  setOutputFormat(mode: OutputMode) {
    this.explicitOutputMode = mode;
    this.applyOutputMode();
  }

  /** `--agent` (or `--agentPort`) runs this command: its stream keeps the stack progress words agents have always read. */
  private agentMode = false;

  setAgentMode(agentMode: boolean) {
    this.agentMode = agentMode;
  }

  init(options: { logLevel?: LogLevel; quiet?: boolean } = {}) {
    this.logLevel = options.logLevel || 'info';
    this.quiet = Boolean(options.quiet);
    this.outputRouter.setQuiet(this.quiet);
    setSpinnerQuiet(this.quiet);
    this.applyOutputMode();
    this.outputRouter.reset();
  }

  private applyOutputMode() {
    this.outputMode = resolveOutputMode({
      explicitMode: this.explicitOutputMode,
      forceTty: process.env.FORCE_TTY === '1'
    });
    this.outputRouter.reconfigure(this.outputMode);
    fmt.setTextStylingEnabled(this.isTTY);
    // Non-TTY output gets line-based spinners instead of \r animation.
    setSpinnerAgentMode(!this.isTTY);
    this.reconfigureConsoleForMode();
  }

  /**
   * Starts a progress session. `auto` uses stream output for log-heavy phases
   * and the dashboard for deployment; Ctrl+T switches and pins either view.
   */
  setTtyView(view: TtyView) {
    this.ttyView = view;
  }

  /** Temporarily releases raw input and alternate-screen ownership to an interactive child process. */
  withTerminalLease<T>(run: () => Promise<T>): Promise<T> {
    if (!this.isTTY || !this._isEnabled) return run();
    return this.presentation.withTerminalLease(run);
  }

  start(options: { phases?: PhasePreset; view?: TtyView } = {}) {
    if (this.quiet) return;
    this._isEnabled = true;
    this._wasEverStarted = true;
    this.teardownDone = false;
    interactionCoordinator.reset();
    operationSession.reset({
      preset: options.phases ?? 'deploy',
      showPhaseHeaders: options.phases !== undefined
    });
    this._pendingErrorData = undefined;
    const profile = getOutputModeProfile(this.outputMode);
    tuiDebug('TUI', 'start()', { mode: this.outputMode, useTtyUi: profile.useTtyUi });

    if (profile.useTtyUi) {
      setSpinnerTuiMessageSink((type, text) => operationSession.message(type, text));
      this.presentation.start({
        preferredView: options.view ?? this.ttyView,
        onQuit: () => {
          void this.stopInternal();
        },
        onCancel: () => {
          void this.stopInternal().then(() => process.emit('SIGINT', 'SIGINT'));
        },
        onRenderError: (error) => {
          interactionCoordinator.rejectAllPending();
          tuiDebug('TUI', 'renderer error', { message: error.message, stack: error.stack });
          try {
            process.stderr.write(`\n[TUI render error] ${error.message}\n`);
          } catch {
            // stderr is gone, so the render error cannot be shown.
          }
        }
      });
    }
  }

  /**
   * Full teardown shared by every stop path: renderer destroy (bounded waits),
   * pending-prompt rejection, spinner sink release, output-capture restore and
   * progress-store shutdown. Idempotent per start().
   */
  private async teardown() {
    if (this.teardownDone) return;
    this.teardownDone = true;

    // Reject first: prompt ownership is serialized with view transitions, so
    // presentation.stop() must not wait on an answer the user can no longer give.
    this.promptSink.rejectPending();
    await this.presentation.stop();
    setSpinnerTuiMessageSink(null);
    this._isEnabled = false;
    this.jsonlStdioGuard.disable();
    this.consoleInterceptor.stop();

    tuiState.flushPendingNotifications();
    tuiState.destroy();
    tuiDebug('TUI', 'teardown() complete');
  }

  async stop() {
    tuiDebug('TUI', 'stop() called', { isEnabled: this._isEnabled });
    tuiState.setFinalizing();
    // Give the dashboard one final paint before its alternate screen closes. Every other output is already written.
    if (this.presentation.isDashboardActive) await new Promise((resolve) => setTimeout(resolve, 220));
    await this.stopInternal();
  }

  private async stopInternal() {
    tuiDebug('TUI', 'stopInternal()');
    const state = tuiState.getSnapshot();
    this.maybeNotifyCompletion(state);
    await this.teardown();
    this.printFallbackSummary(state);
  }

  stopSync() {
    tuiDebug('TUI', 'stopSync() called', { isEnabled: this._isEnabled });
    tuiState.setFinalizing();
    this._isEnabled = false;
    const state = tuiState.getSnapshot();
    this.maybeNotifyCompletion(state);
    this.promptSink.rejectPending();
    this.presentation.stopSync();
    this.printFallbackSummary(state);
  }

  forceRestoreTerminal() {
    if (shouldWriteTerminalControlSequences({ outputMode: this.outputMode, stdoutIsTty: process.stdout.isTTY })) {
      forceRestoreTerminal();
    }
  }

  /** Updates the terminal tab title from the current header (TTY only). */
  private updateTerminalTitle() {
    const header = tuiState.getState().header;
    const renderer = this.presentation.renderer;
    if (!header || !renderer) return;
    try {
      renderer.setTerminalTitle(
        `stacktape ${header.action.toLowerCase()}: ${header.projectName} → ${header.stageName}`
      );
    } catch {
      // Not every terminal supports a title.
    }
  }

  /**
   * Fires a terminal-mediated desktop notification when a long-running command
   * finishes while the terminal window is unfocused. Must run before teardown
   * (needs the live renderer). Silently no-ops when disabled, focused, too
   * quick, or unsupported by the terminal.
   */
  private maybeNotifyCompletion(state: TuiState) {
    const renderer = this.presentation.renderer;
    if (ARE_NOTIFICATIONS_DISABLED || this.presentation.windowFocused || !renderer) return;
    const elapsedMs = sessionElapsedMs(state, Date.now());
    if (elapsedMs < NOTIFICATION_MIN_DURATION_MS) return;

    const success = state.summary ? state.summary.success : !state.phases.some((p) => p.status === 'error');
    const header = state.header;
    const target = header ? ` ${header.projectName} → ${header.stageName}` : '';
    const action = header?.action ? header.action.toLowerCase() : 'command';
    const title = success ? 'Stacktape — finished' : 'Stacktape — failed';
    const body = `${action}${target} (${fmt.formatDuration(elapsedMs)})`;
    try {
      renderer.triggerNotification(body, title);
    } catch {
      // Not every terminal supports notifications.
    }
  }

  /** Plain-text exit summary for non-interactive output and pre-renderer failures. */
  private printFallbackSummary(state: TuiState) {
    if (this.outputMode === 'jsonl') return;
    if (this.outputMode === 'plain') {
      this.printExitSummary(state);
      return;
    }
    if (!this._wasEverStarted) this.printExitSummary(state);
  }

  private printExitSummary(state: TuiState) {
    if (this.outputMode === 'jsonl') return;
    tuiDebug('TUI', 'printExitSummary()');
    // Write directly to stdout to bypass any console interception still active.
    for (const line of renderExitSummaryLines(state)) {
      try {
        process.stdout.write(`${line}\n`);
      } catch {
        // stdout is gone, so the summary cannot be shown.
      }
    }
  }

  private reconfigureConsoleForMode() {
    const interceptDisabled = process.env.STP_DISABLE_CONSOLE_INTERCEPT === 'true';
    const profile = getOutputModeProfile(this.outputMode);
    if (profile.useJsonlStdout) {
      this.jsonlStdioGuard.enable({
        onViolation: ({ level, source, message }) => {
          this.emitOutputRecord({ type: 'log', level, source, message });
        }
      });
    } else {
      this.jsonlStdioGuard.disable();
    }
    process.env.STP_REDIRECT_STDIO_TO_CONSOLE = profile.interceptConsole && !interceptDisabled ? 'true' : 'false';
    if (profile.interceptConsole && !interceptDisabled) {
      this.consoleInterceptor.start({
        passthrough: this.outputMode === 'plain',
        onMessage: ({ level, source, message }) => {
          this.emitOutputRecord({ type: 'log', level, source, message });
        }
      });
      return;
    }
    this.consoleInterceptor.stop();
  }

  /** Another program reads the output as JSON lines. */
  get writesJsonl(): boolean {
    return this.outputMode === 'jsonl';
  }

  setDevTuiActive(active: boolean) {
    this._devTuiActive = active;
  }

  intro(title: string) {
    if (this.quiet) return;
    if (!this.isTTY) {
      console.info(`\n[i] ${title}\n`);
      return;
    }
    process.stdout.write(`${title}\n\n`);
  }

  outro(message?: string) {
    if (this.quiet) return;
    if (!this.isTTY) {
      if (message) console.info(`\n${glyphs.success} ${message}\n`);
      return;
    }
    const checkmark = this.colorize('green', glyphs.success);
    const outroMessage = message ? `${checkmark} ${message}` : '';
    process.stdout.write(`${outroMessage}\n\n`);
  }

  createSpinner({ text }: { text: string }) {
    return createSpinner(text, this.colorize.bind(this));
  }

  createMultiSpinner() {
    return new MultiSpinner(this.colorize.bind(this));
  }

  /** A packaging activity shown on `spinner`; see `createSpinnerActivity`. */
  createSpinnerActivity(spinner: ReturnType<typeof createSpinner>, instance: string) {
    return createSpinnerActivity(spinner, instance);
  }

  info(message: string) {
    this.log('info', message);
  }

  success(message: string) {
    this.log('success', message);
  }

  warn(message: string) {
    this.log('warn', message);
  }

  debug(message: string) {
    if (this.logLevel !== 'debug') return;
    this.log('debug', message);
  }

  hint(message: string) {
    this.log('hint', message);
  }

  announcement(message: string, highlight?: boolean) {
    const formattedMessage = highlight ? `★  ${this.makeBold(message)}` : message;
    this.log('announcement', formattedMessage);
  }

  private emitOutputRecord(record: OutputRecord) {
    this.outputRouter.emit(record);
  }

  private routeOperationRecord(record: OperationRecord) {
    const state = operationSession.store.getSnapshot();
    if (record.type === 'session-configured') {
      this.stackProgressSequence = 0;
      this.declaredActivityIds.clear();
    }
    if (record.type === 'message') {
      this.emitOutputRecord({
        type: 'log',
        level: record.level === 'warn' || record.level === 'error' ? record.level : 'info',
        source: record.source,
        message: record.message
      });
      return;
    }
    if (record.type === 'header-set') {
      this.emitOutputRecord({
        type: 'progress',
        phase: state.currentPhase ?? 'INITIALIZE',
        message: formatCommandHeaderProgressMessage(record.header)
      });
      return;
    }
    if (record.type === 'phase-entered') {
      this.emitOutputRecord({ type: 'progress', phase: record.phase, message: `Entering phase ${record.phase}` });
      this.emitOutputRecord({ type: 'phase', phase: record.phase, status: 'running' });
      return;
    }
    if (record.type === 'phase-finished') {
      this.emitOutputRecord({ type: 'phase', phase: record.phase, status: record.status });
      return;
    }
    if (record.type === 'stack-operation') {
      this.emitOutputRecord({
        type: 'stack',
        id: record.activityId,
        action: record.action,
        status: 'started',
        resources: record.resources.map(({ logicalId, type, action, owner, expectedSeconds }) => ({
          logicalId,
          ...(type !== undefined && { resourceType: type }),
          action,
          ...(owner !== undefined && { owner }),
          ...(expectedSeconds !== undefined && { expectedSeconds })
        }))
      });
      return;
    }
    if (record.type === 'stack-cleanup-started') {
      if (!state.stack) return;
      this.emitOutputRecord({
        type: 'stack',
        id: state.stack.activityId,
        action: state.stack.action,
        status: 'cleanup'
      });
      return;
    }
    if (record.type === 'stack-resource') {
      // The resource as the state knows it: planned resources keep the type and owner the plan gave them.
      const resource = state.stack?.resources[record.logicalId];
      const resourceType = record.resourceType ?? resource?.type;
      const owner = record.owner ?? resource?.owner;
      const cleanup = record.action === 'DELETE' && resource?.action !== 'DELETE' && resource?.cleanup !== undefined;
      this.emitOutputRecord({
        type: 'resource',
        logicalId: record.logicalId,
        ...(resourceType !== undefined && { resourceType }),
        action: record.action,
        status: record.status,
        ...(owner !== undefined && { owner }),
        ...(record.reason !== undefined && { reason: record.reason }),
        ...(cleanup && { cleanup: true })
      });
      return;
    }
    if (
      record.type !== 'activity-declared' &&
      record.type !== 'activity-output' &&
      record.type !== 'activity-started' &&
      record.type !== 'activity-updated' &&
      record.type !== 'activity-finished'
    ) {
      return;
    }
    const activity =
      record.type === 'activity-started' || record.type === 'activity-declared'
        ? record.activity
        : state.activities[record.activityId];
    if (!activity) return;
    const identity = {
      id: activity.id,
      ...(activity.parentActivityId !== undefined && { parentId: activity.parentActivityId }),
      ...(activity.subject && { subject: activity.subject })
    };
    const plan = {
      type: 'plan' as const,
      ...identity,
      phase: activity.phase,
      eventType: activity.eventType,
      title: activity.description,
      ...(activity.instanceId !== undefined && { instanceId: activity.instanceId }),
      ...(activity.group && { group: true })
    };
    if (record.type === 'activity-declared') {
      this.declaredActivityIds.add(activity.id);
      this.emitOutputRecord({ ...plan, status: 'pending' });
      return;
    }
    const correlation = { eventType: activity.eventType, ...legacyActivityFields(state, activity) };
    if (record.type === 'activity-finished') {
      // Groups are plan entries only (their steps are the events, as in the terminal), and work that never began has
      // no events either.
      if (!activity.group && activity.begun) {
        this.emitOutputRecord({
          type: 'event',
          phase: activity.phase,
          status: 'completed',
          message: activity.finalMessage ?? activity.description,
          ...correlation,
          ...identity,
          result: record.status,
          ...(activity.outcome && { outcome: activity.outcome }),
          ...(activity.error !== undefined && { error: activity.error })
        });
      }
      // Declared work ends with a second `plan` record, also when it never began.
      if (this.declaredActivityIds.has(activity.id)) {
        this.emitOutputRecord({
          ...plan,
          status: record.status,
          ...(activity.finalMessage !== undefined && { message: activity.finalMessage }),
          ...(activity.outcome && { outcome: activity.outcome }),
          ...(activity.error !== undefined && { error: activity.error })
        });
      }
      return;
    }
    if (activity.group) {
      // A group that runs without being planned (a part of a web resource) gets its `plan` records when it starts, so
      // its steps' `parentId` names a record on the wire.
      if (record.type === 'activity-started' && !this.declaredActivityIds.has(activity.id)) {
        this.declaredActivityIds.add(activity.id);
        this.emitOutputRecord({ ...plan, status: 'pending' });
      }
      return;
    }
    if (record.type === 'activity-output') {
      this.emitOutputRecord({
        type: 'output',
        ...(record.stream === 'diagnostic' ? {} : { stream: record.stream }),
        ...correlation,
        id: activity.id,
        lines: record.lines
      });
      return;
    }
    if (record.type === 'activity-started') {
      this.emitOutputRecord({
        type: 'event',
        phase: activity.phase,
        status: 'started',
        message: activity.description,
        ...correlation,
        ...identity
      });
      return;
    }
    if (record.type === 'activity-updated') {
      const stackProgress = selectActivityStackProgress(state, activity, {
        completedSince: this.stackProgressSequence,
        completedUntil: record.sequence
      });
      if (stackProgress) this.stackProgressSequence = record.sequence;
      if (!record.additionalMessage && !stackProgress && !record.progress) return;
      const agentProgress =
        stackProgress && this.agentMode ? selectAgentStackProgress(state, stackProgress) : undefined;
      this.emitOutputRecord({
        type: 'event',
        phase: activity.phase,
        status: 'running',
        message: agentProgress?.message ?? record.additionalMessage ?? activity.description,
        ...correlation,
        ...((agentProgress?.detail ?? stackProgress) && { detail: agentProgress?.detail ?? stackProgress }),
        ...identity,
        ...(record.progress && { progress: record.progress })
      });
      return;
    }
  }

  /** Activities that had a `plan` record, so their end gets one too. */
  private declaredActivityIds = new Set<string>();

  /** The journal sequence of the last stack progress on the wire: `recentlyCompleted` lists what completed since. */
  private stackProgressSequence = 0;

  emitCollectorLog({
    level,
    source,
    message,
    data
  }: {
    level: 'info' | 'warn' | 'error';
    source: string;
    message: string;
    data?: Record<string, unknown>;
  }) {
    this.outputRouter.emitCollectorLog({ level, source, message, data });
  }

  private messageListener: ((type: TuiMessageType, message: string) => void) | undefined;

  /** Receives every message the command logs, for a session that mirrors them into its own log file. */
  setMessageListener(listener: ((type: TuiMessageType, message: string) => void) | undefined) {
    this.messageListener = listener;
  }

  private log(type: TuiMessageType, message: string) {
    try {
      this.messageListener?.(type, message);
    } catch {
      // A mirror must never break the command's own output.
    }
    if (this.quiet && QUIET_HIDDEN_MESSAGES.has(type)) return;
    operationSession.message(type, message);

    if (this.outputMode === 'plain' || this.outputMode === 'jsonl') return;

    if (this._isEnabled && this.isTTY) return;

    if (!this._devTuiActive || !this._isEnabled) {
      this.printToConsole(type, message);
    }
  }

  private printToConsole(type: TuiMessageType, message: string) {
    if (this.isTTY) {
      const symbols: Record<TuiMessageType, string> = {
        info: this.colorize('cyan', 'i'),
        success: this.colorize('green', glyphs.success),
        error: this.colorize('red', glyphs.error),
        warn: this.colorize('yellow', '!'),
        debug: this.colorize('gray', '·'),
        hint: this.colorize('blue', 'i'),
        start: this.colorize('cyan', '›'),
        announcement: this.colorize('cyan', '›')
      };
      const rendered = type === 'debug' ? this.colorize('gray', message) : message;
      // Wrapped with two spaces in place of the symbol, which can be a letter, so continuation lines start under the text.
      const width = fmt.terminalWrapWidth();
      const [first = '', ...rest] = rendered.split('\n');
      const firstLines = fmt.wrapLine(`  ${first}`, width);
      firstLines[0] = `${symbols[type] || this.colorize('cyan', 'i')} ${firstLines[0].slice(2)}`;
      const lines = [...firstLines, ...rest.flatMap((line) => fmt.wrapLine(line, width))];
      console.info(`${lines.join('\n')}\n`);
      return;
    }

    const symbols: Record<TuiMessageType, string> = {
      info: '[i]',
      success: '[+]',
      error: '[x]',
      warn: '[!]',
      debug: '[.]',
      hint: '[?]',
      start: '[>]',
      announcement: '[*]'
    };
    console.info(`${symbols[type] || '[*]'} ${message}\n`);
  }

  /** Switches the phase preset mid-session for remote deployments. */
  setPhasePreset(preset: PhasePreset) {
    tuiState.setPhasePreset(preset);
  }

  private setHeader(header: TuiDeploymentHeader) {
    const wasUpdated = this.stateSink.setHeader(header);
    if (!wasUpdated) return;

    this.updateTerminalTitle();
  }

  showCommandHeader(header: TuiDeploymentHeader, options: { renderStandalone?: boolean } = {}) {
    if (this.quiet) return;
    this.setHeader(header);
    if (!options.renderStandalone) return;
    if (this._isEnabled || !this.isTTY || this.outputMode !== 'tty') return;

    console.info(renderCommandHeaderBox(header).join('\n'));
  }

  setPhase(phase: DeploymentPhase) {
    this.stateSink.setPhase(phase);
  }

  finishPhase() {
    this.stateSink.finishPhase();
  }

  setPendingCompletion(params: { success: boolean; message: string; links: TuiLink[]; consoleUrl?: string }) {
    tuiState.setPendingCompletion(params);
  }

  commitPendingCompletion(options?: { failedHookName?: string }) {
    tuiState.commitPendingCompletion(options);
  }

  setCancelDeployment(cancelDeployment: TuiCancelDeployment) {
    tuiState.setCancelDeployment(cancelDeployment);
  }

  updateCancelDeployment(updates: Partial<TuiCancelDeployment>) {
    tuiState.updateCancelDeployment(updates);
  }

  clearCancelDeployment() {
    tuiState.clearCancelDeployment();
  }

  async promptSelect(config: { message: string; options: TuiSelectOption[]; defaultValue?: string }): Promise<string> {
    return this.promptSink.select({ config, isEnabled: this._isEnabled, isTTY: this.isTTY });
  }

  async promptMultiSelect(config: {
    message: string;
    options: TuiSelectOption[];
    defaultValues?: string[];
  }): Promise<string[]> {
    return this.promptSink.multiSelect({ config, isEnabled: this._isEnabled, isTTY: this.isTTY });
  }

  async promptConfirm(config: { message: string; defaultValue?: boolean }): Promise<boolean> {
    return this.promptSink.confirm({ config, isEnabled: this._isEnabled, isTTY: this.isTTY });
  }

  async promptText(config: {
    message: string;
    placeholder?: string;
    isPassword?: boolean;
    description?: string;
    defaultValue?: string;
  }): Promise<string> {
    return this.promptSink.text({ config, isEnabled: this._isEnabled, isTTY: this.isTTY });
  }

  colorize(color: string, text: string): string {
    return fmt.colorize(color, text);
  }

  makeBold(text: string | number): string {
    return fmt.bold(text);
  }

  terminalLink(url: string, placeholder: string): string {
    return fmt.styledLink(url, placeholder);
  }

  getTime(durationInMs: number): string {
    return fmt.prettyDuration(durationInMs);
  }

  getLink(url: string, placeholder: string): string {
    return fmt.namedLink(url, placeholder);
  }

  prettyCommand(command: string): string {
    return fmt.prettyCommand(command);
  }

  prettyOption(option: string): string {
    return fmt.prettyOption(option);
  }

  prettyResourceName(resourceName: string): string {
    return fmt.prettyResourceName(resourceName);
  }

  prettyStackName(stackName: string): string {
    return fmt.prettyStackName(stackName);
  }

  prettyConfigProperty(property: string): string {
    return fmt.prettyConfigProperty(property);
  }

  prettyResourceType(type: string): string {
    return fmt.prettyResourceType(type);
  }

  prettyFilePath(filePath: string): string {
    return fmt.prettyFilePath(filePath);
  }

  formatComplexStackErrors(
    processedErrors: { errorMessage: string; hints?: string[] }[],
    whitespacePadding = 0
  ): string {
    const rendered = renderStackErrorsToString(processedErrors, this.colorize.bind(this));
    if (whitespacePadding > 0) {
      const padding = ' '.repeat(whitespacePadding);
      return rendered
        .split('\n')
        .map((line) => padding + line)
        .join('\n');
    }
    return rendered;
  }

  error(message: string): void;
  error(error: HandledError): void;
  error(input: string | HandledError) {
    if (typeof input === 'string') {
      this.log('error', input);
      return;
    }

    // Written in the background, as callers have always used it; a failure stays an unhandled rejection.
    void this.displayError(this.toErrorDisplayData(input));
  }

  private toErrorDisplayData(error: HandledError): ErrorDisplayData {
    const { prettyStackTrace, errorType, errorTrackingId } = error.details ?? getErrorDetails(error);
    const isExpected = error instanceof CliError;

    const lastEventType = operationSession.lastActivity?.eventType;
    const errorMessage =
      !IS_DEV && !isExpected
        ? `An unexpected error occurred.${lastEventType ? ` Last captured event: ${lastEventType}.` : ''}`
        : error.message;

    const hints: string[] = isExpected ? [...error.hints] : [];
    if (errorTrackingId) {
      hints.push(
        `This error was reported to Stacktape with ID ${errorTrackingId}. Include the ID when you contact us.`
      );
    }
    hints.push(`To get help, reach out to our team at support@stacktape.com`);

    return {
      errorType,
      message: errorMessage,
      hints: this.logLevel !== 'error' ? hints : undefined,
      stackTrace: prettyStackTrace || undefined,
      userStackTrace: isExpected ? error.userStackTrace : undefined,
      errorDetails: isExpected ? error.errorDetails : undefined,
      errorTrackingId: errorTrackingId || undefined,
      isExpected
    };
  }

  /** Ends the work in flight and its phase as interrupted, before the interruption's result is written. */
  markInterrupted(options?: { stopped?: boolean }) {
    operationSession.markInterrupted(options);
  }

  /** Captures a fatal error and marks in-flight work failed before renderer teardown. */
  setFatalError(error: HandledError) {
    this._pendingErrorData = this.toErrorDisplayData(error);
    operationSession.markRunningAsErrored();
  }

  async displayError(errorData: ErrorDisplayData) {
    tuiDebug('TUI', 'displayError()', { errorType: errorData.errorType, message: errorData.message?.slice(0, 200) });
    this.stateSink.markAllRunningAsErrored();
    await this.teardown();

    // Write error to JSONL log collector (file) and, in jsonl mode, to stdout.
    if (this.outputMode === 'jsonl') {
      this.emitOutputRecord({
        type: 'log',
        level: 'error',
        source: 'cli',
        message: `[${errorData.errorType}] ${errorData.message}`,
        ...(errorData.hints ? { data: { hints: errorData.hints } } : {})
      });
      return;
    }

    this.outputRouter.emitCollectorLog({
      level: 'error',
      source: 'cli',
      message: `[${errorData.errorType}] ${errorData.message}`,
      ...(errorData.hints ? { data: { hints: errorData.hints } } : {})
    });

    const effectiveError = this._pendingErrorData ?? errorData;
    this._pendingErrorData = undefined;
    const errorString = renderErrorToString(
      effectiveError,
      this.colorize.bind(this),
      this.makeBold.bind(this),
      this.isTTY ? fmt.terminalWrapWidth(process.stderr) : undefined
    );
    try {
      process.stderr.write(`${errorString}\n`);
    } catch {
      // stderr is gone, so the error cannot be shown.
    }
  }

  /**
   * A tracked progress event outside the operation journal, for a command that reports its own phases (dev mode's
   * startup) or passes on the events of a child process. JSONL output writes it as an `event` record.
   */
  emitEvent(event: Omit<Extract<OutputRecord, { type: 'event' }>, 'type'>) {
    this.emitOutputRecord({ type: 'event', ...event });
  }

  emitJsonlResult({
    ok,
    code,
    message,
    data
  }: {
    ok: boolean;
    code: string;
    message: string;
    data?: Record<string, unknown>;
  }) {
    this.emitOutputRecord({ type: 'result', ok, code, message, data });
  }

  private writeInfoLines(lines: string[]) {
    if (this.outputMode === 'jsonl') {
      this.emitOutputRecord({ type: 'log', level: 'info', source: 'cli', message: lines.join('\n') });
      return;
    }
    console.info(lines.join('\n'));
  }

  printLines(lines: string[]) {
    this.writeInfoLines(lines);
  }

  printTable({ header, rows }: { header: string[]; rows: string[][] }) {
    this.writeInfoLines(formatAsciiTable(header, rows));
  }

  printBox({ title, lines }: { title: string; lines: string[] }) {
    this.writeInfoLines([...renderTitledBox({ title, lines }), '']);
  }
}

export const tuiManager = new TuiManager();
export { TuiManager };
