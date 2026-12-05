# Release notes

Every CLI release gets release notes written from one researched brief. The brief produces two texts: the body of the
GitHub release and, for minor and major releases, a post on the website blog. Coding agents write both; the owner
approves them before publication. The `release-notes` skill (`.agents/skills/release-notes/SKILL.md`) runs the procedure
described here.

Release notes cover the CLI and the Console together. A CLI release includes the Console changes that reached production
since the previous release, because users experience them as one product.

## What each release gets

| Release                | GitHub release body | Blog post                 |
| ---------------------- | ------------------- | ------------------------- |
| Patch (`4.1.1`)        | Yes                 | No                        |
| Minor (`4.2.0`)        | Yes                 | Yes, 800 to 2,000 words   |
| Major (`5.0.0`)        | Yes                 | Yes, 2,000 to 3,000 words |
| Preview (`5.0.0-rc.1`) | Yes, short          | No                        |

The GitHub body is complete on its own. A reader of the releases page, the Atom feed or a notification email must learn
what changed without following a link.

## Where the files live

- `apps/website/src/content/releases/<version>.md` is the GitHub release body. It is committed so that it is reviewed in
  the same pull request as the post, and published with `gh release edit <version> --notes-file <file>`.
- `apps/website/src/content/blog/<slug>/` holds the blog post and its images and videos. The blog's own
  [authoring reference](../apps/website/src/content/blog/README.md) lists the front matter and components.
- `apps/website/public/release-notes/<version>/` holds the images the GitHub release body shows (see
  [Visuals](#visuals)).
- `.stacktape/release-notes/<version>/` (ignored by Git) holds the working files: the collected input, each researcher's
  brief and the merged brief.

## What goes in: three tiers

Sort every user-visible change into one tier. The tier decides how much space it gets.

| Tier | What belongs in it                                                                          | How it appears                                                     |
| ---- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| A    | A change in what a user can do or must do, which needs an explanation or an example to use. | Its own section, in the [feature template](#feature-template).     |
| B    | A change a user will notice, which one or two sentences explain.                            | One bullet that starts with a bold name and ends with a docs link. |
| C    | A fix or small improvement a user could run into.                                           | One line in the list at the end, grouped by area.                  |

At most four A items in a minor release and eight in a major one. When more qualify, keep the ones a new user should
hear about first and move the others to B.

These always appear, whatever their size: breaking changes, security fixes, changed defaults, and anything that changes
what a user pays or which data leaves their AWS account.

Leave out: tests, refactors, CI, internal tooling, dependency updates with no effect on users, changes that were
reverted inside the range, and typo fixes in the docs. Leave out a feature that is merged but not live in production, or
label it as coming.

## Feature template

Every A section has the same five parts, in this order.

1. **The problem**, in one or two sentences, from the user's side.
2. **What changed.** What the user can do now, and the command or config that does it.
3. **Show it.** One code sample, terminal recording or Console screenshot. One is enough; choose the one that proves the
   claim.
4. **Limits.** What it does not do, what it costs, when it does not apply. Never skip this part. If the feature truly
   has no limit worth naming, the section is probably a B item.
5. **A link to the docs page.**

Mark the heading when it helps the reader: whether the feature is in the open-source CLI or needs the Console, and
`Preview` when the docs call it that.

## Skeletons

### GitHub body, patch and minor

1. One sentence that says what the release is about.
2. **Breaking changes and required actions**, if there are any. Each one states what to do.
3. **Highlights**: the A items, three or four lines each, with one image at most and a link to the section of the blog
   post. A patch release has no highlights.
4. **Added**, **Changed** and **Fixed**: the B and C items, grouped under CLI, Console and Docs. Each line is written
   for a user and ends with the pull request number.
5. The upgrade command.
6. The compare link for the full list of commits.

Aim for about 10,000 characters. When the text is too long, leave out C items a user is unlikely to meet or move them
into `<details>`; never shorten it by abbreviating sentences. GitHub rejects bodies over 125,000 characters.

### Blog post, minor

1. Two sentences: what the release is and who should care.
2. The highlights as a list of links to the sections below.
3. The upgrade command.
4. The A sections in the feature template, most important first.
5. **Smaller improvements**: the B items.
6. **Breaking changes**, as a table, when there are any.
7. A link to the GitHub release for the full list.

### Major release

A major release has too many changes for one text. Split it into layers and let each layer link to the next.

- **The post** stays at 2,000 to 3,000 words. It opens with the upgrade box (the upgrade command and the link to the
  upgrade guide in the docs), presents at most eight A items at about 150 words and one visual each, and ends with
  everything else collapsed by area. Longer explanations go into separate posts that the A sections link to.
- **The GitHub body** has the summary, the upgrade command and guide link, the breaking changes as tables
  (`Removed → Use instead`, `Changed → What to do`, `Deprecated → Until when`), the highlights as links to the post, and
  the full list inside `<details>`.
- **The upgrade guide** in the docs stays the complete reference for migration. The release notes summarize it and link
  to it; they do not copy it.

## Rules for facts

- **Live, not merged.** Check that a feature works in the released CLI or in the production Console before you write
  about it. The private readiness document can lag behind production, so check production itself.
- **Code is validated.** A config sample must type-check against the released configuration types, and a command must
  have been run. Prefer samples that already exist in the docs, which the docs build validates.
- **Numbers state their method**: what was measured, on which version, on what machine, how many runs. A chart is
  ordered from fastest to slowest and includes the cases where Stacktape loses.
- **No claim from the avoid list** in the merged brief. Standing entries: "fully automated", "zero downtime", "no
  lock-in", "all your data stays in your account", and any saving given as a percentage.
- **No customer names, quotes or numbers** without the owner's written approval.
- **Every link resolves.** Docs links point at pages that are published, not only merged.

## Voice

Write like the docs. The reader is an engineer deciding whether this matters to them.

1. Say what it does, then what it doesn't.
2. Prefer a command, a file name or a measured number to an adjective. Words such as "powerful", "seamless" and "blazing
   fast" carry no information.
3. "You" is the reader. Use "we" only for a decision or an admission.
4. Use short, plain sentences. No rhetorical questions, no "it's not X, it's Y", no exclamation marks, no emoji. Never
   compress to fit a length: no telegraphic sentences without a subject, no lists of flags in parentheses, no shorthand
   such as `~5 min`, `$3.70/M` or `DB`. When a section is too long, cut a detail and keep the docs link.
5. Titles describe: "Stages that sleep", not "Supercharge your staging".

An A section that follows the template and this voice:

> ### Stages that sleep
>
> A staging stage usually runs all night and all weekend for nobody.
>
> With `sleep`, Stacktape stops a non-production stage outside the hours you set and starts it again before they begin.
> With `whenIdle`, it stops the stage after 30 minutes without requests and wakes it when someone opens its address.
>
> _(config sample)_
>
> **Limits.** A sleeping stage costs less, not nothing: load balancers, NAT gateways and database storage keep billing.
> A wake takes minutes, not seconds. Production stages ignore `sleep`.

The same feature, written the way we do not write:

> Supercharge your staging environments with intelligent sleep scheduling and unlock massive savings, effortlessly.

## Visuals

Every visual comes from a checked-in script, so it can be made again when the CLI or the Console changes. Do not paste a
manual screenshot.

| Visual                | Made with                                                                                                   |
| --------------------- | ----------------------------------------------------------------------------------------------------------- |
| Terminal recording    | A tape in `apps/website/media/tapes/`, recorded with `pnpm --filter @stacktape/website media:record <tape>` |
| Code image for social | `pnpm --filter @stacktape/website media:code-card <snippet>`                                                |
| Console screenshot    | A shot file in the Console's capture lane (`apps/console/ui/e2e/ui-capture/README.md`, private)             |
| Console recording     | A tour file in the same lane                                                                                |

The [media guide](../apps/website/media/README.md) covers the tapes and the code images. Copy the files a post uses into
the post's folder and commit them with the post.

- **Code** stays text in the blog post and in the GitHub body, so readers can copy it. Code as an image is only for
  places that cannot render code.
- **Console screenshots** use the demo organization, never a real customer's data. Say "demo data" in the caption.
- **Every image and video has a caption** that states what the reader should see in it, and alternative text.
- **The GitHub body loads images from `https://stacktape.com/release-notes/<version>/<file>`.** Put a copy of each image
  it uses in `apps/website/public/release-notes/<version>/`: the website build gives the post's own images hashed
  addresses, which a release body cannot link to. GitHub does not play a video from another site, so use the tape's GIF
  there. Do not upload images to GitHub: in the releases feed those links stop working after five minutes. The website
  must therefore be deployed before the GitHub body is published.

## Procedure

1. **Collect.** `pnpm release-notes:collect <previous-version> <version>` writes the changes of both repositories and
   the release-note lines from pull requests to `.stacktape/release-notes/<version>/input.md`.
2. **Research, twice.** Two different models each write a brief from the input, the docs and the code, without seeing
   the other's work. A brief lists every change with its tier and evidence, how to show each A item, the numbers that
   can be proven, and the claims to avoid.
3. **Merge.** The orchestrating agent merges the briefs, resolves disagreements by checking the code and production, and
   writes `brief.md`.
4. **Owner checkpoint**, for minor and major releases: the A list and the angle of the post.
5. **Visuals.** Create the capture files and recordings the brief asks for, and validate the code samples.
6. **Write.** A third model writes the post and the GitHub body from the brief, the visuals, this guide and the blog's
   authoring reference. It adds no fact that is not in the brief.
7. **Verify.** The two research models check the texts against the brief: every claim, number, link and code sample, and
   the voice rules. The website build must pass.
8. **Publish**, after the owner approves the pull request: merge it, deploy the website, then run
   `gh release edit <version> --notes-file apps/website/src/content/releases/<version>.md`.

## The release note line in pull requests

The pull request template asks for a release note: one sentence for users, or `none`. Write it when you open the pull
request, while you still know what changed for the user. Step 1 collects these lines, so a good one saves the research
from reconstructing it from the diff.
