import type { PackagingActivity } from '@stacktape/packaging/runtime-contracts';
import { formatDuration, stripAnsi } from './format/text';
import { glyphs } from './ui/glyphs';

const SPINNER_FRAMES = glyphs.spinnerFrames;

const activeSpinnerIntervals = new Set<NodeJS.Timeout>();

let exitCleanupRegistered = false;
const ensureExitCleanup = () => {
  if (exitCleanupRegistered) return;
  exitCleanupRegistered = true;
  process.on('exit', () => {
    for (const interval of activeSpinnerIntervals) {
      clearInterval(interval);
    }
    activeSpinnerIntervals.clear();
  });
};

export type Spinner = {
  update: (text: string) => void;
  success: (options?: { text?: string; details?: string }) => void;
  error: (text?: string) => void;
};

let _devTuiActive = false;
let _agentMode = false;
let _quiet = false;
export const setSpinnerQuiet = (quiet: boolean) => {
  _quiet = quiet;
};
const quietSpinner = (text: string): Spinner => ({
  update: () => {},
  success: () => {},
  error: (message) => {
    console.error(message ?? `${text} failed`);
  }
});
type TuiSpinnerMessageSink = (type: 'success' | 'error', text: string) => void;

// While a TUI presenter owns the terminal, inline \r-animated spinners would
// be captured as raw stdout and replayed frame-by-frame. Spinners stay silent
// while running and journal only their final line.
let _tuiMessageSink: TuiSpinnerMessageSink | null = null;

export const setSpinnerTuiMessageSink = (sink: TuiSpinnerMessageSink | null) => {
  _tuiMessageSink = sink;
};

export const setSpinnerDevTuiActive = (active: boolean) => {
  _devTuiActive = active;
};

export const setSpinnerAgentMode = (active: boolean) => {
  _agentMode = active;
};

const createTuiSinkSpinner = (text: string, sink: TuiSpinnerMessageSink): Spinner => {
  const startTime = Date.now();
  let stopped = false;
  return {
    update: () => {},
    success: (options?: { text?: string; details?: string }) => {
      if (stopped) return;
      stopped = true;
      const finalText = options?.text || text;
      const details = options?.details ? ` ${options.details}` : '';
      sink('success', `${finalText}${details} (${formatDuration(Date.now() - startTime)})`);
    },
    error: (errorText?: string) => {
      if (stopped) return;
      stopped = true;
      sink('error', `${errorText || `${text} failed`} (${formatDuration(Date.now() - startTime)})`);
    }
  };
};

export const createSpinner = (text: string, colorize: (color: string, text: string) => string): Spinner => {
  if (_quiet) return quietSpinner(text);
  if (_devTuiActive) {
    return { update: () => {}, success: () => {}, error: () => {} };
  }

  if (_tuiMessageSink) {
    return createTuiSinkSpinner(text, _tuiMessageSink);
  }

  if (_agentMode) {
    const startTime = Date.now();
    console.info(`[i] ${text}`);
    return {
      update: (newText: string) => {
        console.info(`[i] ${text} - ${newText}`);
      },
      success: (options?: { text?: string; details?: string }) => {
        const duration = formatDuration(Date.now() - startTime);
        const finalText = options?.text || text;
        const details = options?.details ? ` ${options.details}` : '';
        console.info(`[+] ${finalText}${details} (${duration})`);
      },
      error: (errorText?: string) => {
        const duration = formatDuration(Date.now() - startTime);
        console.info(`[x] ${errorText || `${text} failed`} (${duration})`);
      }
    };
  }

  const baseText = text;
  const startTime = Date.now();
  let stopped = false;
  let lastUpdateText = '';
  let spinnerFrame = 0;
  const canInlineUpdate = !!process.stdout.isTTY || process.env.FORCE_TTY === '1';
  let previousLineLength = 0;
  let cursorHidden = false;

  const hideCursor = () => {
    if (!canInlineUpdate || cursorHidden) return;
    process.stdout.write('\x1B[?25l');
    cursorHidden = true;
  };

  const showCursor = () => {
    if (!canInlineUpdate || !cursorHidden) return;
    process.stdout.write('\x1B[?25h');
    cursorHidden = false;
  };

  const renderLine = (line: string) => {
    if (!canInlineUpdate) {
      console.info(line);
      console.info('');
      return;
    }
    hideCursor();
    const plainLength = stripAnsi(line).length;
    const tailPadding = previousLineLength > plainLength ? ' '.repeat(previousLineLength - plainLength) : '';
    process.stdout.write(`\r${line}${tailPadding}`);
    previousLineLength = plainLength;
  };

  const renderRunningLine = () => {
    const spinner = colorize('cyan', SPINNER_FRAMES[spinnerFrame % SPINNER_FRAMES.length]);
    const updatePart = lastUpdateText ? ` ${colorize('gray', lastUpdateText)}` : '';
    renderLine(`${spinner} ${baseText}${updatePart}`);
    spinnerFrame++;
  };

  if (canInlineUpdate) {
    renderRunningLine();
  }
  const spinnerInterval = canInlineUpdate
    ? setInterval(() => {
        if (_devTuiActive || stopped) return;
        renderRunningLine();
      }, 90)
    : null;

  if (spinnerInterval) {
    ensureExitCleanup();
    activeSpinnerIntervals.add(spinnerInterval);
  }

  return {
    update: (newText: string) => {
      if (_devTuiActive || stopped) return;
      lastUpdateText = newText;
      if (canInlineUpdate) {
        renderRunningLine();
      }
    },
    success: (options?: { text?: string; details?: string }) => {
      if (_devTuiActive || stopped) return;
      stopped = true;
      if (spinnerInterval) {
        clearInterval(spinnerInterval);
        activeSpinnerIntervals.delete(spinnerInterval);
      }
      const duration = colorize('yellow', formatDuration(Date.now() - startTime));
      const finalText = options?.text || baseText;
      const details = options?.details ? ` ${colorize('gray', options.details)}` : '';
      const updatePart = lastUpdateText ? ` ${colorize('gray', lastUpdateText)}` : '';
      renderLine(`${colorize('green', glyphs.success)} ${finalText}${updatePart}${details} ${duration}`);
      if (canInlineUpdate) {
        showCursor();
        process.stdout.write('\n\n');
      }
    },
    error: (errorText?: string) => {
      if (_devTuiActive || stopped) return;
      stopped = true;
      if (spinnerInterval) {
        clearInterval(spinnerInterval);
        activeSpinnerIntervals.delete(spinnerInterval);
      }
      const duration = colorize('yellow', formatDuration(Date.now() - startTime));
      renderLine(`${colorize('red', glyphs.error)} ${errorText || `${baseText} failed`} ${duration}`);
      if (canInlineUpdate) {
        showCursor();
        process.stdout.write('\n\n');
      }
    }
  };
};

type SpinnerState = {
  baseText: string;
  currentText: string;
  status: 'running' | 'success' | 'error';
  startTime: number;
  finalLine?: string;
};

export class MultiSpinner {
  private spinners: Map<string, SpinnerState> = new Map();
  private colorize: (color: string, text: string) => string;
  private suppressed: boolean;
  private agentMode: boolean;

  constructor(colorize: (color: string, text: string) => string) {
    this.colorize = colorize;
    this.suppressed = _devTuiActive;
    this.agentMode = _agentMode;
  }

  add(id: string, text: string): Spinner {
    if (_quiet) return quietSpinner(text);
    if (this.suppressed) {
      return {
        update: () => {},
        success: () => {},
        error: () => {}
      };
    }

    if (_tuiMessageSink) {
      return createTuiSinkSpinner(text, _tuiMessageSink);
    }

    if (this.agentMode) {
      const startTime = Date.now();
      console.info(`[i] ${text}`);
      return {
        update: (newText: string) => {
          console.info(`[i] ${text} - ${newText}`);
        },
        success: (options?: { text?: string; details?: string }) => {
          const duration = formatDuration(Date.now() - startTime);
          const finalText = options?.text || text;
          const details = options?.details ? ` ${options.details}` : '';
          console.info(`[+] ${finalText}${details} (${duration})`);
        },
        error: (errorText?: string) => {
          const duration = formatDuration(Date.now() - startTime);
          console.info(`[x] ${errorText || `${text} failed`} (${duration})`);
        }
      };
    }

    const startTime = Date.now();
    this.spinners.set(id, {
      baseText: text,
      currentText: text,
      status: 'running',
      startTime
    });
    console.info(`${this.colorize('cyan', SPINNER_FRAMES[0])} ${text}`);

    return {
      update: (newText: string) => {
        const spinner = this.spinners.get(id);
        if (spinner && spinner.status === 'running') {
          spinner.currentText = `${spinner.baseText} ${this.colorize('gray', newText)}`;
        }
      },
      success: (options?: { text?: string; details?: string }) => {
        const spinner = this.spinners.get(id);
        if (spinner) {
          const duration = Date.now() - spinner.startTime;
          const durationStr = this.colorize('yellow', formatDuration(duration));
          const finalText = options?.text || spinner.baseText;
          const details = options?.details ? ` ${this.colorize('gray', options.details)}` : '';
          spinner.status = 'success';
          spinner.finalLine = `${this.colorize('green', glyphs.success)} ${finalText}${details} ${durationStr}`;
          console.info(spinner.finalLine);
          this.checkIfAllDone();
        }
      },
      error: (errorText?: string) => {
        const spinner = this.spinners.get(id);
        if (spinner) {
          const duration = Date.now() - spinner.startTime;
          const durationStr = this.colorize('yellow', formatDuration(duration));
          spinner.status = 'error';
          spinner.finalLine = `${this.colorize('red', glyphs.error)} ${errorText || `${spinner.baseText} failed`} ${durationStr}`;
          console.info(spinner.finalLine);
          this.checkIfAllDone();
        }
      }
    };
  }

  private checkIfAllDone() {
    const allDone = Array.from(this.spinners.values()).every((s) => s.status !== 'running');
    if (allDone) {
      this.stop();
    }
  }

  private stop() {
    this.spinners.clear();
  }
}

/** A packaging activity shown on one spinner, for dev mode. Every step of the build updates the same spinner. */
export type SpinnerActivity = PackagingActivity & {
  begin: () => void;
  /** The final message of the last step that ended with one, such as the size of the image. */
  readonly lastMessage: string | undefined;
};

export const createSpinnerActivity = (spinner: Spinner, instance: string): SpinnerActivity => {
  const shared: { lastMessage: string | undefined } = { lastMessage: undefined };
  const make = (title: string | undefined, subject: PackagingActivity['subject']): SpinnerActivity => {
    let ended = false;
    let currentTitle = title ?? '';
    const end = (ending?: { message?: string | undefined }) => {
      if (ended) return;
      ended = true;
      if (ending?.message) {
        shared.lastMessage = ending.message;
        spinner.update(ending.message);
      }
    };
    const activity: SpinnerActivity = {
      instance,
      subject,
      get ended() {
        return ended;
      },
      get lastMessage() {
        return shared.lastMessage;
      },
      begin: () => {},
      child: (spec) => {
        spinner.update(spec.title);
        return make(spec.title, spec.subject ?? subject);
      },
      run: async (spec, work) => {
        const child = activity.child(spec);
        try {
          const result = await work(child);
          if (!child.ended) child.succeed();
          return result;
        } catch (error) {
          if (!child.ended) child.fail(error);
          throw error;
        }
      },
      update: ({ title: nextTitle, note }) => {
        if (ended) return;
        if (nextTitle) currentTitle = nextTitle;
        if (nextTitle || note) spinner.update(note ? `${currentTitle} ${note}` : currentTitle);
      },
      succeed: end,
      skip: end,
      fail: (_error, failure) => end(failure)
    };
    return activity;
  };
  return make(undefined, undefined);
};
