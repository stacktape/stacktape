# Launch media

Terminal recordings and code cards for release notes, blog posts and social posts. Every image and video comes from a
script in this folder, so it can be regenerated when the CLI changes. In blog posts and GitHub release notes, code stays
real text; code cards are only for places that cannot render code, such as social posts.

```sh
pnpm --filter @stacktape/website media:check                 # are the tools installed?
pnpm --filter @stacktape/website media:record deploy-tui     # record one tape (several names are fine)
pnpm --filter @stacktape/website media:record:all            # record every tape in tapes/
pnpm --filter @stacktape/website media:code-card media/code-cards/stacktape-config.ts.txt --title stacktape.ts --highlight 8-9
```

Outputs go to `media/out/`, which Git ignores:

| Output                           | Size                    | Notes                                      |
| -------------------------------- | ----------------------- | ------------------------------------------ |
| `out/<tape>/<tape>.png`          | 1600×900                | The still the tape takes with `Screenshot` |
| `out/<tape>/<tape>.mp4`          | 1600×900, 30 fps, H.264 | Use this in blog posts                     |
| `out/<tape>/<tape>.webm`         | 1600×900, 30 fps, VP9   | Alternative source for `<video>`           |
| `out/<tape>/<tape>.gif`          | 1000 px wide, 12 fps    | Fallback for places that cannot play video |
| `out/code-cards/<name>-16x9.png` | 1600×900                | X, LinkedIn, Bluesky, blog social image    |
| `out/code-cards/<name>-4x5.png`  | 1080×1350               | Tall feed posts                            |

`media:record` fails when the MP4, WebM or GIF is over 2 MB. Keep tapes under about 25 seconds; a longer recording needs
a shorter scenario, not a bigger limit. Copy the files a post uses into its folder,
`apps/website/src/content/blog/<slug>/`, and commit them with the post; the tapes and scripts here are what make them
reproducible. In the post, the blog's `Video` component takes the MP4 as `src`, the WebM as `webm` and the PNG as
`poster` (see `src/content/blog/README.md`).

## How a recording works

[VHS](https://github.com/charmbracelet/vhs) runs each tape: it types into a real shell in `ttyd`, renders the terminal
in headless Chromium with xterm.js and encodes the frames with ffmpeg. It renders the CLI's OpenTUI interface
faithfully: true colour, box-drawing characters, the alternate screen used by prompts, and spinners.

`scripts/record.ts` prepares three things before it runs VHS:

- `out/.look/look.tape`, generated from `scripts/look.ts`: font, size, padding, theme and the frame. Every tape starts
  with `Source out/.look/look.tape`. Change the look in `look.ts`, never in a tape, so all recordings stay consistent.
- `out/.look/frame.png`: the brand page colour (`#141919`) with a 1px border around the terminal and square corners.
- A `chromium` link to the Chromium build of the workspace's Playwright version, so VHS does not download its own.

The shell runs with `TZ=UTC`, `LANG=C.UTF-8` and telemetry turned off. `media/bin` is first on `PATH`: its `stacktape`
runs the source CLI bundle, built by `pnpm dev:cli`, without the dev runner's timestamped banner lines.

## Adding a recording

1. Copy a tape in `tapes/` to `tapes/<name>.tape`. The file name is the output name.
2. Keep the structure:

   ```
   Source out/.look/look.tape
   Require stacktape                  # only when the tape runs the source CLI; record.ts builds it first

   Hide
   Type "source shell/init.sh && clear"
   Enter
   Sleep 500ms
   Show

   Sleep 500ms
   Type "stacktape <command>"
   Sleep 400ms
   Enter
   Sleep <until the output is complete>
   Screenshot out/<name>/<name>.png
   Sleep 3s
   ```

3. Run `pnpm --filter @stacktape/website media:record <name>` and watch the MP4 and the PNG before you use them.

Tape conventions:

- Do not change the size, font, theme or typing speed in a tape (`v4-dev-public` is the one documented exception). The
  look is 1600×900, JetBrains Mono at 22px, about 110 columns by 28 rows, typing at 50 ms per character.
- Start recording on a clean prompt: setup commands go inside `Hide` … `Show`.
- Pause after typing a command (about 400 ms) so viewers can read it before the output appears. Give prompts at least
  2.5 seconds on screen, and hold the final frame for at least 3 seconds.
- Take the still with `Screenshot out/<name>/<name>.png` at the frame that best shows the result; `record.ts` checks
  that the tape does.
- Use fake data. Commands that need AWS or a Console account do not belong in a tape. For the deploy view, run the CLI's
  fake-data demo (`apps/cli/scripts/tui-demo.ts`, see `tapes/deploy-tui.tape`): it shows the real TUI with a fixed
  project, stage and resource list, and its speed argument sets the length.
- Output wider than about 110 columns wraps mid-word. The CLI's help does not wrap its descriptions to the terminal
  width, so show a part of it that fits, as `tapes/cli-help.tape` does.

## v4 release recordings

Four tapes for the v4 release post run the CLI's release demo, `apps/cli/scripts/release-demo.ts`, instead of the source
CLI. It drives the real progress view, cost estimator, change plan, full-deploy reason, release command runner, error
output, dev dashboard and public URL session with a fixed project (`my-app`, stage `dev`, `eu-west-1`, resources `api`,
`db` and `uploads`) and fake AWS answers, so it needs no AWS account and no Stacktape login. While the demo waits for
"AWS", its clock runs faster, so the durations the TUI prints look like a real run (`AWS_WAIT_MS` in the script) while
the tape stays short.

| Tape                        | Scene                                                                                           |
| --------------------------- | ----------------------------------------------------------------------------------------------- |
| `v4-deploy-no-account`      | First deploy without a login: estimate, progress, URL and the `stacktape connect` hint          |
| `v4-fast-deploy`            | The same stage twice: a config change through CloudFormation, then a code-only fast deploy      |
| `v4-release-command-failed` | `npx prisma migrate deploy` fails, the deploy stops and the task's log lines print              |
| `v4-dev-public`             | `stacktape dev --public all`: local container and PostgreSQL, a function in AWS, the public URL |

```sh
pnpm --filter @stacktape/website media:record v4-deploy-no-account v4-fast-deploy v4-release-command-failed v4-dev-public
cd apps/cli && bun scripts/release-demo.ts fast-deploy 1 1   # run a scene in this terminal (dev-public runs until Ctrl+C)
```

`v4-dev-public` is the one tape that sets its own font size (19px, about 127 columns): at 110 columns the dashboard cuts
off the Lambda function URL.

The init wizard's Review step for a small Docker Compose project (a web app, a worker, PostgreSQL and Redis) is a
Playwright capture, not a tape. The step is taller than one screen, so it writes two images to `out/init-review/` at
1440×900 and device scale factor 2: `init-review.png` (the summary with the monthly price and the first resources) and
`init-review-decisions.png` (an open "Decided for you" row):

```sh
pnpm --filter @stacktape/init-ui capture
```

The wizard's first font is Inter. Without it installed, Chromium on Linux falls back to DejaVu Sans, which looks nothing
like a real Mac; install the static Inter TTFs from the [Inter release](https://github.com/rsms/inter/releases) into
`~/.local/share/fonts` first.

## Code cards

`scripts/code-card.ts` highlights a snippet with Shiki (the blog's code theme) and screenshots an HTML template with
Playwright, in the same frame as the recordings. The code size adjusts to the largest size between 14px and 30px at
which every line fits; the command fails when the snippet cannot fit at 14px.

```sh
pnpm --filter @stacktape/website media:code-card <snippet> [--lang ts] [--title stacktape.ts] [--highlight 3-5,8] [--size 16x9|4x5|all] [--name <output name>]
```

- Snippets live in `code-cards/` and end in `.txt` (`stacktape-config.ts.txt`) so workspace linters and type checks skip
  them. The language comes from the extension before `.txt` unless `--lang` sets it.
- `--title` is the file name shown in the window's title bar. Leave it out for no title bar.
- `--highlight` takes 1-based line numbers and ranges. Highlighted lines get a teal bar and a tinted background.
- Keep 16:9 snippets to about 15 lines of up to 80 characters, and 4:5 snippets to about 22 lines of up to 50
  characters, so the code stays at 28px or more.

The two examples:

```sh
pnpm --filter @stacktape/website media:code-card media/code-cards/stacktape-config.ts.txt --title stacktape.ts --highlight 8-9 --size 16x9
pnpm --filter @stacktape/website media:code-card media/code-cards/web-service.yml.txt --title stacktape.yml --highlight 12-13 --size 4x5
```

## Installing the tools

Everything installs in user space; nothing needs sudo or apt. These are the versions the look was tuned with.

| Tool                | Version                 | Used for                     |
| ------------------- | ----------------------- | ---------------------------- |
| VHS                 | 0.12.1                  | Running tapes                |
| ttyd                | 1.7.7                   | The terminal VHS records     |
| ffmpeg              | 7.x (any recent build)  | Encoding video and the GIF   |
| JetBrains Mono      | 2.304                   | Terminal and code card font  |
| Playwright Chromium | the workspace's version | VHS rendering and code cards |

```sh
mkdir -p ~/.local/bin ~/.local/share/fonts/JetBrainsMono
dir=$(mktemp -d) && cd "$dir"

# VHS 0.12.1 and ttyd 1.7.7, checked against the releases' checksums
gh release download v0.12.1 -R charmbracelet/vhs -p 'vhs_0.12.1_Linux_x86_64.tar.gz' -p checksums.txt
grep 'vhs_0.12.1_Linux_x86_64.tar.gz$' checksums.txt | sha256sum -c
tar xzf vhs_0.12.1_Linux_x86_64.tar.gz
install -m755 "$(find . -name vhs -type f)" ~/.local/bin/vhs
gh release download 1.7.7 -R tsl0922/ttyd -p ttyd.x86_64 -p SHA256SUMS
grep 'ttyd.x86_64$' SHA256SUMS | sha256sum -c
install -m755 ttyd.x86_64 ~/.local/bin/ttyd

# JetBrains Mono 2.304
gh release download v2.304 -R JetBrains/JetBrainsMono -p 'JetBrainsMono-2.304.zip'
echo '6f6376c6ed2960ea8a963cd7387ec9d76e3f629125bc33d1fdcd7eb7012f7bbf  JetBrainsMono-2.304.zip' | sha256sum -c
unzip -q JetBrainsMono-2.304.zip -d font
cp font/fonts/ttf/JetBrainsMono-{Regular,Bold,Italic,BoldItalic}.ttf ~/.local/share/fonts/JetBrainsMono/
fc-cache -f ~/.local/share/fonts

# Chromium for the workspace's Playwright version
pnpm --filter @stacktape/website exec playwright install chromium
```

ffmpeg: use a static build in `~/.local/bin`, for example from johnvansickle.com. On macOS, `brew install vhs` installs
VHS, ttyd and ffmpeg; install the font from the same zip.

## Known limits

- Durations the TUI prints (`401ms`, `6.0s`) come from the real clock, so they can differ by a few milliseconds between
  recordings. Everything else in the fake-data demo is fixed.
- A tape that runs the source CLI shows the workspace version (`4.0.0-dev.0`), not a release version, in any output that
  prints it.
- VHS 2.0.0 was released on 4 December 2026; it was too new to adopt. `media:check` fails on any version other than
  0.12.1, so an upgrade is a deliberate change: install it, rerun all tapes, review every output, then update
  `VHS_VERSION` in `scripts/tools.ts` and this file.
