import { isAbsolute, join } from 'node:path';
import { globalStateManager } from '@application-services/global-state-manager';
import { applicationManager } from '@application-services/application-manager';
import { tuiManager } from '@application-services/tui-manager';
import { selectAwsCredentialProfile } from '@application-services/global-state-manager/credential-source';
import { detectLocalAwsSelectors } from '@application-services/global-state-manager/local-aws-account';
import { resolveRegionValue } from '@application-services/global-state-manager/invocation-target';
import {
  describeRegionChoice,
  isUnattended,
  regionForNewConfig,
  runInit,
  type MachineRegionSource
} from 'src/init/run-init';
import { openBrowser } from '../_utils/browser';
import { canAskForConfirmation, isAgentMode } from '../_utils/agent-mode';
import { requiredSecrets } from '@stacktape/config-inference/compose/required-secrets';
import { initUsingStarterProject } from './using-starter-project';
import { createWizardSignInDependencies } from './wizard-sign-in';

export const commandInit = async () => {
  const args = globalStateManager.args;

  // The region later commands would use on this machine, in the CLI's order. `AWS_REGION`, which the AWS SDKs read,
  // counts too: init used it before Stacktape deploys looked at the config.
  const resolvedRegion = resolveRegionValue({
    envRegion: process.env.AWS_DEFAULT_REGION || process.env.AWS_REGION,
    defaultRegion: globalStateManager.persistedState?.cliArgsDefaults?.region,
    profileRegion: globalStateManager.profileRegion
  });
  const machineRegion = resolvedRegion?.value;
  const machineRegionSource: MachineRegionSource | undefined =
    resolvedRegion?.source === 'env'
      ? { kind: 'environment', variable: process.env.AWS_DEFAULT_REGION ? 'AWS_DEFAULT_REGION' : 'AWS_REGION' }
      : resolvedRegion?.source === 'default'
        ? { kind: 'stacktape-defaults' }
        : resolvedRegion?.source === 'profile'
          ? { kind: 'aws-profile', profile: globalStateManager.awsProfileName }
          : undefined;

  if (args.starterId || args.starterProject) {
    const region = regionForNewConfig(machineRegion);
    return initUsingStarterProject({
      region,
      regionChoice: describeRegionChoice(region, machineRegion, machineRegionSource)
    });
  }

  const projectDirectory = globalStateManager.args.projectDirectory;
  const repositoryRoot = projectDirectory
    ? isAbsolute(projectDirectory)
      ? projectDirectory
      : join(process.cwd(), projectDirectory)
    : process.cwd();

  // The profile a deploy on this machine would use, selected as the deploy selects it, so the wizard names the AWS
  // account the deploy goes to rather than whichever one the SDK's default chain finds.
  const awsProfile = selectAwsCredentialProfile({
    environmentProfile: process.env.AWS_PROFILE,
    persistedProfile: globalStateManager.persistedState?.cliArgsDefaults?.profile,
    environment: process.env
  });

  // The order a signed-in deploy picks the AWS account in: what the environment selects, then the saved account.
  const { environmentKeys, profile: environmentProfile } = detectLocalAwsSelectors({ environment: process.env });
  const defaultAwsAccount = globalStateManager.persistedState?.cliArgsDefaults?.awsAccount;

  // Blank lines space the text for a person; in the JSONL stream they would be empty log records.
  const print = (line: string) => {
    if (line !== '' || !isAgentMode()) tuiManager.printLines([line]);
  };

  // Agent mode speaks JSONL to another program, so a browser would be pointless there whatever the
  // user asked for.
  const headless = args.headless === true || isAgentMode();

  applicationManager.setInterruptionEnding(() => {
    print('\nStopped.');
    return { finished: false };
  });

  const outcome = await runInit({
    repositoryRoot,
    // `--noBrowser` asks for the address, so it needs no display here: the browser may be on another computer.
    ...(headless
      ? { presentation: 'terminal' as const }
      : args.noBrowser === true && !isUnattended()
        ? { presentation: 'browser' as const }
        : {}),
    ...(args.codingAgent === undefined ? {} : { codingAgent: args.codingAgent }),
    ...(args.configFormat === undefined ? {} : { configFormat: args.configFormat }),
    ...(args.infrastructureType === undefined ? {} : { mode: args.infrastructureType }),
    ...(args.awsAccount === undefined ? {} : { awsAccount: args.awsAccount }),
    ...(awsProfile === undefined ? {} : { awsProfile }),
    ...(environmentKeys ? { environmentAws: 'keys' } : environmentProfile ? { environmentAws: 'profile' } : {}),
    ...(defaultAwsAccount ? { defaultAwsAccount } : {}),
    ...(machineRegion === undefined ? {} : { machineRegion }),
    ...(machineRegionSource === undefined ? {} : { machineRegionSource }),
    // `--noBrowser` still starts the wizard and still prints its address; it only stops us from
    // deciding which browser sees it. That matters over a forwarded port, and for anyone whose
    // default browser is not the one they work in.
    ...(args.noBrowser === true ? {} : { openBrowser: async (url: string) => openBrowser(url) }),
    // Only the browser presentation has a page to sign in from; the terminal one deploys nothing.
    ...(headless ? {} : { signIn: createWizardSignInDependencies() }),
    interactive: canAskForConfirmation(),
    onOutput: print
  });

  if (outcome.presentation === 'browser') {
    // The wizard owns the session from here: the server holds the state, the page answers the questions, and the
    // process stays up until Ctrl+C or until the server idles out. Both ends print the same last words and run the
    // same close, which stops a running deploy and reports the session.
    let lastWordsPrinted = false;
    const printLastWords = () => {
      if (lastWordsPrinted) return;
      lastWordsPrinted = true;
      for (const line of ['', ...(outcome.ending?.().lines ?? [])]) print(line);
    };
    applicationManager.setInterruptionEnding(() => {
      const { finished, stopsDeploy } = outcome.ending!();
      if (stopsDeploy) print('\nStopping...');
      else printLastWords();
      return { finished };
    });
    applicationManager.registerCleanUpHook(async () => {
      await outcome.close?.();
      printLastWords();
    });
    await outcome.whenClosedItself;
    return null;
  }

  if (outcome.nothingToDeploy !== undefined) throw outcome.nothingToDeploy;

  const { configFile, result, price, nextSteps } = outcome;
  if (!isAgentMode() || configFile === undefined || result === undefined) return null;
  const { projectName, resources } = result.composition.config;
  return {
    configFile: configFile.path,
    existingConfigFile: configFile.existingPath,
    projectName,
    region: configFile.region,
    resources: Object.entries(resources).map(([name, { type }]) => ({
      name,
      type,
      monthlyPrice: price?.byResource[name]
    })),
    monthlyPrice: price?.monthly,
    requiredSecrets: requiredSecrets(resources),
    // In this order, in this folder: the deploy comes last, and fails until the secrets are set.
    ...nextSteps
  };
};
