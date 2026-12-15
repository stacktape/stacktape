import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { notificationManager } from '@domain-services/notification-manager';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { loadUserCredentials } from '../_utils/initialization';
import { resolveSecretName } from '../_utils/secret-input';

export const commandSecretDelete = async () => {
  const { args } = await loadUserCredentials();
  await notificationManager.init({ consoleApiAccess: !globalStateManager.isAccountFree });

  const secretName = await resolveSecretName({
    secretName: args.secretName,
    description: '(name of the AWS Secrets Manager secret to delete)'
  });

  await awsSdkManager.secrets.delete({ secretId: secretName });
  tuiManager.success(`Secret "${secretName}" deleted.`);
  await notificationManager.reportEvent({ type: 'SECRET_DELETED', title: `Secret "${secretName}" deleted` });

  return null;
};
