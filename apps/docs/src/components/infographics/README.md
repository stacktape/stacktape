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
  label="Limits of a Lambda function. Timeout: up to 30 minutes, 20 seconds by default. Memory: up to 10,240 MB, 1,024 MB by default."
  limits={[
    { name: 'timeout', value: '30', unit: 'min', set: 0.05, detail: '20 seconds by default' },
    { name: 'memory', value: '10,240', unit: 'MB', set: 0.1, detail: '1,024 MB by default' }
  ]}
/>
```

`Architecture`, `Bars`, `Compare`, `Decision`, `Lanes`, `Limits`, `LineChart`, `Scale`, `Sequence`, `Share` and
`Timeline` work this way, with `title`, `meta`, `source` and `caption` for the frame. Register the part in
`src/pages/[...slug].astro` the first time a page uses it. The LLM corpus keeps the `label` in the picture's place, so
write it as a plain string that states the facts.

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
- **What gets through, and what is stopped?** `Lanes`. The data that leaves an account, the checks on each way to
  production.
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
    or `bad`; add `dashed` for what only happens sometimes, `step` to number them, `back` for one that runs against the
    reading direction, such as an answer: it meets its resources a little lower than the other links.
  - The build places everything, routes the links and fills the width. Resources in one column stand in the order you
    list them. A drawing that does not fit **fails the build** and says by how many pixels: shorten names and labels, or
    take out a column. Five columns is the most; three or four read best.
  - A second copy is drawn for phones. It runs down, and becomes one column with its links at the side when even that is
    too wide. The column follows the links, so list them in the order things happen.
  - A zone's name moves off a link that would cross it, and leaves the drawing when no place is free. Keep zone names to
    one or two words.

- **`Sequence`** shows who does what, in order. Two to five `actors`, and the `messages` between them:

  ```mdx
  <Sequence
    label="The browser sends an order to api, which stores it in mainDb and answers. A minute later it sends the receipt."
    actors={[
      { id: 'browser', name: 'Browser', type: 'computer' },
      { id: 'api', name: 'api', type: 'function', mono: true },
      { id: 'db', name: 'mainDb', type: 'relational-database', mono: true }
    ]}
    messages={[
      { from: 'browser', to: 'api', text: 'POST /orders', mono: true },
      { from: 'api', to: 'db', text: 'Stores the order', tone: 'on' },
      { from: 'api', to: 'browser', text: '201 Created', mono: true, tone: 'reply' },
      { pause: 'A minute later' },
      { from: 'api', to: 'api', text: 'Sends the receipt' }
    ]}
  />
  ```

  - `tone` is `on` for the message the picture is about, `reply` or `bad`. A message from an actor to itself is
    something it does. `mono` is for what is sent as typed.
  - Use it when the order is the point. When only the connections matter, use `Architecture`, with `step` on its links
    if two or three need a number.

- **`Decision`** picks one resource or option for the reader's own app. Up to five yes-or-no `questions`:

  ```mdx
  <Decision
    label="Use a queue when one service does the work, a topic when every service needs each message, otherwise an event bus."
    readable
    questions={[
      {
        ask: 'Does one service do the work?',
        yes: { name: 'SQS queue', type: 'sqs-queue', href: '/resources/messaging/sqs-queue/' }
      },
      { ask: 'Does every service need each message?', yes: { name: 'SNS topic', type: 'sns-topic' } }
    ]}
    otherwise={{ name: 'Event bus', type: 'event-bus', detail: 'Rules pick who gets what' }}
  />
  ```

  Ask first what rules out the most. Add `readable` when the answers are links. Leave `type` out when the answers are
  not resources, and set `mono` when they are values typed in the config.

- **`Compare`** puts two or three options next to each other, with the same three to five `facts`:

  ```mdx
  <Compare
    label="A function is billed for each request and runs up to 30 minutes. A web service is billed by the hour, without a limit."
    facts={['Billed', 'Longest run']}
    options={[
      { name: 'Function', type: 'function', text: 'Quiet hours.', facts: ['Each request', '30 minutes'], on: true },
      { name: 'Web service', type: 'web-service', text: 'Steady traffic.', facts: ['By the hour', 'No limit'] }
    ]}
  />
  ```

  `on` marks the one to take when nothing else decides, and `pick` is the text on its label. A fact is text, or `true`
  and `false` for a tick and a dash. With more than three options, or facts that are sentences, write a table.

- **`Lanes`** shows several ways from one place to another and what stands across them:

  ```mdx
  <Lanes
    label="A deploy from CI is approved and checked by guardrails. A deploy from a laptop is only checked by guardrails."
    to={{ name: 'Production', account: true, type: 'web-service' }}
    gates={[
      { name: 'Approval', detail: 'Your CI' },
      { name: 'Guardrails', detail: 'Stacktape CLI' }
    ]}
    lanes={[
      { name: 'CI pipeline', type: 'code', checks: [true, true] },
      { name: 'Laptop', type: 'computer', checks: [false, true] }
    ]}
  />
  ```

  Give a lane one of `checks` per gate, or `to` and `toDetail` for what arrives at its end; a lane with neither stops at
  the edge of `from`. `DataFlowPicture` shows the second form. When the links branch or meet, use `Architecture`.

- **`Isometric`** is the isometric scene of a config. It needs the stage's whole width and is tall, so keep it for the
  pictures that open a subject (`StackPicture` on the Introduction); everything else uses `Architecture`. It takes the
  normalized config and goes inside a `<Figure>` in a picture file:

  ```astro
  <Isometric id="diagram-tab" config={config} resourceTitles={titles} phone={{ nodes, links, room: 270 }} />
  ```

  Its names are SVG text and would shrink on a phone, so `phone` says the same stack as an `Architecture` drawing and
  takes its place there. `room` is the width in pixels that drawing has when it stands inside something with padding.

### Charts

The numbers in these examples are only there to show the props. Never copy a number from here.

- **`Bars`** compares amounts. The bar that matters is `on`; times go from the fastest to the slowest:

  ```mdx
  <Bars
    label="A code swap takes 12 seconds and a full deploy 95 seconds."
    title="Time until the new code runs"
    unit="s"
    bars={[
      { label: 'Code swap', value: 12, on: true },
      { label: 'Full deploy', value: 95 }
    ]}
    source="Where the numbers were measured."
  />
  ```

  `unit` goes into every number (`$`, `s`, `GB`). `groups` repeats the comparison for several cases, `series` with
  `parts` in each bar stacks, `range` draws the spread behind a median.

- **`LineChart`** shows how something changes with load or time:

  ```mdx
  <LineChart
    label="One function costs less than a container until about 10 million requests a month."
    title="Monthly cost as requests grow"
    unit="$"
    series={[
      {
        name: 'Function',
        points: [
          [0, 0],
          [20, 32]
        ]
      },
      {
        name: 'Container',
        points: [
          [0, 16],
          [20, 16]
        ],
        color: 'grey'
      }
    ]}
    x={{
      to: 20,
      title: 'Million requests a month',
      ticks: [
        { at: 0, label: '0' },
        { at: 20, label: '20' }
      ]
    }}
    marks={[{ at: 10, label: 'Same cost' }]}
  />
  ```

  Each line carries its name at its end. `step` is for what changes in steps, `stacked` for parts that add up, `limit`
  for a threshold, `marks` for moments. On a phone the ticks that would touch are left out; the first and the last stay.
  `values` alone, with `start` and `end`, is the small chart for a sheet or a Console panel.

- **`Timeline`** shows when something runs and for how long:

  ```mdx
  <Timeline
    label="The stage is awake from 7:48 to 19:06 and asleep the rest of the day."
    title="A working day"
    scale={24}
    rows={[
      {
        label: 'api',
        mono: true,
        type: 'web-service',
        spans: [
          { from: 0, to: 7.8, text: 'Asleep', tone: 'off' },
          { from: 7.8, to: 19.1, text: 'Awake' },
          { from: 19.1, to: 24, tone: 'off' }
        ]
      }
    ]}
    ticks={[
      { at: 0, label: '0:00' },
      { at: 12, label: '12:00' },
      { at: 24, label: '24:00' }
    ]}
  />
  ```

  A span's `tone` is `on` (the default), `off`, `wait`, `bad` or `event`. A text that does not fit its span on a phone
  is left out there, so the row's label and the ticks must be enough.

- **`Share`** splits one total into up to four `parts`, the small ones together as `rest`:

  ```mdx
  <Share
    label="The database is $62 of a $120 bill, the containers $41 and the rest $17."
    total="$120 a month"
    unit="$"
    parts={[
      { name: 'Database', value: 62 },
      { name: 'Containers', value: 41, detail: '2 tasks' },
      { name: 'Other', value: 17, rest: true }
    ]}
  />
  ```

  To compare the same parts for several totals, use `Bars` with `series`.

- **`Limits`** shows two to four limits in large type. [Use a part directly in a page](#use-a-part-directly-in-a-page)
  has its example. `set` is where the default stands, from 0 to 1, and `detail` says it in words.

- **`Scale`** shows how many copies run, in three to five `steps`:

  ```mdx
  <Scale
    label="The web service runs one task at night, three during the day and eight at a peak."
    type="web-service"
    unit="task"
    steps={[
      { load: 'Night', copies: 1 },
      { load: 'Day', copies: 3 },
      { load: 'Peak', copies: 8, detail: 'maxInstances: 8', on: true }
    ]}
  />
  ```

  It draws at most eight copies and writes `+17` for the rest of 25. For the curve over a day, use `LineChart` with a
  `step` series.

Numbers come from the repository, never from memory. `list-prices.ts` holds the AWS list prices and
`deploy-benchmarks.ts` and `packaging-benchmarks.ts` the measured times and sizes that the charts use, each with the
line to pass as `source`; add a price or a measurement there and compute from it. Say what the example is (size, region,
traffic) in `source`. A shape that only explains something, such as an example week, is called an example in its title.

### Frames and scenes

| Part            | What it is                                                                                                                                   |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `Figure`        | The frame of every picture: the stage, the `ig` container, the palette, the screen-reader `label`. `readable` when the picture holds links.  |
| `Place`         | Where things are, for scenes made of sheets: "Your repository", "Your machine". Optional teal `tag`.                                         |
| `Sheet`         | One bounded thing: a file, a stack, a list. A bar with `title` (mono for names) and `meta`. `tone="on"` lights the one the picture is about. |
| `Flow`, `Arrow` | Parts in order with arrows between them; under 34rem the flow becomes a column and arrows point down. `label`, `note`, `dashed`, `back`.     |
| `Grid`          | Parts side by side that do not lead to each other, in two columns (or `columns={3}`), one on a phone.                                        |
| `Split`         | Before and after, side by side, each under a tape label; the recommended side in teal.                                                       |
| `LayerStack`    | Layers as a stack of slabs, the base at the bottom; teal for the ones the picture is about. `compact` when three stand side by side.         |
| `Rows`          | The list inside a sheet: AWS icon in colour, name, detail, value, status.                                                                    |
| `Code`          | A few lines of a file, or a diff (`add`, `del`) with the line to look at marked `on`. Strings, comments and keywords are coloured.           |
| `Terminal`      | A terminal window with a command and its output. See [Terminals](#terminals).                                                                |
| `ConsoleWindow` | A page of the Stacktape Console. See [The Console](#the-console).                                                                            |
| `Message`       | A Slack post or an email Stacktape sends, in Slack's own colours, with its `buttons`.                                                        |
| `Callout`       | A tape label or a step number placed next to what it names.                                                                                  |

Boxes of text joined by `Flow` arrows are the weakest picture here. Use `Flow` when a file, a terminal or a Console page
is what the reader should recognise, and `Architecture` whenever the boxes would be resources.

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

| Part                      | Use it for                                                                                                                                                                      | Example                                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `PageHead`                | A page's title with its `?`, a quiet note, and its buttons in the slot.                                                                                                         | `<PageHead title="Savings"><Button text="Weekly report" /></PageHead>`                                   |
| `StageBar`                | The top of a project's page: name, repository, stages.                                                                                                                          | `<StageBar project="acme-shop" stages={[{ text: 'production', dot: 'ok' }]} active="production" />`      |
| `SectionTabs`             | Tabs of a page built with `open`. Otherwise use the window's `tabs`.                                                                                                            | `<SectionTabs tabs={['Suggestions', 'History']} active="Suggestions" />`                                 |
| `Segments`                | The torn-tape choice: modes, filters with counts.                                                                                                                               | `<Segments items={['History', 'Live tail']} active="History" />`                                         |
| `Panel`                   | A raised surface, with an optional `title`, `note` and `actions` slot.                                                                                                          | `<Panel title="Resources" note="5 deployed">…</Panel>`                                                   |
| `Table`                   | Every list with columns. A cell is text, or an object with `icon`, `status`, `detail`, `unit`, `wrap`, `share` (a thin bar with its percentage), `states` (a project's stages). | `<Table columns={['Resource', 'Status']} rows={rows} opens />`                                           |
| `StatusRows`              | The first panel of an incident, an error or a security page: what is wrong, why, and what to do.                                                                                | `<StatusRows rows={[{ tone: 'error', title: 'Still failing', text: 'for 19m', action: 'View fix' }]} />` |
| `Facts`                   | A name and its value, one under the other.                                                                                                                                      | `<Facts facts={[{ label: 'Region', value: 'eu-west-1' }]} />`                                            |
| `Metric`                  | A number with its small chart. Put several in `<div class="cs-metrics">`. `tile` is the large one of the Metrics page, with a `note`; `on` is the chosen tile.                  | `<Metric label="Requests" value="130K" values={[4, 6, 5]} />`                                            |
| `LogTimeline`, `LogLines` | The log viewer. `requests={false}` leaves out the request column.                                                                                                               | `<LogLines lines={[{ time: '13:47:02.118', level: 'error', text: 'TypeError: …' }]} />`                  |
| `Status`                  | A state: its dot and the Console's own word.                                                                                                                                    | `<Status tone="ok" text="Deployed" />`                                                                   |
| `Button`                  | `primary` (teal, one per picture), `secondary`, `danger`, `plain`.                                                                                                              | `<Button text="Deploy stage" kind="primary" />`                                                          |
| `Setting`                 | A line of a settings page: its name, what it is, and at the end a select (`value`), a switch (`on`) or a `Button` in the slot.                                                  | `<Setting label="Sleep when unused" detail="After 30 minutes" on />`                                     |
| `Field`, `Checkbox`       | Form controls. `on` gives a field the focus ring.                                                                                                                               | `<Field label="Channel" value="#alerts" kind="select" />`                                                |
| `Dialog`                  | A dialog, with its buttons in the `footer` slot.                                                                                                                                | `<Dialog slot="dialog" title="New channel">…</Dialog>`                                                   |

- On a phone the navigation and the search go, a `Table` keeps the columns without `wide: true`, and tabs run out at the
  edge. Mark `wide` every column the picture can do without.
- A line of text in a panel is `<p class="cs-intro">`. `Rows`, `Code` and the charts also go straight into a `Panel` and
  take its padding.
- Never draw your own button, tab, field or dialog. If a part is missing, add it to `kit/console/` with the Console's
  values.

## Build a picture file

1. Copy the closest picture: `VpcPicture` or `LambdaTriggersPicture` for an architecture, `CodeSwapPicture` for a
   sequence, `LambdaCostPicture` for a chart with computed numbers, `SecretsPicture` for a page of the Console. Name it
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
  Below 34rem flows turn into columns, grids and splits into one column. The Console window looks at its own width and
  drops its navigation below 40rem. Check 390 px: no horizontal scrolling, no cut words, nothing below 12 px.
- **Colour.** Graphite greys from `Figure`'s `--ig-*` palette, brand teal for the one thing the picture is about (at
  most one teal sheet and one teal value or bar), status colours only for statuses, red only for errors and removed
  lines. Resources bring their own colours as solids; the other series colours are for charts. Never pick a new grey in
  a picture.
- **Shape.** Square corners everywhere; only status dots and avatars may be round. Tape labels for names and step
  numbers, as on the website.
- **Config code.** Write it as the docs do: TypeScript, one class per resource in a variable, and the variable where
  another resource needs it (`connectTo: [mainDb, uploads]`), never its name as a string.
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
