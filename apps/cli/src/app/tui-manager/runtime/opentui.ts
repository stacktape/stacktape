import type { CliRenderer, ScreenMode } from '@opentui/core';
import type { JSX } from 'solid-js';
import { setDetectedThemeMode } from '../ui/theme';
import { tuiDebug } from '../debug';

// Stacktape owns global console routing (ConsoleInterceptor + output router).
// Without this, OpenTUI replaces global.console with its own capture on renderer
// creation. Must be set before any @opentui module is evaluated — all @opentui
// imports in this codebase go through this module (or are type-only).
process.env.OTUI_USE_CONSOLE = 'false';

export type OpenTuiHandle = {
  renderer: CliRenderer;
  destroy: () => Promise<void>;
  suspend: () => void;
  resume: () => void;
};

type OpenTuiAppOptions = {
  screenMode?: ScreenMode;
  useMouse?: boolean;
  /**
   * Re-emit every cell on each frame. The native cell-diff engine skips unchanged
   * cells, which drops OSC 8 hyperlink sequences and makes links non-clickable.
   * Relies on renderer internals — silently degrades to default diffing when the
   * internals change shape.
   */
  forceFullRenders?: boolean;
  releaseStdinOnDestroy?: boolean;
};

const enableForceFullRenders = (renderer: CliRenderer) => {
  const lib = (renderer as any).lib;
  const ptr = (renderer as any).rendererPtr;
  if (!lib?.render || !ptr) return;
  (renderer as any).renderNative = function (this: any) {
    if (this.renderingNative) throw new Error('Rendering called concurrently');
    this.renderingNative = true;
    try {
      lib.render(ptr, true);
    } finally {
      this.renderingNative = false;
    }
  };
};

export const createOpenTuiApp = async (
  component: () => JSX.Element,
  options?: OpenTuiAppOptions
): Promise<OpenTuiHandle> => {
  tuiDebug('RENDERER', 'createOpenTuiApp() begin');
  const { render, useRenderer } = await import('@opentui/solid');

  // render() creates the renderer internally from the config object; capture the
  // instance through a wrapper component so the handle can drive it afterwards. A property, because TypeScript does not
  // see the assignment inside the component and would treat a local variable as still null after render().
  const captured: { renderer: CliRenderer | null } = { renderer: null };

  const RendererCapture = () => {
    captured.renderer = useRenderer() as unknown as CliRenderer;
    return component();
  };

  await render(RendererCapture, {
    exitOnCtrlC: false,
    exitSignals: [],
    screenMode: options?.screenMode ?? 'alternate-screen',
    consoleMode: 'disabled',
    // The renderer registers its own uncaughtException/unhandledRejection
    // handlers; without this it would pop its debug console overlay into the
    // dashboard overlay on any unhandled error. Stacktape owns error display.
    openConsoleOnError: false,
    useMouse: options?.useMouse ?? false,
    targetFps: 60
  });
  tuiDebug('RENDERER', 'render() called');

  if (captured.renderer && options?.forceFullRenders) {
    enableForceFullRenders(captured.renderer);
  }

  // Detect the terminal's light/dark scheme so the theme picks the right palette.
  // themeMode may be null until the terminal reports back, so also subscribe and
  // poll briefly; ThemeProvider repaints reactively when it lands.
  if (captured.renderer) {
    try {
      if (captured.renderer.themeMode) setDetectedThemeMode(captured.renderer.themeMode);
      captured.renderer.on('theme_mode', (mode) => setDetectedThemeMode(mode));
      void captured.renderer
        .waitForThemeMode(1000)
        .then((mode) => mode && setDetectedThemeMode(mode))
        .catch(() => {});
    } catch {
      // Theme detection is optional; the default theme stays.
    }
  }

  return {
    renderer: captured.renderer!,
    destroy: async () => {
      tuiDebug('RENDERER', 'handle.destroy() called');
      const retainRawInput = options?.releaseStdinOnDestroy === false;
      const originalSetRawMode = process.stdin.setRawMode;
      try {
        if (retainRawInput && process.stdin.isTTY && originalSetRawMode) {
          // OpenTUI unconditionally releases raw mode while destroying a
          // renderer. A dashboard -> stream handoff must not expose even that
          // synchronous gap: terminal capability replies can arrive in it and
          // the line discipline will echo them into the primary screen.
          process.stdin.setRawMode = ((enabled: boolean) =>
            enabled ? originalSetRawMode.call(process.stdin, true) : process.stdin) as typeof process.stdin.setRawMode;
        }
        captured.renderer?.destroy();
      } catch {
        // The renderer may already be gone.
      } finally {
        if (retainRawInput && originalSetRawMode) process.stdin.setRawMode = originalSetRawMode;
      }
      try {
        if (retainRawInput && process.stdin.isTTY) {
          process.stdin.setRawMode(true);
          process.stdin.resume();
        }
      } catch {
        // stdin may already be closed.
      }
      try {
        if (captured.renderer) {
          // destroy() may defer finalization while a render cycle is in flight;
          // wait for idle (bounded) so the screen mode is fully exited before
          // callers write plain text to the terminal.
          await Promise.race([captured.renderer.idle(), new Promise<void>((resolve) => setTimeout(resolve, 500))]);
        }
      } catch {
        // The renderer may already be gone.
      }
      if (retainRawInput) {
        try {
          if (process.stdin.isTTY) process.stdin.setRawMode(true);
          process.stdin.resume();
          while (process.stdin.read() !== null) {
            // Discard the input that is already buffered.
          }
        } catch {
          // stdin may already be closed.
        }
      }
      if (options?.releaseStdinOnDestroy ?? true) {
        try {
          if (process.stdin.isTTY) {
            if (process.stdin.isRaw) process.stdin.setRawMode(false);
            process.stdin.pause();
            process.stdin.unref();
          }
        } catch {
          // stdin may already be closed.
        }
      }
      captured.renderer = null;
      tuiDebug('RENDERER', 'handle.destroy() complete');
    },
    suspend: () => {
      tuiDebug('RENDERER', 'handle.suspend()');
      try {
        captured.renderer?.suspend();
      } catch {
        // The renderer may already be gone.
      }
    },
    resume: () => {
      tuiDebug('RENDERER', 'handle.resume()');
      try {
        captured.renderer?.resume();
      } catch {
        // The renderer may already be gone.
      }
    }
  };
};
