# Writing a blog post

Each post is a folder with an `index.mdx` file and the post's images and videos beside it. The folder name is the URL:
`src/content/blog/sleeping-stages/index.mdx` is published at `/blog/sleeping-stages`. Use lowercase words joined by
hyphens.

[`kitchen-sink/index.mdx`](kitchen-sink/index.mdx) uses every component below with real content. Copy from it.

## Front matter

```yaml
---
title: Sleeping stages stop staging outside working hours
description: One or two sentences. The index, the feed, search results and link previews show it.
date: 2026-12-09
author: matus
kind: launch
series: { name: Launch, day: 3, of: 15 }
draft: true
---
```

| Field         | Required          | What it does                                                                                                                                           |
| ------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `title`       | yes               | The heading, the page title and the text of the link preview image.                                                                                    |
| `description` | yes               | Shown under the title, on the index and in the feed.                                                                                                   |
| `date`        | yes               | The publication date, `YYYY-MM-DD`. The index and the feed sort by it, newest first.                                                                   |
| `author`      | yes               | `matus` (Matúš Čongrády) or `simon` (Šimon Obetko). Add people in [`src/blog/authors.ts`](../../blog/authors.ts).                                      |
| `kind`        | yes               | `release` for a CLI release, `launch` for a launch-day post, `post` for anything else.                                                                 |
| `version`     | for `release`     | The CLI version the post announces, such as `4.2.0`. Shown above the title as "Release 4.2.0".                                                         |
| `series`      | no                | `{ name, day, of }`. Shown above the title as "Launch day 3 of 15", with links to the previous and next published posts of the same series at the end. |
| `cover`       | no                | An image in the post folder, such as `./cover.png`. Validated and processed; no layout shows it yet.                                                   |
| `draft`       | no, default false | A draft is built and reachable at its URL, but it is `noindex` and left out of the index, the feed and the sitemap. Every new post starts as a draft.  |

The build fails on a missing or misspelled field, an unknown author or a release post without `version`.

## Headings

Use `##` for sections and `###` inside them; the title is the only `#`. Every `##` and `###` gets a link to itself. A
post with four or more `##` sections gets an "On this page" list.

## Code blocks

Fenced code is highlighted when the site is built. Use `ts`, `yaml`, `bash`, `json`, `diff`, `python` or `dockerfile`.
Every block has a copy button.

````md
```ts title="stacktape.ts" {3-4}
export default defineConfig(() => ({
  resources: {
    api: new WebService({ resources: { cpu: 0.25, memory: 512 } }) // [!code ++]
  }
}));
```
````

- `title="…"` replaces the language label with a file name.
- `{3-4}` or `{2,5}` highlights lines. `// [!code highlight]` at the end of a line does the same.
- `// [!code ++]` and `// [!code --]` mark added and removed lines. Use the language's comment: `# [!code ++]` in YAML,
  Python, bash and Dockerfiles. The copy button leaves removed lines out.
- In a `bash` block, start commands with `$ `. Other lines are output, drawn in grey. The copy button copies only the
  commands.
- A `diff` block marks lines that start with `+` and `-`.

## Components

Posts use these without importing them. `pnpm fmt` formats MDX as Markdown, so put Markdown inside a component (a list,
several paragraphs) between blank lines, as in the `Callout` example, and do not use `{/* */}` comments: the formatter
breaks both.

### Figure

An image with a caption. Import the image from the post folder: the build resizes it, writes several widths and sets its
size. `framed` draws the Console window edge around a screenshot. `alt` defaults to the caption; set it when the caption
does not describe what the image shows.

```mdx
import costs from './costs-per-stack.png';

<Figure src={costs} framed caption="Costs per stack in the Console: month-to-date spend for every stage." />
```

Screenshots: PNG, 1440 px wide or less (the column is 688 px, and the build makes 2× versions). Photos: JPEG. Keep each
source file under 1 MB.

### Video

A short screen recording, muted and looping, with controls. It loads when it is near the screen and plays while it is on
screen. People who ask for reduced motion start it themselves. `poster` is the first frame and sets the size.

```mdx
import deploy from './deploy.mp4';
import deployWebm from './deploy.webm';
import deployPoster from './deploy.jpg';

<Video
  src={deploy}
  webm={deployWebm}
  poster={deployPoster}
  caption="A deployment from stacktape deploy to a live URL."
/>
```

Keep each video under 2 MB and under 20 seconds, 1280 px wide, without sound. Encode the MP4 as H.264 with
`-movflags +faststart`; the WebM is optional. Save the first frame as a JPEG for the poster:

```bash
$ ffmpeg -i recording.mov -vf scale=1280:-2,fps=24 -c:v libx264 -crf 28 -an -movflags +faststart deploy.mp4
$ ffmpeg -i deploy.mp4 -c:v libvpx-vp9 -b:v 0 -crf 40 -an deploy.webm
$ ffmpeg -i deploy.mp4 -frames:v 1 -q:v 4 deploy.jpg
```

### Callout

`note`, `warning` or `limits`. Use them sparingly: a release post states a surprising limit in one plain sentence
instead ([release notes guide](../../../../../docs/release-notes.md#feature-sections)). `title` replaces the default
title.

```mdx
<Callout kind="limits">

- Redis, OpenSearch and Kafka do not stop.
- A `POST` that arrives while the stage sleeps gets a `503`.

</Callout>
```

### Badge

Where a feature lives and whether it is finished: `cli` (Open-source CLI), `console` (Console) and `preview` (Preview).
Put them on their own line, right under the feature's heading.

```mdx
## Durable workflows

<Badge of="cli" /> <Badge of="preview" />
```

## Tables and collapsed lists

Markdown tables are styled for breaking changes and scroll sideways on a phone:

```md
| Removed     | Replacement     |
| ----------- | --------------- |
| `--devMode` | `stacktape dev` |
```

Put the long "Everything else" list in `<details>`. Leave a blank line after `<summary>` and before `</details>` so the
list inside is Markdown:

```mdx
<details>
<summary>11 smaller changes</summary>

- `stacktape stage sleep` puts a stage to sleep by hand.

</details>
```

## Previewing a draft

```bash
$ pnpm --filter @stacktape/website dev
```

Open `http://localhost:9002/blog/<folder>`. The link preview image is at `/blog/<folder>/og.png`. Before you publish,
run `pnpm --filter @stacktape/website test`, which builds the site and fails on invalid front matter, a missing caption
or a broken component. To publish, set `draft: false` (or remove it) and set `date` to the publication day.
