import { globalStateManager } from '@application-services/global-state-manager';
import { requireAwsField } from 'src/aws/response';
import { tuiManager } from '@application-services/tui-manager';
import { notificationManager } from '@domain-services/notification-manager';
import { consoleLinks } from '@stacktape/naming/console-links';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { CliError } from '@utils/errors';
import { loadRawFileContent } from '@utils/file-loaders';
import { canAskForConfirmation, isAgentMode } from '../_utils/agent-mode';
import { loadUserCredentials } from '../_utils/initialization';
import { requireSecretValueInput, resolveSecretName } from '../_utils/secret-input';

const provideOptions = ['Interactively using CLI', 'From file'];

export const commandSecretSet = async () => {
  const { args, region, workingDir } = await loadUserCredentials();
  await notificationManager.init({ consoleApiAccess: !globalStateManager.isAccountFree });

  const agentMode = isAgentMode(args);

  const hasValue = args.secretValue !== undefined;
  const hasFile = args.secretFile !== undefined;
  if (hasValue && hasFile)
    throw new CliError({
      category: 'CLI',
      code: 'CLI_SECRET_INPUT_CONFLICT',
      message: 'Use only one of --value or --file.'
    });
  const isTyped = !agentMode && !hasValue && !hasFile && Boolean(process.stdin.isTTY);
  if (isTyped) tuiManager.intro('Create Secret');
  // Before stdin is read, so that a run without a terminal and without a name fails at once.
  const secretName = await resolveSecretName({
    secretName: args.secretName,
    description: '(unique name for the AWS Secrets Manager secret)'
  });
  // `echo value | stacktape secret set name` ends the value with a newline that is not part of the secret.
  const stdinValue =
    !hasValue && !hasFile && !process.stdin.isTTY ? (await Bun.stdin.text()).replace(/\r?\n$/, '') : undefined;
  // Explicit input and piped stdin work in ordinary CLI mode as well as agent mode.
  if (!isTyped) {
    const secretValue = args.secretValue ?? stdinValue;
    requireSecretValueInput({ secretValue, secretFile: args.secretFile });

    let secretString: string;
    if (args.secretFile) {
      secretString = await loadRawFileContent({
        filePath: args.secretFile,
        workingDir
      });
    } else {
      // `requireSecretValueInput` rejects a run with neither a file nor a value.
      if (!secretValue) throw new Error('The secret has no value.');
      secretString = secretValue;
    }

    await createNamedSecret({
      agentMode,
      forceUpdate: args.forceUpdate,
      region,
      secretName,
      secretValue: secretString
    });
    return null;
  }

  const provideOption = await tuiManager.promptSelect({
    message: 'How do you want to provide the secret value?',
    options: provideOptions.map((option) => ({ label: option, value: option }))
  });
  let secretString: string;
  if (provideOption === provideOptions[0]) {
    secretString = await tuiManager.promptText({
      message: 'Secret value:',
      description: '(the value will be stored securely in AWS Secrets Manager)',
      isPassword: true
    });
  } else {
    const filePath = await tuiManager.promptText({
      message: 'Path to file:',
      description: '(the file content is stored as the secret value)'
    });
    secretString = await loadRawFileContent({
      filePath,
      workingDir
    });
  }
  await createNamedSecret({
    agentMode,
    forceUpdate: args.forceUpdate,
    region,
    secretName,
    secretValue: secretString
  });

  return null;
};

const createNamedSecret = async ({
  agentMode,
  forceUpdate,
  region,
  secretName,
  secretValue
}: {
  agentMode: boolean;
  forceUpdate?: boolean;
  region: Parameters<typeof consoleLinks.secretUrl>[0];
  secretName: string;
  secretValue: string;
}) => {
  const spinner = tuiManager.createSpinner({ text: 'Creating secret' });

  const secretList = await awsSdkManager.secrets.list();
  const matchingSecret = secretList.find(({ Name }) => Name === secretName);
  if (matchingSecret) {
    spinner.success({ text: 'Checked existing secrets' });

    if (forceUpdate) {
      const updateSpinner = tuiManager.createSpinner({ text: 'Updating secret' });
      await awsSdkManager.secrets.update({ secretId: requireAwsField(matchingSecret.ARN, 'ARN'), value: secretValue });
      updateSpinner.success({ text: `Secret "${secretName}" updated` });
      await notificationManager.reportEvent({ type: 'SECRET_UPDATED', title: `Secret "${secretName}" updated` });
      return;
    }
    if (!canAskForConfirmation()) {
      throw new CliError({
        category: 'CLI',
        code: 'SECRET_ALREADY_EXISTS',
        message: `Secret \`${secretName}\` already exists.`,
        hints: 'Use `--force-update` to overwrite the existing secret.'
      });
    }
    const shouldUpdate = await tuiManager.promptConfirm({
      message: `Secret with name "${secretName}" already exists. Would you like to update it?`
    });
    if (shouldUpdate) {
      const updateSpinner = tuiManager.createSpinner({ text: 'Updating secret' });
      await awsSdkManager.secrets.update({ secretId: requireAwsField(matchingSecret.ARN, 'ARN'), value: secretValue });
      updateSpinner.success({ text: `Secret "${secretName}" updated` });
      await notificationManager.reportEvent({ type: 'SECRET_UPDATED', title: `Secret "${secretName}" updated` });
      tuiManager.outro('Secret updated!');
    } else {
      tuiManager.outro('Aborted.');
    }
    return;
  }
  await awsSdkManager.secrets.create({ name: secretName, value: secretValue });
  spinner.success({ text: `Secret "${secretName}" created` });
  await notificationManager.reportEvent({ type: 'SECRET_CREATED', title: `Secret "${secretName}" created` });
  if (!agentMode) {
    tuiManager.info(`View at ${consoleLinks.secretUrl(region, secretName)}`);
    tuiManager.outro('Secret created!');
  }
};
