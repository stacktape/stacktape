- Before the first deploy, store a random value that signs the sessions:
  `stacktape secret set better-auth-secret`. You can make one with `openssl rand -base64 32`.
- Open the **URL** printed to the terminal, create an account and add a project.
- When you add your own domain, add it to `allowedHosts` in `src/lib/auth.ts` too.
- The starter does not send emails. Add
  [email verification and password reset](https://www.better-auth.com/docs/authentication/email-password) before you launch.
