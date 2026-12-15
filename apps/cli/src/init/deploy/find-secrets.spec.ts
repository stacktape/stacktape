import { expect, test } from 'bun:test';
import { findExistingSecretsWithCli } from './find-secrets';

const lookUp = (answers: Record<string, 'exists' | 'missing' | 'denied'>) => {
  const asked: string[][] = [];
  const found = findExistingSecretsWithCli({
    names: Object.keys(answers),
    region: 'eu-west-1',
    awsAccount: 'production',
    run: async ({ args }) => {
      asked.push(args);
      const answer = answers[args[2]!];
      if (answer === 'exists') return { ok: true, message: 'secret get completed', data: {} };
      return {
        ok: false,
        message:
          answer === 'missing'
            ? "ResourceNotFoundException: Secrets Manager can't find the specified secret."
            : 'AccessDeniedException: not authorized'
      };
    }
  });
  return { asked, found };
};

test('finds the secrets that exist in a connected account, through the CLI', async () => {
  const { asked, found } = lookUp({ stripe: 'exists', resend: 'missing', auth: 'exists' });
  expect((await found)?.sort()).toEqual(['auth', 'stripe']);
  expect(asked[0]).toEqual([
    'secret:get',
    '--secretName',
    'stripe',
    '--region',
    'eu-west-1',
    '--awsAccount',
    'production'
  ]);
});

test('says nothing about the secrets when one could not be looked up', async () => {
  expect(await lookUp({ stripe: 'exists', resend: 'denied' }).found).toBeUndefined();
});
