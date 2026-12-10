/**
 * Disposable real-AWS fixture for `scripts/real-aws/durable-workflow-cli-canary.ts`: one durable workflow and one
 * function connected to it. The canary drives the workflow's runs with the `workflow` CLI commands, and starts and
 * approves a run through `@stacktape/workflows` inside the function, with the variable and permissions `connectTo`
 * gives it.
 *
 * The canary installs `package.json` here and sets the owner variable; the default only keeps the file loadable.
 */
import { defineConfig } from '@stacktape/config-authoring';

export default defineConfig(() => {
  const canaryOwner = process.env.STP_AWS_DURABLE_CLI_CANARY_OWNER ?? 'local';
  return {
    resources: {
      jobs: {
        type: 'durable-workflow',
        properties: {
          packaging: { type: 'js-bundle', properties: { entryfilePath: './src/workflow.ts' } },
          runtime: 'nodejs24.x',
          memory: 256,
          timeout: 60,
          runTimeout: 3600,
          historyRetentionDays: 1
        }
      },
      starter: {
        type: 'function',
        properties: {
          packaging: { type: 'js-bundle', properties: { entryfilePath: './src/starter.ts', bundleAwsSdk: true } },
          runtime: 'nodejs24.x',
          memory: 256,
          timeout: 30,
          connectTo: ['jobs']
        }
      }
    },
    stackConfig: {
      tags: [
        { name: 'stacktape-canary-owner', value: canaryOwner },
        { name: 'owner', value: 'durable-workflows' }
      ]
    }
  };
});
