// Records VHS tapes into out/<name>/<name>.{png,mp4,webm,gif}.
//
//   node media/scripts/record.ts deploy-tui     one tape (several names are fine)
//   node media/scripts/record.ts --all          every tape in media/tapes
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { frameImageFfmpegArgs, renderLookTape } from './look.ts';
import { assertTools } from './tools.ts';

const MEDIA_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const REPO_ROOT = join(MEDIA_ROOT, '..', '..', '..');
const LOOK_DIR = 'out/.look';
const LOOK_TAPE = `${LOOK_DIR}/look.tape`;
const VIDEO_LIMIT_BYTES = 2 * 1024 * 1024;
const VHS_FORMATS = ['mp4', 'webm'] as const;
// VHS's own GIF of a 20-second TUI recording is over 3 MB at full size. A GIF made from the MP4 at 1000 px and
// 12 fps with a 64-colour palette stays under the limit and still reads well; it is only a fallback for places
// that cannot play video.
const GIF_FILTER =
  'fps=12,scale=1000:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=64:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle';

const listTapes = () =>
  readdirSync(join(MEDIA_ROOT, 'tapes'))
    .filter((file) => file.endsWith('.tape'))
    .map((file) => basename(file, '.tape'))
    .sort();

const prepareLook = () => {
  const lookDir = join(MEDIA_ROOT, LOOK_DIR);
  rmSync(lookDir, { recursive: true, force: true });
  mkdirSync(join(lookDir, 'bin'), { recursive: true });
  const frameImage = `${LOOK_DIR}/frame.png`;
  execFileSync('ffmpeg', frameImageFfmpegArgs(join(MEDIA_ROOT, frameImage)), { stdio: 'inherit' });
  writeFileSync(join(MEDIA_ROOT, LOOK_TAPE), renderLookTape({ frameImagePath: frameImage }));
  // VHS drives a headless Chromium through go-rod, which looks for a `chromium` binary on PATH and would otherwise
  // download its own. Point it at the Chromium the workspace's Playwright version already installed.
  symlinkSync(chromium.executablePath(), join(lookDir, 'bin', 'chromium'));
  return join(lookDir, 'bin');
};

/** Tapes that `Require stacktape` run media/bin/stacktape, which needs the bundle `pnpm dev:cli` builds. */
const buildSourceCli = () => {
  console.log('Building the source CLI (pnpm dev:cli version)...');
  execFileSync('pnpm', ['dev:cli', 'version'], { cwd: REPO_ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
};

const formatSize = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;

const recordTape = ({ name, path }: { name: string; path: string }) => {
  const tape = readFileSync(join(MEDIA_ROOT, 'tapes', `${name}.tape`), 'utf8');
  if (!tape.includes(`Source ${LOOK_TAPE}`)) {
    throw new Error(`tapes/${name}.tape must start with \`Source ${LOOK_TAPE}\` to get the shared look.`);
  }
  const still = `out/${name}/${name}.png`;
  if (!tape.includes(`Screenshot ${still}`)) {
    throw new Error(`tapes/${name}.tape must take its still with \`Screenshot ${still}\`.`);
  }

  const outDir = join(MEDIA_ROOT, 'out', name);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  console.log(`Recording ${name}...`);
  const started = Date.now();
  execFileSync(
    'vhs',
    [
      '--quiet',
      `tapes/${name}.tape`,
      ...VHS_FORMATS.flatMap((format) => ['--output', `out/${name}/${name}.${format}`])
    ],
    {
      cwd: MEDIA_ROOT,
      stdio: 'inherit',
      env: {
        ...process.env,
        PATH: `${path}:${join(MEDIA_ROOT, 'bin')}:${process.env.PATH}`,
        TZ: 'UTC',
        LANG: 'C.UTF-8',
        LC_ALL: 'C.UTF-8',
        STP_DISABLE_TELEMETRY: '1',
        DO_NOT_TRACK: '1'
      }
    }
  );

  execFileSync(
    'ffmpeg',
    ['-loglevel', 'error', '-y', '-i', `out/${name}/${name}.mp4`, '-vf', GIF_FILTER, `out/${name}/${name}.gif`],
    {
      cwd: MEDIA_ROOT,
      stdio: 'inherit'
    }
  );

  const problems: string[] = [];
  for (const file of [still, ...[...VHS_FORMATS, 'gif'].map((format) => `out/${name}/${name}.${format}`)]) {
    let size: number;
    try {
      size = statSync(join(MEDIA_ROOT, file)).size;
    } catch {
      problems.push(`${file} was not written`);
      continue;
    }
    const tooBig = !file.endsWith('.png') && size > VIDEO_LIMIT_BYTES;
    if (tooBig) problems.push(`${file} is ${formatSize(size)}, over the ${formatSize(VIDEO_LIMIT_BYTES)} limit`);
    console.log(`  ${file}  ${formatSize(size)}`);
  }
  console.log(`  took ${Math.round((Date.now() - started) / 1000)} s`);
  return problems;
};

const main = () => {
  const args = process.argv.slice(2);
  const available = listTapes();
  const names = args.includes('--all') ? available : args;
  if (names.length === 0) {
    console.error(`Usage: record.ts <name...> | --all\nTapes: ${available.join(', ')}`);
    process.exit(1);
  }
  const unknown = names.filter((name) => !available.includes(name));
  if (unknown.length > 0) {
    console.error(`Unknown tape: ${unknown.join(', ')}. Tapes: ${available.join(', ')}`);
    process.exit(1);
  }

  assertTools({ forRecording: true });
  const path = prepareLook();
  if (
    names.some((name) => /^Require stacktape$/m.test(readFileSync(join(MEDIA_ROOT, 'tapes', `${name}.tape`), 'utf8')))
  ) {
    buildSourceCli();
  }

  const problems = names.flatMap((name) => recordTape({ name, path }));
  if (problems.length > 0) {
    console.error(problems.map((problem) => `✗ ${problem}`).join('\n'));
    process.exit(1);
  }
};

main();
