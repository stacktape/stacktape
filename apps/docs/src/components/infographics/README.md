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
| `Rows`          | The list inside a sheet: icon, name, detail, value, status. Icons are the Console's resource icons, in grey.                                   |
| `Status`        | A status in the Console's words, drawn with the shared `@stacktape/ui-react/badge`.                                                            |
| `Code`          | A few lines of a file, or a diff (`add`, `del`) with the line to look at marked `on`.                                                          |
| `Terminal`      | A command and what it prints; ticks for done lines, a square for a running one.                                                                |
| `ConsoleWindow` | A small Console page: header with where you are, optional navigation, the page.                                                                |
| `Message`       | A Slack post or an email Stacktape sends.                                                                                                      |
| `Bars`          | A horizontal bar chart; the bar that matters is teal.                                                                                          |
| `LineChart`     | One series over time with an optional dashed limit, such as an alarm threshold.                                                                |
| `Tracks`        | A timeline: rows over the same scale with the spans that are on, such as a week of hours.                                                      |
| `Callout`       | A tape label or a step number placed next to what it names.                                                                                    |
| `Isometric`     | The init wizard's and the Console's isometric diagram of a config. Give it the stage's whole width.                                            |

Each part's file starts with a comment on how to use it; `kit/types.ts` holds the shapes of their data. `Row`, `Bar` and
`Track` draw one item of `Rows`, `Bars` and `Tracks`; pictures pass data to the list part instead of using them
directly.

## Rules

- **Size.** A picture fills the reading column. Text is never smaller than 12 px (0.75rem); the kit's sizes are 12 and
  13 px, headings 13–15 px. Nothing scales its text down to fit: parts stack instead.
- **Phone.** Every part lays itself out by the width of its `Figure` (container queries on `ig`), not the viewport.
  Below 34rem flows turn into columns, grids and splits into one column, the Console window drops its navigation. Check
  390 px: no horizontal scrolling, no cut words, nothing below 12 px.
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
