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

## Use a part directly in a page

A chart or diagram that is only data needs no file of its own. Give the part a `label` and it becomes a whole picture
with its frame; without one it is a part inside a `<Figure>`:

```mdx
<Limits
  label="Limits of a Lambda function. Timeout: up to 30 minutes, 20 seconds by default."
  limits={[{ name: 'timeout', value: '30', unit: 'min', set: 0.05, detail: '20 seconds by default' }]}
/>
```

`Architecture`, `Bars`, `Compare`, `Decision`, `Limits`, `LineChart`, `Scale`, `Sequence`, `Share` and `Timeline` work
this way, with `title`, `meta`, `source` and `caption` for the frame. Register the part in `src/pages/[...slug].astro`
the first time a page uses it. The LLM corpus keeps the `label` in the picture's place, so write it as a plain string
that states the facts.

Make a picture file instead when the picture combines parts, is used on several pages, or computes its numbers.

## Pick the part

Start from the question the reader has, not from the part.

- **What talks to what, and where is it?** `Architecture`. A function, its triggers and its database; a VPC's subnets.
- **In what order, and who starts it?** `Sequence`. A code swap inside a task, a webhook, a sign-in.
- **Which one do I need?** `Decision`. Function, web service, batch job or workflow.
- **How do these two or three differ?** `Compare`. Aurora Serverless, RDS and Aurora.
- **Which is more, and by how much?** `Bars`. Deploy times, prices.
- **What is the total made of?** `Share`; `Bars` with `series`. One bill; the same bill in three setups.
- **How does it change with load, time?** `LineChart`. A bill as requests grow, with the point where two lines cross.
- **How many run?** `Scale`. Instances at night, in the day and at a peak.
- **When does it run, and how long?** `Timeline`. A week of awake hours, retries with the waits between them.
- **What are the limits?** `Limits`. Longest run, largest memory, with where the default stands.
- **What will I see?** `ConsoleWindow`, `Terminal`. A dialog of the Console, the output of a command.

A fact that reads well in a sentence needs no picture, and a list of equal facts stays a table.

## The parts

`/dev/infographics/#kit` shows one example of every part, and `src/pages/dev/_KitParts.astro` is its source to copy
from. Each part's file starts with a comment on how to use it.

### Diagrams

- **`Architecture`** draws resources as the solids of the init wizard and the Console, the zones they stand in and the
  links between them. Describe it, don't draw it:

  ```mdx
  <Architecture
    label="The api web service in a VPC reads mainDb."
    zones={[
      { id: 'aws', kind: 'account', name: 'Your AWS account' },
      { id: 'vpc', in: 'aws', kind: 'vpc', name: 'VPC' }
    ]}
    nodes={[
      { id: 'api', in: 'vpc', type: 'web-service', name: 'api', mono: true, detail: 'Web service' },
      { id: 'db', in: 'vpc', type: 'relational-database', name: 'mainDb', mono: true, on: true }
    ]}
    links={[{ from: 'api', to: 'db', label: 'Port 5432' }]}
  />
  ```

  - `type` is a Stacktape resource type, or `user`, `internet`, `computer`, `code`, `api`. Zone kinds are `account`,
    `region`, `vpc`, `public`, `private`, `zone` (an availability zone) and `place`.
  - `on` lights up the one resource the picture is about. Links are `main` (teal, with light moving along them), `quiet`
    or `bad`; add `dashed` for what only happens sometimes, `step` to number them, `back` for an answer.
  - The build places everything, routes the links and fills the width. Resources in one column stand in the order you
    list them. A drawing that does not fit **fails the build** and says by how many pixels: shorten names and labels, or
    take out a column. Five columns is the most; three or four read best.
  - A second copy is drawn for phones. It runs down, and becomes one column with its links at the side when even that is
    too wide.

- **`Sequence`**: two to five `actors`, the `messages` between them in order. `tone` is `on`, `reply` or `bad`; a
  message from an actor to itself is something it does; `{ pause: 'A minute later' }` lets time pass.
- **`Decision`**: up to five yes-or-no `questions` about the reader's own app, each with the answer a yes leads to, and
  `otherwise` for the rest. Ask first what rules out the most. Link the answers with `href`.
- **`Compare`**: two or three `options` with the same three to five `facts`, the recommended one `on`.
- **`Isometric`**: the isometric scene of a config. It needs the stage's whole width and is tall, so keep it for the
  pictures that open a subject (`StackPicture` on the Introduction); everything else uses `Architecture`.

### Charts

- **`Bars`**: `bars` with a `value`, the one that matters `on`. `unit` goes into every number (`$`, `s`, `GB`). `groups`
  repeats the comparison for several cases, `series` with `parts` stacks, `range` draws the spread behind a median.
  Times go from the fastest to the slowest.
- **`LineChart`**: `series` with `points` and `x` for both axes; `stacked`, `step`, a `limit`, `marks` for moments. Each
  line carries its name at its end. `values` alone is the small one for a sheet.
- **`Timeline`**: `rows` of `spans` over one `scale`. A span's `tone` is `on`, `off`, `wait`, `bad` or `event`.
- **`Share`**: up to four `parts`, the small ones together as `rest`.
- **`Limits`**: two to four `limits`; `set` is where the default stands, from 0 to 1.
- **`Scale`**: three to five `steps` with the `copies` that run.

Numbers come from the repository, never from memory. `list-prices.ts` holds the AWS list prices and
`deploy-benchmarks.ts` the measured deploy times that the charts use, each with the line to pass as `source`; add a
price or a measurement there and compute from it. Say what the example is (size, region, traffic) in `source`. A shape
that only explains something, such as an example week, is called an example in its title.

### Frames and scenes

| Part            | What it is                                                                                                                                   |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `Figure`        | The frame of every picture: the stage, the `ig` container, the palette, the screen-reader `label`. `readable` when the picture holds links.  |
| `Place`         | Where things are, for scenes made of sheets: "Your repository", "Your machine". Optional teal `tag`.                                         |
| `Sheet`         | One bounded thing: a file, a stack, a list. A bar with `title` (mono for names) and `meta`. `tone="on"` lights the one the picture is about. |
| `Flow`, `Arrow` | Parts in order with arrows between them; under 34rem the flow becomes a column and arrows point down. `label`, `note`, `dashed`, `back`.     |
| `Grid`, `Step`  | Numbered steps (`1`, `2`…) in two columns, one on a phone. Step titles say what happens.                                                     |
| `Split`         | Before and after, side by side, each under a tape label; the recommended side in teal.                                                       |
| `Rows`          | The list inside a sheet: icon, name, detail, value, status. Icons are the Console's resource icons, in grey.                                 |
| `Status`        | A status in the Console's words, drawn with the shared `@stacktape/ui-react/badge`.                                                          |
| `Code`          | A few lines of a file, or a diff (`add`, `del`) with the line to look at marked `on`.                                                        |
| `Terminal`      | A command and what it prints; ticks for done lines, a square for a running one.                                                              |
| `ConsoleWindow` | A small Console page: header with where you are, optional navigation, the page.                                                              |
| `Message`       | A Slack post or an email Stacktape sends.                                                                                                    |
| `Callout`       | A tape label or a step number placed next to what it names.                                                                                  |

Boxes of text joined by `Flow` arrows are the weakest picture here. Use `Flow` when a file, a terminal or a Console page
is what the reader should recognise, and `Architecture` whenever the boxes would be resources.

## Build a picture file

1. Copy the closest picture: `VpcPicture` or `LambdaTriggersPicture` for an architecture, `CodeSwapPicture` for a
   sequence, `LambdaCostPicture` for a chart with computed numbers, `CodeDeployPicture` for a before/after. Name it
   `<Subject>Picture.astro`.
2. Start the file with a comment that says what the picture shows and where each fact comes from (a source file or a
   docs page). Check every label, number and behaviour against the code or the Console source before you draw it.
3. Compose it from kit parts only. A picture's own `<style>` holds little more than text inside a sheet or the share of
   a part in a flow.
4. Write the `label`: one to three sentences a screen reader reads instead of the parts.
5. Add it to the gallery and check it at 1440 px and at 390 px; register it when a page first uses it.

## Change the kit

- Charts and diagrams are plain React drawn at build time (`kit/charts`, `kit/parts`, `kit/architecture`), each behind a
  thin `.astro` wrapper. No part ships JavaScript.
- The solids and the zone icons come from `@stacktape/ui-react` (`isometric-diagram/resource-solid`,
  `resource-icon/aws-zone-icon`), which the docs read from its `dist`: run `pnpm --filter @stacktape/ui-react run build`
  after changing it.
- Restart `astro dev` after changing a `.ts` file of the kit; it keeps the old one.
- The four series colours (`SERIES` in `kit/charts/numbers.ts`) were checked for colour-blind readers on the kit's
  panels. Do not add a fifth.

## Rules

- **Size.** A picture fills the reading column. Text is never smaller than 12 px (0.75rem); the kit's sizes are 12 and
  13 px, headings 13–15 px. Nothing scales its text down to fit: parts stack instead.
- **Phone.** Every part lays itself out by the width of its `Figure` (container queries on `ig`), not the viewport.
  Below 34rem flows turn into columns, grids and splits into one column, the Console window drops its navigation. Check
  390 px: no horizontal scrolling, no cut words, nothing below 12 px.
- **Colour.** Graphite greys from `Figure`'s `--ig-*` palette, brand teal for the one thing the picture is about (at
  most one teal sheet and one teal value or bar), status colours only for statuses, red only for errors and removed
  lines. Resources bring their own colours as solids; the other series colours are for charts. Never pick a new grey in
  a picture.
- **Shape.** Square corners everywhere; only status dots and avatars may be round. Tape labels for names and step
  numbers, as on the website.
- **Type.** Montserrat for the few headings inside a picture, Geist for text, Geist Mono for anything typed: names from
  the config, commands, files, code. Ligatures are off, so code shows what is typed.
- **Text.** Real product words: Console labels from the Console source, CLI phases and options from `apps/cli`, resource
  names consistent across pictures (`acme-shop`, `api`, `mainDb`, `production`). Amounts are labelled as estimates;
  measured numbers name where they were measured. Short: a picture is read in a few seconds.
- **No script, no layout shift.** Everything renders at build time and has its final size on first paint.
- **Motion only where it explains.** Light moves along a link to show which way traffic goes. It is CSS only, never
  changes a size, and stops when the reader prefers reduced motion. Nothing fades or slides in.
- **Classes on kit parts.** A `class` passed to a kit part lands on that part's own element, outside the picture's style
  scope. Style it with `:global(.your-class)` (as `DeployPicture.astro` does for the repository's share of the flow).
- **Markup the formatter keeps.** dprint formats `.astro` files in CI and cannot settle on a layout for an expression
  that spans lines, such as a multi-line `.map()` or a ternary holding elements. Keep each `{…}` in markup to one short
  line: work values out in the frontmatter, hide an optional element with `hidden={!value}` (`Figure` makes `[hidden]`
  win over any `display`), and move an item with several children into its own component, as `Rows` does with `Row`.
