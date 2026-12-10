- Start the onboarding of a user. The run ID comes from the user ID, so a second call returns the same run:

  ```bash
  curl -X POST <API_GATEWAY_URL>/users/u_1/onboarding
  ```

- See the run and its steps. It waits for one day after the welcome email:

  ```bash
  stacktape workflow show onboarding onboarding-u_1 --stage <stage> --region <region>
  ```

  The Stacktape Console shows the same run under the `onboarding` resource, on the **Runs** tab.

- After the wait, the run waits for a teammate's approval. Approve it from the CLI, or with the **Approve** button on
  the run in the Console:

  ```bash
  stacktape workflow approve onboarding onboarding-u_1 --stage <stage> --region <region> --result '{"approvedBy":"ana"}'
  ```

- Run the local test. It skips the one-day wait:

  ```bash
  npm test
  ```

- To approve from your own app, make `src/email.ts` send real email. The approval email then carries a callback ID,
  and the approver's link can call `POST /approvals` with it. Anyone who has the callback ID can answer the run, so keep
  it out of logs and public pages.
