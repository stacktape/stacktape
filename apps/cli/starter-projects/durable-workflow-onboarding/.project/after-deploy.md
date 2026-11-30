- Start the onboarding of a user. The run ID comes from the user ID, so a second call returns the same run:

  ```bash
  curl -X POST <API_GATEWAY_URL>/users/u_1/onboarding
  ```

- See the run and its steps. It waits for one day after the welcome email:

  ```bash
  stacktape workflow show onboarding onboarding-u_1 --stage <stage> --region <region>
  ```

  The Stacktape Console shows the same run under the `onboarding` resource, on the **Runs** tab.

- After the wait, the run asks for approval and logs the callback ID. Approve it through the API, with the callback ID
  from `workflow show` or from the logs of `onboarding`:

  ```bash
  curl -X POST <API_GATEWAY_URL>/approvals \
    -H "Content-Type: application/json" \
    -d '{"callbackId": "<callback-id>", "approvedBy": "ana"}'
  ```

  Or approve it from the CLI:

  ```bash
  stacktape workflow approve onboarding onboarding-u_1 --stage <stage> --region <region> --result '{"approvedBy":"ana"}'
  ```

- Run the local test. It skips the one-day wait:

  ```bash
  npm test
  ```
