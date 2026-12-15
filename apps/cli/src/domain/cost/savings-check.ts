import { stacktapeTrpcApiManager } from '@application-services/stacktape-trpc-api-manager';
import { stageSavingsAnswerSchema } from '@stacktape/console-api/cost-findings';
import type { CostRulesAnswer, CostRulesInput } from '@stacktape/cost/rules-contract';
import { TRPCClientError } from '@trpc/client';
import { CliError } from '@utils/errors';
import { z } from 'zod';

/**
 * Why the savings rules did not run. They run in the Stacktape Console API, so without it the command fails: an empty
 * list of findings would read as "nothing to save". A refused key keeps its own message and hint.
 */
export const savingsNotCheckedError = (error: unknown): CliError => {
  if (error instanceof CliError && error.code !== 'STACKTAPE_API_REQUEST_FAILED') return error;
  const cause = error instanceof CliError ? error.cause : error;
  const code: unknown = cause instanceof TRPCClientError ? cause.data?.code : undefined;
  // The API does not know this check, or not in the form this version sends and reads it.
  const versionMismatch = code === 'NOT_FOUND' || code === 'BAD_REQUEST' || error instanceof z.ZodError;
  const reason = versionMismatch
    ? 'The Stacktape API does not support the savings check of this CLI version'
    : `The Stacktape API could not run the savings check (${error instanceof Error ? error.message : 'unknown error'})`;
  return new CliError({
    category: 'API_SERVER',
    code: 'COST_SAVINGS_NOT_CHECKED',
    message: `${reason}, so your stages were not checked for savings.`,
    hints: versionMismatch
      ? 'Update the CLI with `stacktape upgrade`, then run `stacktape cost` again.'
      : 'Check your internet connection, then run `stacktape cost` again. The command only reads, so nothing changed.',
    cause: error
  });
};

/** Sends what the rules read of one stage to the Console API, and returns what they propose. */
export const checkStageSavings = async (input: CostRulesInput): Promise<CostRulesAnswer> => {
  try {
    const answer = await stacktapeTrpcApiManager.apiClient.stageSavings(input);
    // Without `strictNullChecks`, zod's types make every nullable field optional. The Console, which has it, proves that
    // this schema and the type agree (`costs/finding-format.ts`).
    return stageSavingsAnswerSchema.parse(answer) as CostRulesAnswer;
  } catch (error) {
    throw savingsNotCheckedError(error);
  }
};
