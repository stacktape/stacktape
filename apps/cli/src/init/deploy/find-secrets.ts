/**
 * Which of the secrets a first deploy needs already exist in AWS, so the wizard shows them as saved instead of asking
 * for their values again. No value reaches the wizard.
 */

import { ListSecretsCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { createFetchHandler } from 'src/aws/fetch-handler';
import { runCliForResult } from './stacktape-account';

/** How many names one `ListSecrets` name filter takes. */
const NAMES_PER_REQUEST = 10;

/** The names that exist, or undefined when these credentials may not list secrets or AWS did not answer. */
export const findExistingSecrets = async ({
  names,
  region,
  profile,
  timeoutMs = 8_000
}: {
  names: readonly string[];
  region: string;
  /** The profile the deploy uses. Absent: the AWS SDK's own default chain. */
  profile?: string;
  timeoutMs?: number;
}): Promise<string[] | undefined> => {
  if (names.length === 0) return [];
  const client = new SecretsManagerClient({
    region,
    credentials: fromNodeProviderChain({
      ...(profile === undefined ? {} : { profile }),
      timeout: timeoutMs,
      maxRetries: 1
    }),
    // Bun's `node:https` stalls against the AWS SDK; every client in this CLI uses fetch instead.
    requestHandler: createFetchHandler({ requestTimeout: timeoutMs }),
    maxAttempts: 2
  });
  const wanted = new Set(names);
  const found = new Set<string>();
  const list = async (batch: string[], token: string | undefined): Promise<void> => {
    const page = await client.send(
      new ListSecretsCommand({
        // The filter matches the start of a name, so `STRIPE_KEY` also returns `STRIPE_KEY_OLD`.
        Filters: [{ Key: 'name', Values: batch }],
        MaxResults: 100,
        ...(token === undefined ? {} : { NextToken: token })
      })
    );
    for (const secret of page.SecretList ?? []) {
      if (secret.Name !== undefined && wanted.has(secret.Name)) found.add(secret.Name);
    }
    if (page.NextToken !== undefined) await list(batch, page.NextToken);
  };
  try {
    const all = [...wanted];
    const batches = Array.from({ length: Math.ceil(all.length / NAMES_PER_REQUEST) }, (_, index) =>
      all.slice(index * NAMES_PER_REQUEST, (index + 1) * NAMES_PER_REQUEST)
    );
    await Promise.all(batches.map((batch) => list(batch, undefined)));
    return [...found];
  } catch {
    return undefined;
  } finally {
    client.destroy();
  }
};

/** How many `secret get` processes run at once. */
const LOOKUPS_AT_ONCE = 5;

/**
 * The same for an account connected to Stacktape, whose credentials only a CLI command gets: `stacktape secret get`
 * for each name, which leaves the value out of its answer.
 */
export const findExistingSecretsWithCli = async ({
  names,
  region,
  awsAccount,
  run = runCliForResult
}: {
  names: readonly string[];
  region: string;
  awsAccount: string;
  run?: typeof runCliForResult;
}): Promise<string[] | undefined> => {
  const waiting = [...new Set(names)];
  const found: string[] = [];
  let isUnknown = false;
  const work = async () => {
    for (let name = waiting.shift(); name !== undefined && !isUnknown; name = waiting.shift()) {
      const result = await run({
        args: ['secret:get', '--secretName', name, '--region', region, '--awsAccount', awsAccount],
        timeoutMs: 30_000,
        timeoutMessage: 'AWS did not answer.'
      });
      if (result.ok) found.push(name);
      else if (!result.message.includes('ResourceNotFoundException')) isUnknown = true;
    }
  };
  await Promise.all(Array.from({ length: LOOKUPS_AT_ONCE }, work));
  return isUnknown ? undefined : found;
};
