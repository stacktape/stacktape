import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { CliError } from '@utils/errors';
import {
  getInstallsUrl,
  getLatestStacktapeRelease,
  getStacktapeVersion,
  isNewerStacktapeVersion
} from '@utils/versioning';
import { valid } from 'semver';
import {
  detectInstallationType,
  getInstallerUrl,
  getUpgradeCommand,
  runNativeInstaller,
  runPackageManagerUpgrade,
  verifyUpgradeOnPath
} from './utils';

export const commandUpgrade = async () => {
  const currentVersion = getStacktapeVersion();
  const requestedVersion = globalStateManager.args.newVersion?.replace(/^v/, '');
  if (requestedVersion !== undefined && !valid(requestedVersion)) {
    throw new CliError({
      category: 'CLI',
      code: 'CLI_UPGRADE_INVALID_VERSION',
      message: `"${requestedVersion}" is not a Stacktape version.`,
      hints: 'Pass a version such as `4.0.1`, or leave it out to install the latest version.'
    });
  }
  const { version: latestVersion, installsUrl } = requestedVersion
    ? { version: requestedVersion, installsUrl: getInstallsUrl(requestedVersion) }
    : await getLatestStacktapeRelease();

  if (requestedVersion === currentVersion) {
    tuiManager.success(`Stacktape ${currentVersion} is already installed.`);
    return { upgraded: false, currentVersion, latestVersion };
  }
  if (!requestedVersion && !isNewerStacktapeVersion(latestVersion, currentVersion)) {
    tuiManager.success(`Already on latest Stacktape (${currentVersion}).`);
    return { upgraded: false, currentVersion, latestVersion };
  }

  const installation = await detectInstallationType();
  const installerUrl = getInstallerUrl(installsUrl);
  const upgradeCommand = getUpgradeCommand(installation, { installerUrl, version: latestVersion });
  const versions = `from ${tuiManager.makeBold(currentVersion)} to ${tuiManager.makeBold(latestVersion)}`;

  if (installation.installationType === 'native' || installation.installationType === 'package-global') {
    if (installation.installationType === 'native') {
      tuiManager.info(`Upgrading Stacktape ${versions} with the installer from ${installerUrl}`);
      await runNativeInstaller({ installerUrl, version: latestVersion });
    } else {
      tuiManager.info(`Upgrading Stacktape ${versions}:\n  ${tuiManager.colorize('yellow', upgradeCommand)}`);
      await runPackageManagerUpgrade(upgradeCommand);
    }
    await verifyUpgradeOnPath({ version: latestVersion, installedBy: upgradeCommand });
    tuiManager.success(`Stacktape upgraded to ${tuiManager.makeBold(latestVersion)}.`);
    return { upgraded: true, currentVersion, latestVersion };
  }

  const instruction = {
    'package-local': 'Stacktape is a dependency of your project. To upgrade it',
    'package-temporary': `You run Stacktape through \`${upgradeCommand.split(' ')[0]}\`, which keeps using the version it downloaded first. To use ${latestVersion}`,
    'python-package': 'Stacktape runs from its Python package. Change the version where you pin `stacktape`, or',
    unknown: 'Stacktape could not tell how it was installed. To upgrade it'
  }[installation.installationType];
  tuiManager.info(
    `Stacktape ${tuiManager.makeBold(latestVersion)} is available (you have ${currentVersion}).\n${instruction}, run:\n  ${tuiManager.colorize('yellow', upgradeCommand)}`
  );
  return { upgraded: false, currentVersion, latestVersion, upgradeCommand };
};
