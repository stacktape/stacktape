# Docs infographics

Pictures that show what a page is about before the reader reads it: a deploy, a stage, a saving, an incident. They are
static HTML and SVG rendered at build time, with real text, no client JavaScript and no images of text. Every picture is
built from the same kit, so they look like one family.

- `kit/` holds the building blocks.
- `*Picture.astro` are the finished pictures, one file each.
- `/dev/infographics` (only under `astro dev`) shows every picture and the kit parts no picture uses yet, inside the
  real reading column. Add a new picture to its list in `src/pages/dev/[...gallery].astro`.

## Place a picture in a page

Register the picture in the `components` map of `src/pages/[...slug].astro` in the same change that first places it (the
docs tests refuse a registered component no page uses). MDX then uses it without an import:

```mdx
Each stage is its own copy of the app, with its own resources and costs.

<StagesPicture />

The config decides what differs between stages.
```

- Put it on its own line, between paragraphs, right after the sentence it illustrates.
- One picture per idea; most pages need one, a long guide two or three. A picture never replaces the sentence that
  states the fact: the LLM corpus (`apps/cli/scripts/generate-llm-docs.ts`) drops every `<…Picture />` line, so the text
  around it must still say what it shows.
- Writers mark where a picture belongs with `{/* INFOGRAPHIC: what it shows */}`. Replace the marker with an existing
  picture when one fits, or build a new one.

## Build a new picture

1. Copy the closest picture (`DeployPicture.astro` for a flow, `PreviewsPicture.astro` for numbered steps,
   `CodeDeployPicture.astro` for a before/after, `SleepPicture.astro` for a chart) and name it `<Subject>Picture.astro`.
2. Start the file with a comment that says what the picture shows and where each fact comes from (a source file or a
   docs page). Check every label, number and behaviour against the code or the Console source before you draw it.
3. Compose it from kit parts only. A picture's own `<style>` holds little more than text inside a sheet or the share of
   a part in a flow.
4. Give `<Figure>` a `label`: one or two sentences a screen reader reads instead of the parts.
5. Add it to the gallery and check it at 1440 px and at 390 px; register it when a page first uses it.

## The kit

| Part            | What it is                                                                                                                                     |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `Figure`        | The frame of every picture: a quiet stage, the `ig` container, the palette, the screen-reader `label`.                                         |
| `Place`         | Where things are: "Your repository", "Your machine", "Your AWS account". Dashed outline, optional teal `tag`.                                  |
| `Sheet`         | One bounded thing: a file, a stack, a list. A bar with `title` (mono for names) and `meta`. `tone="on"` outlines the one the picture is about. |
| `Flow`, `Arrow` | Parts in order with arrows between them; under 34rem the flow becomes a column and arrows point down. `label`, `note`, `dashed`, `back`.       |
| `Grid`, `Step`  | Numbered steps (`1`, `2`…) in two columns, one on a phone. Step titles say what happens.                                                       |
| `Split`         | Before and after, side by side, each under a tape label; the recommended side in teal.                                                         |
| `Rows`          | The list inside a sheet or a small Console window: AWS icon in colour, name, detail, value, status.                                            |
| `Code`          | A few lines of a file, or a diff (`add`, `del`) with the line to look at marked `on`. Strings, comments and keywords are coloured.             |
| `Terminal`      | A terminal window with a command and its output. See [Terminals](#terminals).                                                                  |
| `ConsoleWindow` | A page of the Stacktape Console. See [The Console](#the-console).                                                                              |
| `Message`       | A Slack post or an email Stacktape sends, in Slack's own colours, with its `buttons`.                                                          |
| `Bars`          | A horizontal bar chart; the bar that matters is teal.                                                                                          |
| `LineChart`     | One series over time with an optional dashed limit, such as an alarm threshold.                                                                |
| `Tracks`        | A timeline: rows over the same scale with the spans that are on, such as a week of hours.                                                      |
| `Callout`       | A tape label or a step number placed next to what it names.                                                                                    |
| `Isometric`     | The init wizard's and the Console's isometric diagram of a config. Give it the stage's whole width.                                            |

Each part's file starts with a comment on how to use it; `kit/types.ts` holds the shapes of their data. `Row`, `Bar` and
`Track` draw one item of `Rows`, `Bars` and `Tracks`; pictures pass data to the list part instead of using them
directly.

## Terminals

Output of a command never sits in a plain code block. Write a fenced block with the language `terminal`; the docs build
turns it into the terminal window, so it needs no import:

````mdx
```terminal title="acme-shop"
$ stacktape deploy --stage production --region eu-west-1
stacktape deploy
acme-shop / production  · eu-west-1

[[hide: Initialize]]
── Initialize ──────────────────────────────────────────────────────────
✓ Loading configuration · 311ms
[[/hide]]

── Deploy ──────────────────────────────────────────────────────────────
[[mark]]✓ Updating code directly — Updated 1 workload · 2.6s

✓ DEPLOYMENT SUCCESSFUL
  api: https://api.acme-shop.example
```
````

- Lines that start with `$ ` are typed, everything else is output. End a line with `\` to continue the command. Several
  commands may follow each other. Copy takes the commands, never the output.
- **The colours come from the text.** `kit/terminal-session.ts` knows what the CLI prints: phases, `✓ ✗ ! i`, steps with
  their time, `[x]` errors, hints, trees, URLs. Paste the output as the CLI prints it, or with its ANSI codes. If a line
  has a colour the rules do not know, write `[[green: text]]` (also red, yellow, blue, cyan, gray, bold).
- `[[mark]]` in front of a line puts the one line the text is about on teal. `[[hide: Label]]` … `[[/hide]]` folds a
  stretch the reader can open. Fold what the page is not about; do not cut it out.
- Long lines wrap under their own first word. Lines with aligned columns scroll instead, so the columns stay columns.
- `title` is the folder the command runs in. The examples use `acme-shop`.
- A block with no typed command is an excerpt of output: it gets no Copy and no prompt at the end.
- Show real output. Run the command, or take the text from its source in `apps/cli`.
  `tests/cli-command-examples.test.ts` checks every typed command against the CLI.

Inside a picture use the component, with `command` and `lines` (each with a `tone`), or the same plain text as `text`:

```astro
<Terminal command="stacktape deploy --stage production" lines={[{ text: 'Upload', tone: 'ok' }]} />
```

## The Console

A picture of the Console must be recognised as the Console at first sight, so nothing here is invented: sizes, colours
and icons are the Console's own (`kit/console/console.css`), and the navigation is its real one
(`kit/console/navigation.ts`). Open the real page first, then copy its title, labels, columns, buttons and order.

```astro
<ConsoleWindow crumbs={['acme-shop', 'production', 'mainDb']} tabs={PAGE_TABS.database} tab="Backups">
  <Table columns={['Snapshot', 'Status']} rows={[['before-migration', { status: { tone: 'ok', text: 'Ready' } }]]} />
</ConsoleWindow>
```

`ConsoleWindow` draws the header, the navigation with the right page lit (it finds it from `crumbs`; `active` names it
when they do not say it), the title, the tabs, and one panel around the slot.

- `open` leaves the panel out: place your own `Panel`s, `StageBar` or `PageHead`.
- `cut` tears the window off at the bottom, for a page that goes on.
- A `<Dialog slot="dialog" …>` lies over the dimmed page. Give the page behind it only a `PageHead` and an empty
  `Panel`.
- `bare` leaves out the navigation where there is room for it. Beside another part the window is narrow and leaves it
  out by itself.

The parts are in `kit/console/`. Those written in `.tsx` are imported by name
(`import { Table } from './kit/console/Table'`).

| Part                      | Use it for                                                                                             | Example                                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `PageHead`                | A page's title with its `?`, a quiet note, and its buttons in the slot.                                | `<PageHead title="Savings"><Button text="Weekly report" /></PageHead>`                              |
| `StageBar`                | The top of a project's page: name, repository, stages.                                                 | `<StageBar project="acme-shop" stages={[{ text: 'production', dot: 'ok' }]} active="production" />` |
| `SectionTabs`             | Tabs of a page built with `open`. Otherwise use the window's `tabs`.                                   | `<SectionTabs tabs={['Suggestions', 'History']} active="Suggestions" />`                            |
| `Segments`                | The torn-tape choice: modes, filters with counts.                                                      | `<Segments items={['History', 'Live tail']} active="History" />`                                    |
| `Panel`                   | A raised surface, with an optional `title`, `note` and `actions` slot.                                 | `<Panel title="Resources" note="5 deployed">…</Panel>`                                              |
| `Table`                   | Every list with columns. A cell is text, or an object with `icon`, `status`, `detail`, `unit`, `wrap`. | `<Table columns={['Resource', 'Status']} rows={rows} opens />`                                      |
| `Facts`                   | A name and its value, one under the other.                                                             | `<Facts facts={[{ label: 'Region', value: 'eu-west-1' }]} />`                                       |
| `Metric`                  | A number with its small chart. Put several in `<div class="cs-metrics">`.                              | `<Metric label="Requests" value="130K" values={[4, 6, 5]} />`                                       |
| `LogTimeline`, `LogLines` | The log viewer.                                                                                        | `<LogLines lines={[{ time: '13:47:02.118', level: 'error', text: 'TypeError: …' }]} />`             |
| `Status`                  | A state: its dot and the Console's own word.                                                           | `<Status tone="ok" text="Deployed" />`                                                              |
| `Button`                  | `primary` (teal, one per picture), `secondary`, `danger`, `plain`.                                     | `<Button text="Deploy stage" kind="primary" />`                                                     |
| `Field`, `Checkbox`       | Form controls. `on` gives a field the focus ring.                                                      | `<Field label="Channel" value="#alerts" kind="select" />`                                           |
| `Dialog`                  | A dialog, with its buttons in the `footer` slot.                                                       | `<Dialog slot="dialog" title="New channel">…</Dialog>`                                              |

- On a phone the navigation and the search go, a `Table` keeps the columns without `wide: true`, and tabs run out at the
  edge. Mark `wide` every column the picture can do without.
- Never draw your own button, tab, field or dialog. If a part is missing, add it to `kit/console/` with the Console's
  values.

## Rules

- **Size.** A picture fills the reading column. Text is never smaller than 12 px (0.75rem); the kit's sizes are 12 and
  13 px, headings 13–15 px. Nothing scales its text down to fit: parts stack instead.
- **Phone.** Every part lays itself out by the width of its `Figure` (container queries on `ig`), not the viewport.
  Below 34rem flows turn into columns, grids and splits into one column. The Console window looks at its own width and
  drops its navigation below 40rem. Check 390 px: no horizontal scrolling, no cut words, nothing below 12 px.
- **Colour.** Graphite greys from `Figure`'s `--ig-*` palette, brand teal for the one thing the picture is about (at
  most one teal sheet and one teal value or bar), status colours only for statuses, red only for errors and removed
  lines. Never pick a new grey in a picture.
- **Shape.** Square corners everywhere; only status dots and avatars may be round. Tape labels for names and step
  numbers, as on the website.
- **Type.** Montserrat for the few headings inside a picture, Geist for text, Geist Mono for anything typed: names from
  the config, commands, files, code. Ligatures are off, so code shows what is typed.
- **Text.** Real product words: Console labels from the Console source, CLI phases and options from `apps/cli`, resource
  names consistent across pictures (`acme-shop`, `api`, `mainDb`, `production`). Amounts are labelled as estimates;
  measured numbers name where they were measured. Short: a picture is read in a few seconds.
- **No motion, no script, no layout shift.** Everything renders at build time and has its final size on first paint.
- **Classes on kit parts.** A `class` passed to a kit part lands on that part's own element, outside the picture's style
  scope. Style it with `:global(.your-class)` (as `DeployPicture.astro` does for the repository's share of the flow).
- **Markup the formatter keeps.** dprint formats `.astro` files in CI and cannot settle on a layout for an expression
  that spans lines, such as a multi-line `.map()` or a ternary holding elements. Keep each `{…}` in markup to one short
  line: work values out in the frontmatter, hide an optional element with `hidden={!value}` (`Figure` makes `[hidden]`
  win over any `display`), and move an item with several children into its own component, as `Rows` does with `Row`.
