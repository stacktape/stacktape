# Stacktape analytics contract

This package owns the versioned vocabulary shared by the public sites, CLI, Console UI, and Console API. It contains no
SDK client and no application lifecycle code. Each application owns initialization and delivery for its runtime.

## Rules

- Use lower-case `snake_case` event and property names.
- Track a completed, high-value operation on the server when a server can authoritatively observe it. Client events
  describe intent or UI interaction and must not be counted as successful completion.
- Use the stable Stacktape user ID as `distinct_id` after authentication and the organization ID as PostHog's
  `organization` group key. Never use an email address or display name as an identifier.
- When the server reports something no user did (a scheduled job, a webhook), use `organization:<organization ID>` as
  `distinct_id`. Do not set `$process_person_profile: false` on it: PostHog does not link such an event to its group.
- Add `app`, `environment`, `schema_version`, and, where available, `app_version` to every custom event and exception.
- Do not send project names, repository URLs, organization names, config values, command argument values, request
  bodies, credentials, or secrets. Error text is passed through the shared redactor before capture.
- Expected validation, authentication, authorization, user-code, and cloud-provider errors remain product outcomes; only
  unexpected application failures are error-tracking issues.

## Website and docs events

`src/marketing.ts` decides which links and copied commands the website and the docs report. One click listener per site
recognizes a link by its address. Mark a page's part with `ctaPlacement('home_hero')` to name where its links stand, and
build links to the Console's sign-up with `getConsoleUrl`, which adds `utm_source` and `utm_content`.

Both sites start posthog-js with `getPublicSitePostHogConfig` from `src/web.ts`. It keeps the visitor's anonymous ID in
PostHog's cookie on `.stacktape.com`, with the same identity settings as the Console UI, so a sign-up in the Console
joins that visitor's earlier page views. The sites show no consent banner, by the owner's decision. Keep the three
identity settings equal in both places, or the join breaks without any error.

## Environments

Production uses the existing Stacktape PostHog project. Preview, development, and local runs must use an explicit
non-production project token or remain disabled. Runtime overrides use `POSTHOG_PROJECT_TOKEN`, `POSTHOG_HOST`, and
`POSTHOG_ENVIRONMENT` on servers/CLI and the corresponding public/Vite variables in browser builds.

Production traffic uses Stacktape's managed first-party PostHog proxy. That proxy is bound to the production project, so
non-production projects use PostHog's direct EU ingestion host to preserve project isolation.

Source-map uploads are enabled only when a scoped personal API key and project ID are supplied to the build. The
personal key is a CI secret; project ingestion tokens are public identifiers.
