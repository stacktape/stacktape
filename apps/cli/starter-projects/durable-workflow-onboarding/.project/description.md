- Onboarding workflow on a [durable workflow](https://docs.stacktape.com/resources/compute/durable-workflow/): a welcome
  email, a one-day wait, a teammate's approval, then tips. Each step runs once, and the run survives deploys and waits.
- An HTTP API starts runs with `@stacktape/workflows` and answers the approval. Includes a local test with AWS's testing
  library and the ESLint rules for workflow code.
