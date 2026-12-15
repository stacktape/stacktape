import { tuiManager } from '@application-services/tui-manager';
import { CliError } from '@utils/errors';
import { argumentOrPrompt } from './argument-or-prompt';

/** The secret a command works with: the one on the command line, otherwise the one typed at the prompt. */
export const resolveSecretName = ({
  secretName,
  description
}: {
  secretName: string | undefined;
  description: string;
}) =>
  argumentOrPrompt({
    argName: 'secretName',
    value: secretName,
    code: 'CLI_SECRET_NAME_REQUIRED',
    ask: () => tuiManager.promptText({ message: 'Secret name:', description })
  });

export const requireSecretValueInput = ({
  secretFile,
  secretValue
}: {
  secretFile: string | undefined;
  secretValue: string | undefined;
}) => {
  // An empty value, from `--value ''` or empty stdin such as /dev/null in CI, is a mistake rather than a secret.
  if (!secretValue && !secretFile) {
    throw new CliError({
      category: 'CLI',
      code: 'CLI_SECRET_VALUE_REQUIRED',
      message: 'Missing required flag `--value` or `--file`.',
      hints: 'Provide `--value <value>` or `--file <path>`.'
    });
  }
};
