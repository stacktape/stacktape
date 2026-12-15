import { publicFlag } from 'src/config/cli/public-names';
import type { StacktapeCliArgs } from 'src/config/cli/types';
import { CliError } from '@utils/errors';
import { canAskForConfirmation } from './agent-mode';

/**
 * The value of an argument a command needs, or the answer of the person at the terminal when it was not given. A value
 * on the command line always wins: whether the run is interactive decides only what happens without one.
 */
export const argumentOrPrompt = async ({
  argName,
  value,
  code = 'CLI_ARGUMENT_REQUIRED',
  ask,
  canAsk = canAskForConfirmation
}: {
  argName: keyof StacktapeCliArgs;
  value: string | undefined;
  code?: string;
  ask: () => Promise<string>;
  canAsk?: () => boolean;
}): Promise<string> => {
  const given = value?.trim();
  if (given) return given;
  const answer = canAsk() ? (await ask()).trim() : undefined;
  if (answer) return answer;
  const flag = `--${publicFlag(argName)}`;
  throw new CliError({
    category: 'CLI',
    code,
    message: `Missing required flag \`${flag}\`.`,
    hints: `Provide \`${flag} <value>\`.`
  });
};
