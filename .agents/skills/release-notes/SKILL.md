---
name: release-notes
description:
  Write the release notes for a Stacktape CLI release, the GitHub release body and the website blog post, from the
  changes between two versions. Use when asked for release notes, a changelog, a release post, or to run the
  release-notes pipeline for a version.
---

# Release notes

[The release notes guide](../../../docs/release-notes.md) is the standard: tiers, the feature template, skeletons, the
rules for facts, voice and visuals. Read it completely before starting. This skill is the orchestrator's checklist for
running its procedure with several models. The agent that runs this skill orchestrates; it does not write the copy.

## Models

| Step              | Model                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------- |
| Research          | Two independent runs: Claude Fable and GPT Sol (`codex`, newest `gpt-*-sol`, effort `high`) |
| Merge and visuals | The orchestrator                                                                            |
| Copy              | Gemini Neon                                                                                 |
| Verify            | Claude Fable and a GPT model (Sol or Astra), each checking the whole text                   |

Use the newest version of each model family the host offers. When a named model is unavailable, stop and tell the owner
which one; do not substitute another model on your own.

## Steps

1. **Scope.** Find the previous published version (`gh release list`) and confirm the range. Read the business documents
   in `apps/console/documents/business` when the submodule is available.
2. **Collect.** Run `pnpm release-notes:collect <previous> <version>`. Read the result once: note what is obviously
   internal and which areas changed most.
3. **Research.** Give both researchers the same task, the input file, and read access to current `main` of both
   repositories. Ask each for a brief with: every user-visible change with its tier and evidence, breaking changes in
   the order a user meets them, how to show each A item, the numbers that can be proven with their source, the claims to
   avoid, and open questions. Tell them to verify that each feature exists in code or docs. Keep words about attacks and
   exploits out of the GPT task; describe security features by what they check.
4. **Merge.** Write `.stacktape/release-notes/<version>/brief.md`. Where the researchers disagree, check the code. For
   every A item, check the released CLI or the production Console, not only the repository.
5. **Owner checkpoint** (minor and major): send the A list with one line each, the angle of the post, and the open
   questions. Wait for the answer.
6. **Visuals.** Make one visual per A item with the checked-in tools the guide names. Look at every image yourself
   before using it.
7. **Write.** Give the writer the brief, the visuals with their captions, the guide, the blog's authoring reference and
   one earlier post as an example. Describe the reader and the moment as the guide's first section does, and tell the
   writer the length limits. It writes `apps/website/src/content/blog/<slug>/index.mdx` and
   `apps/website/src/content/releases/<version>.md`, and may add no fact that the brief does not contain.
8. **Verify.** Give each verifier the brief and both texts. Ask for a list of: claims without support in the brief,
   wrong numbers, dead links, code that does not validate, text a developer with little AWS knowledge would not
   understand, and voice-rule violations. Fix what they find, in the copy or, when the brief was wrong, in the brief
   first. Build the website.
9. **Hand over.** Open one pull request with the post, the GitHub body and the visuals. Show the owner the rendered
   post. Publishing (merge, website deploy, `gh release edit`) needs the owner's approval each time.
