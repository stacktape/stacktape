// Checks the external tools the media scripts need. Run directly (`pnpm media:check`) or through record.ts.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { terminal } from './look.ts';

/** The VHS release the look and the tapes were tuned with. Other versions may render differently. */
export const VHS_VERSION = '0.12.1';

const run = (command: string, args: string[]) => {
  try {
    return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch {
    return undefined;
  }
};

type ToolCheck = { name: string; found?: string; problem?: string };

export const checkTools = ({ forRecording }: { forRecording: boolean }): ToolCheck[] => {
  const checks: ToolCheck[] = [];

  const chromiumPath = chromium.executablePath();
  checks.push(
    existsSync(chromiumPath)
      ? { name: 'Playwright Chromium', found: chromiumPath }
      : {
          name: 'Playwright Chromium',
          problem: 'run `pnpm --filter @stacktape/website exec playwright install chromium`'
        }
  );

  const fonts = run('fc-list', [':', 'family']) ?? '';
  checks.push(
    fonts.includes(terminal.fontFamily)
      ? { name: `${terminal.fontFamily} font`, found: 'installed' }
      : { name: `${terminal.fontFamily} font`, problem: 'install it into ~/.local/share/fonts (see media/README.md)' }
  );

  if (!forRecording) return checks;

  const vhs = run('vhs', ['--version'])?.match(/v?(\d+\.\d+\.\d+)/)?.[1];
  checks.push(
    !vhs
      ? { name: 'vhs', problem: `install VHS ${VHS_VERSION} (see media/README.md)` }
      : vhs === VHS_VERSION
        ? { name: 'vhs', found: vhs }
        : { name: 'vhs', problem: `found ${vhs}, the tapes are tuned for ${VHS_VERSION}` }
  );
  const ttyd = run('ttyd', ['--version']);
  checks.push(ttyd ? { name: 'ttyd', found: ttyd } : { name: 'ttyd', problem: 'install ttyd (see media/README.md)' });
  const ffmpeg = run('ffmpeg', ['-version'])?.split('\n')[0];
  checks.push(ffmpeg ? { name: 'ffmpeg', found: ffmpeg } : { name: 'ffmpeg', problem: 'install ffmpeg' });
  const bun = run('bun', ['--version']);
  checks.push(bun ? { name: 'bun', found: bun } : { name: 'bun', problem: 'tapes run the CLI with Bun; install it' });

  return checks;
};

/** Prints the checks and exits when one failed. */
export const assertTools = ({ forRecording }: { forRecording: boolean }) => {
  const checks = checkTools({ forRecording });
  for (const check of checks) {
    console.log(check.problem ? `✗ ${check.name}: ${check.problem}` : `✓ ${check.name}: ${check.found}`);
  }
  if (checks.some((check) => check.problem)) {
    process.exit(1);
  }
};

if (import.meta.main) {
  assertTools({ forRecording: true });
}
