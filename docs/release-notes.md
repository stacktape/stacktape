# Release notes

Every CLI release gets release notes written from one researched brief. The brief produces two texts: the body of the
GitHub release and, for minor and major releases, a post on the website blog. Coding agents write both; the owner
approves them before publication. The `release-notes` skill (`.agents/skills/release-notes/SKILL.md`) runs the procedure
described here.

Release notes cover the CLI and the Console together. A CLI release includes the Console changes that reached production
since the previous release, because users experience them as one product.

## Who reads them, and what they are for

The reader is one of the two personas in the private business documents (`apps/console/documents/business`): a fullstack
or backend developer with little or medium AWS knowledge, or the CTO who decides whether the team adopts Stacktape. Many
arrive from Hacker News, a newsletter or a GitHub notification and have never used Stacktape. They give the page under a
minute.

So release notes are also a marketing channel. Each text must make clear, within its first sentences, what changed for
the reader and how their work gets easier. Lead every feature with the reader's experience and give the mechanism in one
clause at most. Saying plainly why a change is good for the reader is welcome; every sentence must still be a fact.

The owner rejected the first v4 drafts (December 2026) as "too technical", with too much about known issues and required
actions, and too long. On 14 December he asked for the texts to be "more of a marketing material than super-honest
technical release notes", with much less upgrade advice, the structure of the 3.7.0 release, and features picked for how
interesting they are rather than how much code changed. The rules below follow from that.

**Pick by marketability.** Choose the A items by how well they sell to the two personas: a pain they feel, a difference
from other platforms, something that can be shown, and a claim technical readers believe. A major release post also
covers the earlier releases of the previous major version that were never announced.

## What each release gets

| Release                | GitHub release body              | Blog post               |
| ---------------------- | -------------------------------- | ----------------------- |
| Patch (`4.1.1`)        | Yes, 60 to 200 words             | No                      |
| Minor (`4.2.0`)        | Yes, 250 to 500 words and a list | Yes, 400 to 800 words   |
| Major (`5.0.0`)        | Yes, 350 to 700 words and a list | Yes, 900 to 1,500 words |
| Preview (`5.0.0-rc.1`) | Yes, short                       | No                      |

Word counts are prose only, without code and captions. They are upper bounds, not targets: shorter is better when
nothing a reader needs is missing. Never compress sentences to fit; cut a feature or a detail instead and link the docs.

The GitHub body is complete on its own. A reader of the releases page, the Atom feed or a notification email must learn
what changed without following a link.

## Where the files live

- `apps/website/src/content/releases/<version>.md` is the GitHub release body. It is committed so that it is reviewed in
  the same pull request as the post, and published with `gh release edit` (see [Procedure](#procedure)).
- `apps/website/src/content/blog/<slug>/` holds the blog post and its images and videos. The blog's own
  [authoring reference](../apps/website/src/content/blog/README.md) lists the front matter and components.
- `apps/website/public/release-notes/<version>/` holds the images the GitHub release body shows (see
  [Visuals](#visuals)).
- `.stacktape/release-notes/<version>/` (ignored by Git) holds the working files: the collected input, each researcher's
  brief and the merged brief.

## What goes in

Sort every user-visible change into one tier. The tier decides how much space it gets.

| Tier | What belongs in it                                                      | How it appears                                                                  |
| ---- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| A    | A change in what a user can do that makes their work noticeably easier. | Its own section in the post, one short paragraph in the GitHub body.            |
| B    | A change a user will notice, which one sentence explains.               | One plain line in the post's "also new" list and in the GitHub body's list.     |
| C    | A fix or small improvement.                                             | One line in the GitHub body's collapsed list, only if a user could run into it. |

At most three A items in a minor release and seven in a major one. When more qualify, keep the ones a new user should
hear about first.

Leave out:

- Known issues. Fix them or leave them for the docs.
- Tests, refactors, CI, internal tooling, dependency updates with no effect on users, changes reverted inside the range,
  and typo fixes in the docs.
- Config keys, flags, error codes and AWS internals that the reader does not need to try the feature.
- A feature that is merged but not live in production.

## Breaking changes and upgrades

Breaking changes belong in the docs: a major release has an upgrade guide, which stays the complete reference. Release
texts summarize, briefly:

- **The major post** has one short section for users of the previous major version: their stacks keep running until they
  deploy with the new version, and the upgrade guide lists what changes. Two to four sentences, no tables. It comes
  after the features, just before "Get started".
- **The major GitHub body** says the same in one or two sentences with the guide link, collapsed in `<details>`.
- **A minor or patch GitHub body** has collapsed "Upgrade notes" only when a change would hurt a user who upgrades
  without reading: one short plain sentence for each such change, saying what to do. The minor post links to them in one
  sentence and does not repeat them.

Upgrade notes always go at the end of a text, after the features and the collapsed list, never at the top: the reader
first learns what they get. These always appear somewhere, however small: security fixes, and anything that changes what
a user pays or which data leaves their AWS account.

## Feature sections

An A section in a post is 80 to 150 words:

1. **What the reader can do now, and why it helps**, from their side. "Change one line of code and it's live in seconds,
   because Stacktape updates only the code."
2. **Show it.** One visual, a short code sample or the command to try it. Most A sections have one, so the text does not
   read as a wall of prose; skip it only when nothing would help the reader.
3. **A limit that would surprise someone who tries it**, folded into one plain sentence, when there is one. No limits
   callouts.
4. **A link to the docs page.**

## Skeletons

Every text follows the shape of the [3.7.0 release](https://github.com/stacktape/stacktape/releases/tag/3.7.0):
highlights first, then lists of one-sentence bullets that start with a bold title (`- **Title** — sentence`). GitHub
bodies use these headings and end with the community links:

```md
## :star2: Highlights

## :rocket: New Features

## :sparkles: Improvements

## :hammer: Bug fixes

[Docs](https://docs.stacktape.com) • [Slack](<invite link>) • [X](https://x.com/stacktape)
```

Blog posts use the same order without emoji: each highlight is its own `##` section, then `## More new features`,
`## Improvements` and, in minor posts, a short `## Bug fixes`. Leave out a section that would be empty.

### GitHub body, patch and minor

1. One sentence that says what the release brings.
2. The A items: a heading that links to the post's section and two or three sentences each, with the post's image (as a
   GIF for a video), config sample or command where it has one. One visual per item at most. A patch release has no A
   items, only a short list of fixes.
3. New features, improvements and bug fixes as bold-title bullets, one sentence each.
4. Upgrade notes, if needed, collapsed in `<details><summary>Upgrade notes</summary>` (see above).
5. The upgrade command and the community links.

### Blog post, minor

1. Two sentences: what the release brings and who will notice.
2. The A sections.
3. The B items as bold-title lists: more new features, improvements, at most six bug fixes.
4. One sentence linking the GitHub release for upgrade notes.
5. The upgrade command.

### Major release

- **The post** introduces the new version to someone who may not know Stacktape: two or three sentences on what
  Stacktape is and what the version changes, at most seven A sections with a visual each, the short section for users of
  the previous major version, and how to start.
- **The GitHub body** has the summary, the A items as short paragraphs linking to the post with a visual each, the
  collapsed list, the upgrade paragraph and how to start.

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

The writer follows [the guide for product text](../.agents/prompts/writing-product-text.md). For release notes in
particular:

1. Start from the effect on the reader, then the reason in one clause.
2. Prefer the concrete effect to an adjective: "a code change goes live without CloudFormation" over "blazing fast".
   Praise words such as "powerful", "seamless" and "effortless" carry no information.
3. "You" is the reader. "We" is welcome for what we built.
4. Use plain, short sentences that read aloud well. No rhetorical questions, no "it's not X, it's Y", no exclamation
   marks, and no emoji outside the GitHub section headings.
5. Light marketing is expected: say plainly why a feature is good for the reader and give its strongest true fact. Every
   sentence must still be true; leave limits a reader would not miss to the docs.
6. Titles say what the reader gets: "Stages that sleep when nobody uses them", not "Supercharge your staging" and not
   "`sleep` configuration".

A feature section in this voice:

> ### Staging that sleeps when nobody uses it
>
> A staging environment usually runs all night and all weekend for nobody. Tell Stacktape your working hours, and it
> stops the stage outside them and starts it again before you're back. Or let it sleep after 30 minutes without requests
> and wake up when someone opens it. The compute stops billing while it sleeps; storage and load balancers keep billing.
>
> _(the three-line config)_

The same feature, too technical:

> `sleep.schedule` stops ECS services (desired count 0), Lambda provisioned concurrency and RDS instances outside the
> configured window; `whenIdle` triggers after 30 minutes of zero ALB requests.

The same feature, too much marketing:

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
8. **Publish**, after the owner approves the pull request: merge it, deploy the website (`pnpm deploy:web`), then
   publish the body. GitHub shows every newline of a release body as a line break, so join the wrapped lines first:

   ```bash
   $ npx prettier --parser markdown --prose-wrap never < apps/website/src/content/releases/<version>.md > /tmp/body.md
   $ gh release edit <version> --notes-file /tmp/body.md
   ```

## The release note line in pull requests

The pull request template asks for a release note: one sentence for users, or `none`. Write it when you open the pull
request, while you still know what changed for the user. Step 1 collects these lines, so a good one saves the research
from reconstructing it from the diff.
