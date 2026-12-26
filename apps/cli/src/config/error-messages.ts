import { stacktapeConsoleUrl } from 'src/config/params';
import type { GlobalStateConnectedAwsAccount } from '@application-services/global-state-manager/types';
import { CliError, type ErrorCategory } from '@utils/errors';
import type { StpCfInfrastructureModuleType } from '@domain-services/cloudformation-registry-manager/types';
import type { ArgType, Subtype } from '@utils/type-helpers';
import type { StacktapeCommand } from 'src/config/cli/types';
import type {
  StpDomainAttachableResourceType,
  StpResourceType
} from '@domain-services/config-manager/resolved-types/resources';
import type { AlarmDefinition } from '@stacktape/config/alarms';
import type { CanDeployResponse } from '@stacktape/console-api/api-key';
import {
  bold,
  colorize,
  namedLink,
  plainFallbackLink,
  prettyCommand,
  prettyConfigProperty,
  prettyFilePath,
  prettyOption,
  prettyResourceName,
  prettyResourceType,
  prettyStackName
} from '@application-services/tui-manager/format/text';
import type { StackStatus } from '@aws-sdk/client-cloudformation';
import {
  STACK_IS_READY_FOR_MODIFYING_OPERATION_STATUS,
  STACK_IS_READY_FOR_ROLLBACK_OPERATION_STATUS
} from 'src/aws/cloudformation';
import type { ValidatedAwsCredentials } from 'src/aws/credentials';
import { consoleLinks } from '@stacktape/naming/console-links';
import { getApexDomain } from '@utils/domains';

const DOMAINS_DOCS_URL = 'https://docs.stacktape.com/resources/networking/custom-domains/';

const wrap = (
  errorsObj: typeof errors
): {
  [errorCode in ErrorCode]: (arg: ArgType<(typeof errors)[errorCode]>) => CliError;
} => {
  const res = {};
  for (const errCode in errorsObj) {
    res[errCode] = (props) => {
      const definition: ReturnedError = errorsObj[errCode](props);
      const error = new CliError({
        category: definition.type,
        code: `${definition.type}_${errCode.toUpperCase()}`,
        message: definition.message,
        hints: definition.hint,
        userStackTrace: definition.userStackTrace,
        detail: definition.errorDetails
      });
      if (definition.stack) error.stack = definition.stack;
      return error;
    };
  }
  return res as any;
};

const errors = {
  e2({ container, resourceName }: { container: string; resourceName: string }): ReturnedError {
    return {
      type: 'CONFIG',
      message: `Container with name ${colorize(
        'cyan',
        container
      )} is not defined in the container compute resource ${prettyResourceName(resourceName)}.`
    };
  },
  e3({ region, stage }): ReturnedError {
    return {
      type: 'STACK',
      message: `Stack with stage ${colorize('cyan', stage)} is not deployed in region ${colorize('cyan', region)}.`,
      hint: `To use local emulation (inject parameters, reuse IAM permissions), deploy your stack first.
If you want to disable local emulation, use the ${prettyOption('disableEmulation')} flag.`
    };
  },
  e5({ resourceName, resourceType }: { resourceName: string; resourceType: StpResourceType }): ReturnedError {
    return {
      type: 'NON_EXISTING_RESOURCE',
      message: `Resource ${prettyResourceName(resourceName)} is not defined in the configuration.`,
      hint: hintMessages.mustFullDeployResourceBeforeCommand({ resourceType })
    };
  },
  e6({
    resourceName,
    stackName,
    resourceType
  }: {
    resourceName: string;
    stackName: string;
    resourceType: StpResourceType;
  }): ReturnedError {
    return {
      type: 'NON_EXISTING_RESOURCE',
      message: sharedErrorMessages.resourceNotDeployed({ resourceName, stackName, resourceType }),
      hint: hintMessages.mustFullDeployResourceBeforeCommand({ resourceType })
    };
  },
  e14({ configPath }): ReturnedError {
    return {
      type: 'CONFIG_VALIDATION',
      message: `File ${prettyFilePath(configPath)} doesn't exist or is not accessible.`
    };
  },
  e17({ scriptName }): ReturnedError {
    return {
      type: 'CONFIG_VALIDATION',
      message: `Script ${bold(scriptName)} is not defined in the 'scripts' section of the configuration.`
    };
  },
  e18({ absoluteScriptPath }): ReturnedError {
    return {
      type: 'CONFIG_VALIDATION',
      message: `Script ${prettyFilePath(absoluteScriptPath)} doesn't exist or is not accessible.`
    };
  },
  e20({ scriptName }): ReturnedError {
    return {
      type: 'CONFIG_VALIDATION',
      message: `Script ${bold(scriptName)} is not defined in the 'scripts' section of the configuration.`
    };
  },
  e22({
    stackName,
    region,
    moduleType,
    moduleMajorVersionDeployed,
    moduleMajorVersionUsedByStacktape
  }: {
    stackName: string;
    region: string;
    moduleType: StpCfInfrastructureModuleType;
    moduleMajorVersionDeployed: string;
    moduleMajorVersionUsedByStacktape: string;
  }): ReturnedError {
    return {
      type: 'EXISTING_STACK',
      message:
        `A stack named ${prettyStackName(stackName)} is already deployed in ${bold(
          region
        )} which uses ${moduleType} resources in major version "${colorize('yellow', moduleMajorVersionDeployed)}".\n` +
        `This version of Stacktape uses major version "${colorize(
          'yellow',
          moduleMajorVersionUsedByStacktape
        )}". Updating stack might result in replacement of resources and data-loss.`
    };
  },
  // e29({ stpResourceName, referencedFrom, referencedFromType }): ReturnedError {
  //   return {
  //     type: 'CONFIG_VALIDATION',
  //     message: `Upstash kafka topic ${bold(stpResourceName)} referenced by ${
  //       referencedFromType || ''
  //     } ${bold(referencedFrom)} is not defined in this config.`
  //   };
  // },
  e30({
    stackName,
    organizationName,
    awsAccountName,
    command: _command
  }: {
    stackName: string;
    organizationName?: string;
    awsAccountName?: string;
    command: StacktapeCommand;
  }): ReturnedError {
    return {
      type: 'NON_EXISTING_STACK',
      message: `Cannot retrieve stack details for ${prettyStackName(stackName)}. Stack not found.`,
      hint: hintMessages.incorrectAwsAccount({ organizationName, awsAccountName })
    };
  },
  e31({ stackName }): ReturnedError {
    return {
      type: 'MISSING_OUTPUT',
      message: `Cannot retrieve stack overview for ${prettyStackName(
        stackName
      )}. Stack doesn't appear to be deployed with Stacktape.`,
      hint: ['If the stack was deployed using Stacktape, try re-deploying the stack.']
    };
  },
  e32({
    stackName,
    stage,
    organizationName,
    awsAccountName,
    left
  }: {
    stackName: string;
    stage?: string;
    organizationName?: string;
    awsAccountName?: string;
    /** What still exists of the stage without its stack, and what to do about it. */
    left?: string[];
  }): ReturnedError {
    return {
      type: 'NON_EXISTING_STACK',
      message: `Stack ${prettyStackName(stackName)}${
        stage ? ` (stage ${colorize('cyan', stage)})` : ''
      } is not deployed.`,
      hint: [...(left ?? []), ...hintMessages.incorrectAwsAccount({ organizationName, awsAccountName })]
    };
  },
  e37({
    stpResourceName,
    referencedResourceType,
    referencedResourceStpName
  }: {
    stpResourceName: string;
    referencedResourceType: StpResourceType;
    referencedResourceStpName: string;
  }): ReturnedError {
    return {
      type: 'CONFIG_VALIDATION',
      message: `Resource ${prettyResourceName(
        stpResourceName
      )} of type edge-lambda-function cannot use ${prettyConfigProperty(
        'connectTo'
      )} with resource ${prettyResourceName(
        referencedResourceStpName
      )} of type ${prettyResourceType(referencedResourceType)}.`
    };
  },
  e38({ domainName }: { domainName: string }): ReturnedError {
    return {
      type: 'DOMAIN_MANAGEMENT',
      message: `Domain ${bold(domainName)} is not a valid domain name.`,
      hint: [
        `Enter a bare domain without a protocol, for example ${colorize(
          'blue',
          'example.com'
        )} or ${colorize('blue', 'api.internal.example.com')}.`,
        `Manage and verify your domains in Stacktape Console: ${stacktapeConsoleUrl('/domains')}`
      ]
    };
  },
  e39({
    fullDomainName,
    // attachingTo,
    region
  }: {
    fullDomainName: string;
    attachingTo: StpDomainAttachableResourceType;
    region: string;
  }): ReturnedError {
    return {
      type: 'DOMAIN_MANAGEMENT',
      message: `No suitable TLS certificate found for domain ${bold(fullDomainName)} in region ${region}.`,
      hint: [
        `If you want Stacktape to manage DNS and certificates, configure and verify the domain in Stacktape Console: ${stacktapeConsoleUrl('/domains')}`,
        `If you manage certificates yourself, use ${prettyConfigProperty(
          'customCertificateArn'
        )} (or ${prettyConfigProperty('customCertificateArns')} on load balancer listeners).`,
        `Docs: ${DOMAINS_DOCS_URL}`
      ].join('\n')
    };
  },
  e40({ fullDomainName, certificateStatus }: { fullDomainName: string; certificateStatus: string }): ReturnedError {
    return {
      type: 'DOMAIN_MANAGEMENT',
      message: `Certificate for domain ${bold(
        fullDomainName
      )} is not validated yet. Current status: ${certificateStatus}.`,
      hint: [
        `Open Stacktape Console to check domain and certificate validation status: ${stacktapeConsoleUrl('/domains')}`,
        'If you added the domain recently, validation can take a few minutes.'
      ]
    };
  },
  e48({ domainName }: { domainName: string }): ReturnedError {
    return {
      type: 'DOMAIN_MANAGEMENT',
      message: `Cannot use domain ${bold(domainName)}. The domain ${bold(
        // Null only for a name without a registrable domain, which these errors are never about.
        String(getApexDomain(domainName))
      )} is not registered.`,
      hint: hintMessages.buyDomainHint()
    };
  },
  e49({ domainName, desiredNameServers }: { domainName: string; desiredNameServers?: string[] }): ReturnedError {
    return {
      type: 'DOMAIN_MANAGEMENT',
      message: `Cannot use domain ${bold(domainName)}. DNS records of the domain ${bold(
        // Null only for a name without a registrable domain, which these errors are never about.
        String(getApexDomain(domainName))
      )} are not delegated to the hosted zone in your AWS account.`,
      hint: [
        `Manage domain setup in Stacktape Console: ${stacktapeConsoleUrl('/domains')}`,
        desiredNameServers
          ? `At your registrar, update name servers to:\n${colorize(
              'cyan',
              desiredNameServers.map((ns) => `- ${ns}`).join('\n')
            )}`
          : 'At your registrar, update name servers to the values shown in the Stacktape Console.',
        `Docs: ${DOMAINS_DOCS_URL}`
      ]
    };
  },
  e53({ availableContainers }: { availableContainers: string[] }): ReturnedError {
    return {
      type: 'CLI',
      message: `You must specify a container to run using the ${prettyOption(
        'container'
      )} option.\nAvailable containers: ${availableContainers.map(bold).join(', ')}`
    };
  },
  e55({ invalidEmail }: { invalidEmail: string }): ReturnedError {
    return {
      type: 'CONFIG_VALIDATION',
      message: `Error: Invalid email address ${bold(invalidEmail)}.`
    };
  },
  e56({ email, region }: { email: string; region: string }): ReturnedError {
    return {
      type: 'CONFIG_VALIDATION',
      message: `Error: Cannot use email address ${bold(
        email
      )} for sending notification. The email is not verified for using within your AWS account.`,
      hint: hintMessages.awsSesEmailVerification({ region })
    };
  },
  e57({ email, region }: { email: string; region: string }): ReturnedError {
    return {
      type: 'CONFIG_VALIDATION',
      message: `Error: This account's email service (AWS SES) is in the sandbox which means emails(notifications) can only be send to verified emails. Email ${bold(
        email
      )} is not verified for using within your AWS account.`,
      hint: hintMessages
        .awsSesEmailVerification({ region })
        .concat([
          'To learn more about "sandbox" limitations and moving out of it, refer to AWS docs: https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html'
        ])
    };
  },
  e58({ alarmName, stpResourceName }: { alarmName: string; stpResourceName: string }): ReturnedError {
    const alarmType: AlarmDefinition['trigger']['type'] = 'database-free-storage';
    return {
      type: 'CONFIG_VALIDATION',
      message: `Error: Alarm ${bold(alarmName)} with trigger of type ${alarmType} cannot be used with ${bold(
        stpResourceName
      )}, which uses aurora engine. Storage size for aurora databases is automatically scaled based on the demand.`
    };
  },
  e59({ alarmName, stpResourceName }: { alarmName: string; stpResourceName: string }): ReturnedError {
    const alarmType: AlarmDefinition['trigger']['type'] = 'database-free-memory';
    return {
      type: 'CONFIG_VALIDATION',
      message: `Error: Alarm ${bold(alarmName)} with trigger of type ${alarmType} cannot be used with ${bold(
        stpResourceName
      )}, which uses aurora serverless engine. Memory for aurora serverless databases is automatically scaled based on the demand.`
    };
  },
  e62({ stpContainerWorkloadName }: { stpContainerWorkloadName: string }): ReturnedError {
    return {
      type: 'CONFIG_VALIDATION',
      message: `Error in multi-container-workload ${bold(
        stpContainerWorkloadName
      )}: You need to specify ${bold('testListenerPort')} when using ${bold(
        'beforeAllowTrafficFunction'
      )} and load balancer with custom listeners`
    };
  },
  e65({
    accountName,
    organizationName,
    connectedAwsAccounts,
    isAwsAccountScoped
  }: {
    accountName: string;
    organizationName: string;
    connectedAwsAccounts: GlobalStateConnectedAwsAccount[];
    isAwsAccountScoped?: boolean;
  }): ReturnedError {
    return {
      type: 'AWS_ACCOUNT',
      message: isAwsAccountScoped
        ? `You don't have access to an AWS account named ${bold(accountName)} in your organization ${bold(organizationName)}.`
        : `There is no AWS account named ${bold(accountName)} connected to your organization ${bold(organizationName)}.`,
      hint: [
        `Available AWS accounts: ${connectedAwsAccounts?.map(({ name }) => bold(name)).join(', ') || 'none'}`,
        ...(isAwsAccountScoped
          ? [
              'Your role reaches only the AWS accounts assigned to you. An Owner or Admin can add one on the Members page.'
            ]
          : [])
      ]
    };
  },
  e66({
    organizationName,
    isAwsAccountScoped
  }: {
    organizationName: string;
    isAwsAccountScoped?: boolean;
  }): ReturnedError {
    if (isAwsAccountScoped) {
      return {
        type: 'AWS_ACCOUNT',
        message: `You don't have access to any AWS account in your organization ${bold(organizationName)}.`,
        hint: [
          'Your role reaches only the AWS accounts assigned to you. An Owner or Admin can add one on the Members page.'
        ]
      };
    }
    return {
      type: 'AWS_ACCOUNT',
      message: `There is no AWS account connected to your organization ${bold(organizationName)}.`,
      hint: [
        `You can connect AWS account to your Stacktape organization in ${namedLink(stacktapeConsoleUrl('/aws-accounts'), 'console')}`
      ]
    };
  },
  e67({
    organizationName,
    connectedAwsAccounts
  }: {
    organizationName: string;
    connectedAwsAccounts: GlobalStateConnectedAwsAccount[];
  }): ReturnedError {
    return {
      type: 'AWS_ACCOUNT',
      message: `There is more than one AWS account connected to your organization ${bold(
        organizationName
      )}. Please specify which account you wish to use by using option ${prettyOption('awsAccount')}`,
      hint: [`Available AWS accounts: ${connectedAwsAccounts.map(({ name }) => bold(name)).join(', ')}`]
    };
  },
  e88({ domainName }: { domainName: string }): ReturnedError {
    return {
      type: 'DOMAIN_MANAGEMENT',
      message: `Cannot use domain name ${bold(domainName)}. DNS records for ${bold(
        // Null only for a name without a registrable domain, which these errors are never about.
        String(getApexDomain(domainName))
      )} are not delegated to your AWS account, or the domain is not configured in Stacktape yet.`,
      hint: [
        `If you want Stacktape to manage DNS and certificates, configure and verify the domain in Stacktape Console: ${stacktapeConsoleUrl('/domains')}`,
        `If you manage DNS yourself, set ${prettyConfigProperty(
          'disableDnsRecordCreation'
        )} to ${bold('true')} and specify ${prettyConfigProperty('customCertificateArn')}.`,
        `Docs: ${DOMAINS_DOCS_URL}`
      ].join('\n')
    };
  },
  e96({ err }: { err: Error }): ReturnedError {
    return {
      type: 'SCRIPT',
      message: `Error when starting bastion tunnel session.\n${err}`
    };
  },
  e97(_arg: null): ReturnedError {
    return {
      type: 'NON_EXISTING_RESOURCE',
      message: `Cannot perform operation, because no resource of type ${prettyResourceType(
        'bastion'
      )} was found in your stack.`,
      hint: [
        'See Stacktape docs on how to add and use bastion: https://docs.stacktape.com/resources/security/bastion-host/'
      ]
    };
  },
  e98({ stpResourceName }: { stpResourceName: string }): ReturnedError {
    return {
      type: 'NON_EXISTING_RESOURCE',
      message: `No resource with name ${prettyResourceName(stpResourceName)} was found in your stack.`,
      hint: [
        'See Stacktape docs on how to add and use bastion: https://docs.stacktape.com/resources/security/bastion-host/'
      ]
    };
  },
  e99({
    stpResourceName,
    stpResourceType
  }: {
    stpResourceName: string;
    stpResourceType: StpResourceType;
  }): ReturnedError {
    return {
      type: 'UNSUPPORTED_RESOURCE',
      message: `Resource with name ${prettyResourceName(stpResourceName)} if of type ${prettyResourceType(
        stpResourceType
      )}. This resource type is not supported for bastion tunneling.`,
      hint: [
        `Supported resource types are: ${(
          [
            'relational-database',
            'redis',
            'application-load-balancer',
            'private-service (with loadBalancing type application-load-balancer)'
          ] as StpResourceType[]
        )
          .map(prettyResourceType)
          .join(', ')} `
      ]
    };
  },
  e100({
    command,
    stackName,
    stackStatus,
    stackStatusReason
  }: {
    command: Subtype<
      StacktapeCommand,
      'deploy' | 'delete' | 'dev' | 'rollback' | 'cf:rollback' | 'deployment-script:run'
    >;
    stackName: string;
    stackStatus: StackStatus;
    stackStatusReason?: string;
  }): ReturnedError {
    return {
      type: 'EXISTING_STACK',
      message:
        stackStatus === 'DELETE_FAILED'
          ? // `delete` can return while AWS still removes resources that cost nothing, so this may be the first report.
            `Cannot perform operation ${prettyCommand(command)} on stack ${prettyStackName(
              stackName
            )}: an earlier delete of this stack failed (${colorize('red', stackStatus)})${
              stackStatusReason ? `: ${stackStatusReason}` : '.'
            }`
          : `Cannot perform operation ${prettyCommand(command)} on stack ${prettyStackName(
              stackName
            )} because it is currently in state ${colorize('red', stackStatus)}`,
      hint: [
        `To perform ${prettyCommand(command)} operation, stack must be in one of the following states: ${(command ===
        'cf:rollback'
          ? STACK_IS_READY_FOR_ROLLBACK_OPERATION_STATUS
          : STACK_IS_READY_FOR_MODIFYING_OPERATION_STATUS
        )
          .map((status) => `${colorize('blue', status)}`)
          .join(', ')}`
      ]
        .concat(
          stackStatus === 'DELETE_FAILED'
            ? [`Delete the stack fully using ${prettyCommand('delete')} command, then recreate it.`]
            : []
        )
        .concat(
          STACK_IS_READY_FOR_ROLLBACK_OPERATION_STATUS.some((status) => status === stackStatus)
            ? [`To rollback your stack to previously working state, try using ${prettyCommand('cf:rollback')} command.`]
            : []
        )
    };
  },
  e103(_arg: null): ReturnedError {
    return {
      type: 'INPUT',
      message: `Invalid arguments. Please specify ${prettyOption('projectName')} option.`
    };
  },
  e110({
    databaseStpResourceName,
    currentDatabaseVersion,
    availableVersions
  }: {
    databaseStpResourceName: string;
    currentDatabaseVersion?: string;
    availableVersions: string[];
  }): ReturnedError {
    return {
      type: 'CONFIG_VALIDATION',
      message: `Error in ${prettyResourceType('relational-database')} ${prettyResourceName(
        databaseStpResourceName
      )}. You must specify engine ${prettyConfigProperty('version')} in engine properties.${currentDatabaseVersion ? `Currently, your database uses version ${colorize('gray', currentDatabaseVersion)}.\nOther available versions are:` : '\nAvailable versions are:'} ${availableVersions
        .sort((v1, v2) => v2.localeCompare(v1))
        .map((version) => colorize('gray', version))
        .join(', ')}`
    };
  },
  e111({
    databaseStpResourceName,
    chosenDatabaseVersion,
    availableVersions
  }: {
    databaseStpResourceName: string;
    chosenDatabaseVersion: string;
    availableVersions: string[];
  }): ReturnedError {
    return {
      type: 'CONFIG_VALIDATION',
      message: `Error in ${prettyResourceType('relational-database')} ${prettyResourceName(
        databaseStpResourceName
      )}. Specified engine ${prettyConfigProperty('version')} ${bold(chosenDatabaseVersion)} is not a valid available version for this engine.\n Available versions are: ${availableVersions
        .sort((v1, v2) => v2.localeCompare(v1))
        .map((version) => colorize('gray', version))
        .join(', ')}`,
      hint: 'For PostgreSQL, MySQL, MariaDB and Aurora you can name a release line instead, such as 17 or 8.4. AWS then runs a current minor version of it, and your config never names a version that AWS retired.'
    };
  },
  e113({ providerType }: { providerType: 'Upstash' | 'Atlas Mongo' }): ReturnedError {
    return {
      type: 'CONFIG_VALIDATION',
      message: [
        `Error in the config. When using third-party resources from ${bold(providerType)} you must provide credentials for the ${bold(providerType)} provider in one of these ways:`,
        `  1. Add the provider's credentials on the Third-party providers page of the Stacktape Console ${namedLink(stacktapeConsoleUrl('/'), 'here')}`,
        `  2. Specify credentials in the ${prettyConfigProperty('providerConfig')} section in your stacktape config file.`
      ].join('\n')
    };
  },
  e114({
    instanceType,
    originalResourceType,
    stpResourceName,
    requestedMemory,
    availableMemory
  }: {
    instanceType: string;
    originalResourceType: StpResourceType;
    stpResourceName: string;
    requestedMemory: number;
    availableMemory: number;
  }): ReturnedError {
    return {
      type: 'CONFIG_VALIDATION',
      message: [
        `Error in the ${prettyResourceType(originalResourceType)} resource ${prettyResourceName(stpResourceName)}:`,
        `Chosen instance ${bold(instanceType)} does not have enough memory to run workload with ${bold(requestedMemory)} MB of memory. Available memory for this instance is ${bold(availableMemory)} (accounting for OS and background processes).`
      ].join('\n')
    };
  },
  e122({
    stpResourceName,
    stpResourceType
  }: {
    stpResourceName: string;
    stpResourceType: StpResourceType;
  }): ReturnedError {
    const supportedResourceTypes: StpResourceType[] = [
      'function',
      'batch-job',
      'worker-service',
      'web-service',
      'private-service',
      'multi-container-workload',
      'nextjs-web'
    ];
    return {
      type: 'UNSUPPORTED_RESOURCE',
      message: `Cannot retrieve execution role for resource ${prettyResourceName(stpResourceName)} of type ${prettyResourceType(stpResourceType)}.`,
      hint: `Supported resource types are: ${supportedResourceTypes.map((type) => prettyResourceType(type)).join(', ')}.`
    };
  },
  e127({ stpLoadBalancerName }: { stpLoadBalancerName: string }): ReturnedError {
    return {
      type: 'CONFIG_VALIDATION',
      message: `No valid target container services found for load balancer ${prettyResourceName(stpLoadBalancerName)}. Cannot create unhealthy targets alarm.`
    };
  },
  e130({ port }: { port: string | number }): ReturnedError {
    return {
      type: 'INPUT',
      message: `Unable to use local port ${bold(String(port))} for tunneling because it is already in use.`,
      hint: `If you do not specify ${prettyOption('localTunnelingPort')} option, Stacktape will automatically find a free port.`
    };
  },
  e501({ operation }: { operation: string }): ReturnedError {
    return {
      type: 'API_KEY',
      message: `Operation "${operation}" requires a Stacktape API key configured on your system.`,
      hint: `You can get your API key in the ${namedLink(stacktapeConsoleUrl('/api-keys'), 'console')}.`
    };
  },
  e502({ message, freePlanLimit }: CanDeployResponse): ReturnedError {
    if (!freePlanLimit) {
      return {
        type: 'SUBSCRIPTION_REQUIRED',
        message: message || 'Your organization cannot deploy on its current plan.',
        hint: `You can upgrade your subscription plan in the ${namedLink(stacktapeConsoleUrl('/subscription-plans'), 'console')}.`
      };
    }
    const usd = (amount: number) =>
      `$${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const [year, month] = freePlanLimit.month.split('-').map(Number);
    const monthName = (monthIndex: number) =>
      new Date(Date.UTC(year, monthIndex, 1)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
    return {
      type: 'FREE_PLAN_LIMIT',
      message: `Deploys are paused. This organization is on the Free plan, and its managed AWS spend is ${bold(usd(freePlanLimit.monthToDateCostsUsd))} in ${monthName(month - 1)} ${year} (UTC), above the plan's limit of $${freePlanLimit.limitUsd} a month.`,
      hint: [
        `To deploy again right away, an Owner or Admin of the organization can upgrade to the Flexible plan: ${colorize('cyan', plainFallbackLink(freePlanLimit.upgradeUrl))}`,
        'Your running infrastructure is not affected. Deleting and rolling back stages still work.',
        `Without an upgrade, deploys resume on 1 ${monthName(month)}, when the monthly costs start again.`
      ]
    };
  },
  e506({ projectId }: { projectId: string }): ReturnedError {
    return {
      type: 'CLI',
      message: `Couldn't find starter ${projectId}. Run stacktape init --starter-project for a list.`
    };
  },
  e1005({ firewallName }: { firewallName: string }): ReturnedError {
    return {
      type: 'CONFIG_VALIDATION',
      message: `Error in ${prettyResourceType('web-app-firewall')} ${prettyResourceName(
        firewallName
      )}: Firewall ${prettyConfigProperty(
        'scope'
      )} can't be changed after the firewall is created. Delete the existing firewall and create a new one with ${prettyConfigProperty(
        'scope'
      )}.`
    };
  },
  e1006({ domainName }: { domainName: string }): ReturnedError {
    return {
      type: 'CONFIG_VALIDATION',
      message: `Error in ${prettyResourceType('open-search-domain')} ${prettyResourceName(
        domainName
      )}: Properties ${prettyConfigProperty('storage.iops')} and ${prettyConfigProperty(
        'storage.throughput'
      )} can be used only with instances supporting EBS gp3 storage.`
    };
  },
  e1007({ domainName }: { domainName: string }): ReturnedError {
    return {
      type: 'CONFIG_VALIDATION',
      message: `Error in ${prettyResourceType('open-search-domain')} ${prettyResourceName(
        domainName
      )}: Property ${prettyConfigProperty(
        'storage'
      )} can be used only with instances that support EBS (not with the instances that have dedicated storage space).`
    };
  },
  e141({ stackName, stage }: { stackName: string; stage: string }): ReturnedError {
    return {
      type: 'CLI',
      message: `Stack ${colorize('cyan', stackName)} is a dev stack and cannot be deployed using ${prettyCommand('deploy')}.`,
      hint: `Dev stacks are created and managed by ${prettyCommand('dev')}. To deploy a production stack, use a different stage name (e.g., --stage production).
If you want to delete the dev stack, run: ${prettyCommand(`delete --stage ${stage}`)}`
    };
  },
  e999({ message, hint }: { message: string; hint: string }): ReturnedError {
    return {
      type: 'STACK',
      message,
      hint
    };
  }
} as const;

export const stpErrors = wrap(errors);

const sharedErrorMessages = {
  resourceNotDeployed({
    resourceName,
    stackName,
    resourceType
  }: {
    resourceName: string;
    stackName: string;
    resourceType?: StpResourceType;
  }) {
    return `Resource ${prettyResourceName(resourceName)}${
      resourceType ? ` of type ${prettyResourceType(resourceType)} ` : ' '
    }is not deployed as part of stack ${prettyStackName(stackName)}.`;
  }
};

export const hintMessages = {
  awsSesEmailVerification({ region }: { region: string }): string[] {
    return [
      `You can verify your email (or entire domain) using the AWS console: ${consoleLinks.createSesIdentity(region)}`
    ];
  },
  mustFullDeployResourceBeforeCommand({ resourceType }: { resourceType: StpResourceType }): string[] {
    return [
      `If you are creating a new ${prettyResourceType(
        resourceType
      )}, deploy it with the full stack using ${prettyCommand('deploy')}.`
    ];
  },
  configPathHint(): string[] {
    return [`You can specify the config file with ${prettyOption('configPath')}.`];
  },
  incorrectAwsAccount({
    organizationName,
    awsAccountName
  }: {
    organizationName?: string;
    awsAccountName?: string;
  }): string[] {
    // Without a Stacktape account, the stack is looked up with the local AWS credentials only.
    if (!organizationName || !awsAccountName) {
      return [
        'Check that your AWS credentials belong to the AWS account the stack is in, and that the region and stage are right.'
      ];
    }
    return [
      `Are you sure you are using correct Stacktape organization and AWS account? Current organization: ${bold(
        organizationName
      )} and AWS account ${bold(awsAccountName)}.`,
      `You can check which AWS accounts are connected to your organization in ${namedLink(stacktapeConsoleUrl('/aws-accounts'), 'console')}`
    ];
  },
  weakCredentials({ credentials, profile }: { credentials: ValidatedAwsCredentials; profile: string }): string[] {
    return [
      `Credentials might not have enough permissions to perform operation. Credentials were retrieved via ${bold(
        credentials.source
      )}${
        credentials.source === 'credentialsFile' ? ` - profile "${profile}"` : ''
      } and belong to entity ${bold(credentials.identity.arn)}`
    ];
  },
  buyDomainHint(): string[] {
    return [
      `If you do not own a domain, you can register/buy a domain in the AWS console: https://us-east-1.console.aws.amazon.com/route53/home#DomainRegistration:
Prices of domains start at $3/year for ${colorize('gray', '.click')} domains.
After purchase, configure and verify the domain in Stacktape Console: ${stacktapeConsoleUrl('/domains')}`
    ];
  }
};

type ReturnedError = {
  type: ErrorCategory;
  message: string;
  hint?: string | string[];
  stack?: string;
  userStackTrace?: string;
  errorDetails?: { title: string; codeFrame?: string };
};

export type ErrorCode = keyof typeof errors;
