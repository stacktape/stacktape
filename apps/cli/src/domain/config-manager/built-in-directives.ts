import { stacktapeConsoleUrl } from 'src/config/params';
import type { Intrinsic } from '@stacktape/cloudformation/intrinsics';
import { getAtt, importValue, ref, sub } from '@stacktape/cloudformation/intrinsics';
import type { Directive } from '@domain-services/config-manager/directive-types';
import { IDENTIFIER_FOR_MISSING_OUTPUT } from '@config';
import type { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import type { stackManager } from '@domain-services/cloudformation-stack-manager';
import type { configManager } from '@domain-services/config-manager';
import type { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import type { templateManager } from '@domain-services/template-manager';
import { getReferenceableParamNames, isReferenceableParam } from '@stacktape/config-authoring/resource-metadata';
import { getStackOutputName } from '@stacktape/naming/stack-output-names';
import type { SupportedAWSRegion as AWSRegion } from '@stacktape/config/aws-regions';
import { serialize } from '@utils/misc';
import { awsSdkManager } from '@utils/aws-sdk-manager';

import { CliError } from '@utils/errors';
import { loadFromAnySupportedFile, loadRawFileContent } from '@utils/file-loaders';
import { gitInfoManager } from '@utils/git-info-manager';
import { getAllReferencableParams, isSecretCfAttribute, referenceableTypes } from '@utils/referenceable-types';
import { validateFormatDirectiveParams, validateStackOutputName } from '@utils/validator';
import type { StacktapeArgs, StacktapeCommand } from 'src/config/cli/types';
import { getDevPublicEndpointParamIntrinsic } from '@domain-services/tunnel/dev-endpoints';
import { configErrors } from './errors';
import { describeSecretDirective, parseSecretReference } from './secret-references';

/**
 * The intrinsic `$CfResourceParam(resourceName, property)` stands for: `Fn::GetAtt` of an attribute, or `Ref` when
 * `property` names the value `Ref` returns for the type (`FunctionName` of a Lambda function). Custom resources accept
 * any attribute; other names fail with the accepted ones.
 */
export const getCfResourceParamIntrinsic = ({
  resources,
  resourceName,
  property
}: {
  resources: Record<string, { Type: string }>;
  resourceName: string;
  property: string;
}): Intrinsic => {
  const cfResource = resources[resourceName];
  if (!cfResource) {
    throw configErrors.directiveResourceNotFound({ resourceName, directiveType: '$CfResourceParam' });
  }
  const { Ref: RefAttributes, GetAtt: GetAttAttributes } = referenceableTypes[cfResource.Type] || {
    GetAtt: [],
    Ref: []
  };
  if (GetAttAttributes.includes(property)) return getAtt(resourceName, property);
  if (RefAttributes.includes(property)) return ref(resourceName);
  // The attributes of a custom resource are whatever it returns.
  if (cfResource.Type === 'AWS::CloudFormation::CustomResource') return getAtt(resourceName, property);
  throw configErrors.directiveResourceParameterInvalid({
    resourceName,
    referencedParam: property,
    referencableParams: getAllReferencableParams(cfResource.Type),
    directiveType: '$CfResourceParam'
  });
};

/** The stack output a `$CfResourceParam` adds, which local resolution (`stacktape dev`, scripts) reads. */
export const getCfResourceParamOutput = ({
  resourceName,
  property,
  value
}: {
  resourceName: string;
  property: string;
  value: Intrinsic;
}) => ({
  cfOutputName: getStackOutputName(resourceName, property),
  value,
  description: `Added by $CfResourceParam('${resourceName}', '${property}') directive`
});

// @note !!! BE CAREFUL !!! with using services in directives... some of them might not be initialized yet

export type BuiltInDirectiveContext = Readonly<{
  runtime: Readonly<{
    calculatedStackOverviewManager: Pick<typeof calculatedStackOverviewManager, 'getStpResource'>;
    configManager: Pick<
      typeof configManager,
      | 'findResourceInConfig'
      | 'deploymentContext'
      | 'isDevPublicEndpoint'
      | 'getDevPublicEndpointTransport'
      | 'isSecretReportedMissing'
      | 'isSsmParamReportedMissing'
    >;
    deployedStackOverviewManager: Pick<typeof deployedStackOverviewManager, 'getStpResource'>;
    stackManager: Pick<typeof stackManager, 'getExistingResourceDetails' | 'existingStackDetails'>;
    templateManager: Pick<typeof templateManager, 'template' | 'addFinalTemplateOverrideFn' | 'addStackOutput'>;
  }>;
  accountId: string;
  /**
   * Looks up the AWS account where a command does that only when something needs it (`package`). Directives that may
   * read AWS or the account wait for it.
   */
  ensureAwsAccount?: () => Promise<void>;
  additionalArgs: Readonly<Record<string, string | boolean>>;
  awsProfile: string;
  cliArgs: Readonly<StacktapeArgs>;
  command: StacktapeCommand;
  disableEmulation: boolean;
  region: AWSRegion;
  /** Unset in the first read of the config, which runs before the stage is chosen. */
  stage: string | undefined;
  workingDir: string;
}>;

/** Directives that read only the configuration, local files and the invocation, never AWS or the AWS account. */
const LOCAL_DIRECTIVES = new Set([
  'File',
  'FileRaw',
  'CliArgs',
  'Stage',
  'IsProd',
  'IfProd',
  'Region',
  'Profile',
  'Format',
  'Var',
  'This',
  'GitInfo'
]);

/** Directives that never read a file of the project. One missing here counts as reading them. */
export const DIRECTIVES_WITHOUT_PROJECT_FILES: ReadonlySet<string> = new Set([
  ...[...LOCAL_DIRECTIVES].filter((name) => name !== 'File' && name !== 'FileRaw'),
  'AwsAccountId',
  'ResourceParam',
  'CfResourceParam',
  'Secret',
  'ContainerSecret',
  'ContainerSsmParameterVersion',
  'SsmParam',
  'CfFormat',
  'StackOutput',
  'CfStackOutput'
]);

/** Looks up the AWS account before the directive runs, for commands that look it up only when needed. */
const withAwsAccount = (directive: Directive, ensureAwsAccount: () => Promise<void>): Directive => {
  const { resolveFunction, localResolveFunction } = directive;
  return {
    ...directive,
    resolveFunction:
      (resolver) =>
      async (...args: unknown[]) => {
        await ensureAwsAccount();
        return resolveFunction(resolver)(...args);
      },
    ...(localResolveFunction && {
      localResolveFunction:
        (resolver) =>
        async (...args: unknown[]) => {
          await ensureAwsAccount();
          return localResolveFunction(resolver)(...args);
        }
    })
  };
};

export const createBuiltInDirectives = (context: BuiltInDirectiveContext): Directive[] => {
  const { calculatedStackOverviewManager, configManager, deployedStackOverviewManager, stackManager, templateManager } =
    context.runtime;
  /** The address of a local resource with a public endpoint in the dev stack (`stacktape dev --public`). */
  const getDevPublicAddressIntrinsic = (resourceReference: string, property: string) => {
    if (!configManager.isDevPublicEndpoint(resourceReference)) return undefined;
    const { resource } = configManager.findResourceInConfig({ nameChain: resourceReference });
    const resourceType = (resource as { type: string }).type;
    return getDevPublicEndpointParamIntrinsic({
      resourceName: resourceReference,
      resourceType,
      param: property,
      transport: configManager.getDevPublicEndpointTransport(resourceReference)
    });
  };
  const directives: Directive[] = [
    {
      name: 'File',
      isRuntime: false,
      requiredParams: { filePath: 'string' },
      resolveFunction: () => async (sourcePath: string) => {
        const res = await loadFromAnySupportedFile({
          sourcePath,
          codeType: '$File directive input',
          workingDir: context.workingDir
        });
        if (res === null) {
          throw new CliError({
            category: 'DIRECTIVE',
            code: 'DIRECTIVE_FILE_TYPE_UNSUPPORTED',
            message: `\`$File\` cannot load \`${sourcePath}\`. It supports .env, JSON, YAML and INI files, which it parses automatically. Parsed properties can be accessed as \`$File("myfile.json").myProperty\`.`,
            hints:
              'Use `$FileRaw` to load raw file content as a string. See https://docs.stacktape.com/configuration/directives/#file-raw.'
          });
        }
        if (res === undefined) {
          throw new CliError({
            category: 'DIRECTIVE',
            code: 'DIRECTIVE_FILE_VALUE_MISSING',
            message: `\`$File\` did not resolve a value from \`${sourcePath}\`.`
          });
        }
        return res;
      }
    },
    {
      name: 'FileRaw',
      isRuntime: false,
      requiredParams: { filePath: 'string' },
      resolveFunction: () => async (filePath: string) => {
        const res = await loadRawFileContent({
          filePath,
          workingDir: context.workingDir
        });
        return res;
      }
    },
    {
      name: 'CliArgs',
      isRuntime: false,
      requiredParams: { argName: 'string' },
      resolveFunction: () => (argName: string, defaultValue: unknown) => {
        return { ...context.cliArgs, ...context.additionalArgs }[argName] ?? defaultValue;
      }
    },
    {
      name: 'Stage',
      isRuntime: false,
      requiredParams: {},
      resolveFunction: () => () => context.stage
    },
    {
      name: 'IsProd',
      isRuntime: false,
      requiredParams: {},
      resolveFunction: (configResolver) => () => configResolver.isProduction
    },
    {
      // The resolver puts the chosen argument in place of `$IfProd` first, so only a malformed one gets here.
      name: 'IfProd',
      isRuntime: false,
      requiredParams: {},
      resolveFunction: () => () => {
        throw new CliError({
          category: 'PARAMETER',
          code: 'DIRECTIVE_IF_PROD_INVALID',
          message: 'Directive `$IfProd` needs two arguments: the value for production and the value for other stages.',
          hints:
            "For example `$IfProd('db.r6g.large', 'db.t4g.micro')`. A property path after it, such as `.memory`, works only when the arguments are directives."
        });
      }
    },
    {
      name: 'Region',
      isRuntime: false,
      requiredParams: {},
      resolveFunction: () => () => context.region
    },
    {
      name: 'Profile',
      isRuntime: false,
      requiredParams: {},
      resolveFunction: () => () => context.awsProfile
    },
    {
      name: 'AwsAccountId',
      isRuntime: false,
      requiredParams: {},
      resolveFunction: () => () => context.accountId
    },
    {
      name: 'Format',
      requiredParams: { interpolatedString: 'string' },
      isRuntime: false,
      resolveFunction:
        () =>
        (interpolatedString: string, ...values: any[]) => {
          validateFormatDirectiveParams(interpolatedString, 'Format', values);
          let finalString = interpolatedString;
          for (const value of values) {
            finalString = finalString.replace('{}', value);
          }
          return finalString;
        }
    },
    {
      name: 'Var',
      requiredParams: {},
      isRuntime: false,
      resolveFunction: (configResolver) => () => {
        if (!configResolver.rawConfig) throw new Error('The configuration has not been read yet.');
        return configResolver.rawConfig.variables;
      }
    },
    {
      name: 'This',
      requiredParams: {},
      isRuntime: false,
      resolveFunction: (configResolver) => () => configResolver.rawConfig
    },
    {
      name: 'ResourceParam',
      requiredParams: { resourceReference: 'string', property: 'string' },
      isRuntime: true,
      resolveFunction: () => (resourceReference: string, property: string) => {
        // A local web service or frontend of a dev session with a public endpoint in the dev stack: its address. The dev
        // stack may hold the resource's role, but never its own address.
        const publicAddress = getDevPublicAddressIntrinsic(resourceReference, property);
        if (publicAddress) return publicAddress;
        const resource = calculatedStackOverviewManager.getStpResource({ nameChain: resourceReference });
        // A local database of a dev session is not in the dev stack; deployed functions reach it through the dev box.
        const relayed = resource
          ? undefined
          : configManager.deploymentContext.devNetwork?.localResources[resourceReference];
        if (relayed && relayed.params[property] !== undefined) return relayed.params[property];
        if (!resource) {
          throw configErrors.directiveResourceNotFound({
            resourceName: resourceReference,
            directiveType: '$ResourceParam'
          });
        }
        if (resource.referencableParams?.[property] === undefined) {
          throw configErrors.directiveResourceParameterInvalid({
            resourceName: resourceReference,
            referencedParam: property,
            referencableParams: Object.keys(resource.referencableParams || {}),
            directiveType: '$ResourceParam'
          });
        }
        return resource.referencableParams[property].value;
      },
      // Reads the deployed stack. A parameter can be missing there because its resource is not deployed yet or because
      // this deployment adds it, such as `customDomainUrl` of an API that gets its first custom domain; a name the
      // resource type never exposes is a mistake in the configuration.
      localResolveFunction: () => (resourceReference: string, property: string) => {
        const deployedResource = deployedStackOverviewManager.getStpResource({ nameChain: resourceReference });
        const value = deployedResource?.referencableParams?.[property]?.value;
        if (value !== undefined && value !== null) {
          return value;
        }
        const configured = configManager.findResourceInConfig({ nameChain: resourceReference });
        const resourceType = (configured.fullyResolved && configured.resource?.type) || deployedResource?.resourceType;
        if (!resourceType) {
          throw configErrors.directiveResourceNotFound({
            resourceName: resourceReference,
            directiveType: '$ResourceParam'
          });
        }
        if (!isReferenceableParam(resourceType, property)) {
          throw configErrors.directiveResourceParameterInvalid({
            resourceName: resourceReference,
            referencedParam: property,
            referencableParams: getReferenceableParamNames(resourceType),
            directiveType: '$ResourceParam'
          });
        }
        if (!deployedResource) {
          throw configErrors.directiveResourceNotDeployed({
            resourceName: resourceReference,
            directiveType: '$ResourceParam'
          });
        }
        const isLocalInvoke = context.command === 'dev';
        if (isLocalInvoke && context.disableEmulation) {
          return IDENTIFIER_FOR_MISSING_OUTPUT;
        }
        throw new CliError({
          category: 'DIRECTIVE',
          code: 'DIRECTIVE_RESOURCE_PARAM_UNRESOLVED',
          message: `Resource \`${resourceReference}\` has no deployed value of \`${property}\` yet.`,
          hints: isLocalInvoke ? getDisableEmulationHint() : undefined
        });
      }
    },
    {
      name: 'CfResourceParam',
      requiredParams: { resourceName: 'string', property: 'string' },
      isRuntime: true,
      resolveFunction: () => (resourceName: string, property: string) => {
        const intrinsicFn = getCfResourceParamIntrinsic({
          resources: templateManager.template.Resources,
          resourceName,
          property
        });
        // A credential stays in the template, where only the resources that need it read it, never in an output.
        if (!isSecretCfAttribute(templateManager.template.Resources[resourceName].Type, property)) {
          templateManager.addFinalTemplateOverrideFn(async () => {
            templateManager.addStackOutput(getCfResourceParamOutput({ resourceName, property, value: intrinsicFn }));
          });
        }
        return intrinsicFn;
      },
      localResolveFunction: () => (resourceName: string, property: string) => {
        const deployedResource = stackManager.getExistingResourceDetails(resourceName);
        // The logical IDs of the resources Stacktape creates are known only once the template is built, so a name that
        // is not deployed may be one of them.
        if (!deployedResource) {
          throw configErrors.directiveResourceNotDeployed({ resourceName, directiveType: '$CfResourceParam' });
        }
        if (deployedResource.ResourceType && isSecretCfAttribute(deployedResource.ResourceType, property)) {
          throw configErrors.cfResourceParamSecret({
            resourceName,
            referencedParam: property,
            resourceType: deployedResource.ResourceType
          });
        }
        const outputName = getStackOutputName(resourceName, property);
        const output = stackManager.existingStackDetails?.stackOutput[outputName];
        return output || IDENTIFIER_FOR_MISSING_OUTPUT;
      }
    },
    {
      name: 'Secret',
      requiredParams: { resourceName: 'string' },
      isRuntime: true,
      resolveFunction:
        () =>
        async (...args: string[]) => {
          const { secretName, jsonKey } = parseSecretReference(args);
          const directive = describeSecretDirective(args);
          // `validate` reported this secret as missing, or `deploy` is building the template it asks for confirmation
          // with, before it creates or asks for the secret. A deployed template never holds this placeholder: deploy
          // resolves again once every missing secret exists, and fails when one cannot be created.
          if (configManager.isSecretReportedMissing(secretName)) {
            return `{{resolve:secretsmanager:${secretName}:SecretString:${jsonKey || ''}::}}`;
          }
          let secret;
          try {
            secret = await awsSdkManager.secrets.get({ secretId: secretName });
          } catch (error) {
            throw new CliError({
              category: 'DIRECTIVE',
              code: 'DIRECTIVE_SECRET_UNRESOLVED',
              message: `Cannot resolve \`$Secret('${secretName}')\`.\n${String(error)}`,
              hints: `If the secret does not exist yet, create it using \`stacktape secret set\`.`,
              cause: error
            });
          }
          if (jsonKey) {
            let parsedSecret: unknown;
            try {
              parsedSecret = JSON.parse(secret.SecretString);
            } catch (error) {
              throw new CliError({
                category: 'DIRECTIVE',
                code: 'DIRECTIVE_SECRET_JSON_INVALID',
                message: `Cannot resolve key \`${jsonKey}\` from \`$Secret('${secretName}')\` because the secret is not valid JSON.`,
                cause: error
              });
            }
            if (typeof parsedSecret !== 'object' || parsedSecret === null || Array.isArray(parsedSecret)) {
              throw new CliError({
                category: 'DIRECTIVE',
                code: 'DIRECTIVE_SECRET_JSON_INVALID',
                message: `Cannot resolve key \`${jsonKey}\` from \`$Secret('${secretName}')\` because the secret is not a JSON object.`
              });
            }
            if (!Object.hasOwn(parsedSecret, jsonKey)) {
              throw new CliError({
                category: 'DIRECTIVE',
                code: 'DIRECTIVE_SECRET_JSON_KEY_MISSING',
                message: `Secret \`${secretName}\` does not contain JSON key \`${jsonKey}\` required by \`${directive}\`.`
              });
            }
          }

          const outputName = getStackOutputName(secretName, 'CurrentSecretVersionId');
          templateManager.addFinalTemplateOverrideFn(async () => {
            templateManager.addStackOutput({
              cfOutputName: outputName,
              value: secret.VersionId,
              description: `Added by ${directive} directive`
            });
          });

          return `{{resolve:secretsmanager:${secretName}:SecretString:${jsonKey || ''}::${secret.VersionId}}}`;
        },
      localResolveFunction:
        () =>
        async (...args: string[]) => {
          const { secretName, jsonKey } = parseSecretReference(args);
          try {
            const { SecretString: secretValue } = await awsSdkManager.secrets.get({ secretId: secretName });
            if (!secretValue) {
              throw new Error(`Secret "${secretName}" is not valid string secret.`);
            }
            let finalValue = secretValue;
            if (jsonKey) {
              let parsedSecret: unknown;
              try {
                parsedSecret = JSON.parse(secretValue);
              } catch (error) {
                // The parser quotes the token it stopped at, which is part of the secret value; only the cause keeps it.
                throw new CliError({
                  category: 'DIRECTIVE',
                  code: 'DIRECTIVE_SECRET_JSON_INVALID',
                  message: `Cannot resolve key \`${jsonKey}\` from \`$Secret('${secretName}')\` because the secret is not valid JSON.`,
                  cause: error
                });
              }
              finalValue = (parsedSecret as Record<string, string>)?.[jsonKey];
              if (finalValue === undefined) {
                throw new CliError({
                  category: 'DIRECTIVE',
                  code: 'DIRECTIVE_SECRET_JSON_KEY_MISSING',
                  message: `Secret \`${secretName}\` does not contain JSON key \`${jsonKey}\` required by \`${describeSecretDirective(args)}\`.`
                });
              }
            }
            return finalValue;
          } catch (error) {
            if (error instanceof CliError) throw error;
            throw new CliError({
              category: 'DIRECTIVE',
              code: 'DIRECTIVE_SECRET_UNRESOLVED',
              message: `Cannot resolve secret \`${secretName}\`.`,
              cause: error
            });
          }
        }
    },
    {
      // Internal directive emitted only for an ECS/Batch `secrets` entry. It returns an ARN selector, never the value.
      name: 'ContainerSecret',
      requiredParams: { secretReference: 'string' },
      isRuntime: true,
      resolveFunction:
        () =>
        async (...args: string[]) => {
          const { secretName, jsonKey } = parseSecretReference(args);
          if (configManager.isSecretReportedMissing(secretName)) {
            return `arn:aws:secretsmanager:${context.region}:${context.accountId}:secret:${secretName}:${jsonKey || ''}::`;
          }
          let secret;
          try {
            secret = await awsSdkManager.secrets.get({ secretId: secretName });
          } catch (error) {
            throw new CliError({
              category: 'DIRECTIVE',
              code: 'DIRECTIVE_SECRET_UNRESOLVED',
              message: `Cannot resolve container secret \`$Secret('${secretName}')\`.\n${String(error)}`,
              hints: 'If the secret does not exist yet, create it using `stacktape secret set`.',
              cause: error
            });
          }

          if (jsonKey) {
            let parsedSecret: unknown;
            try {
              parsedSecret = JSON.parse(secret.SecretString);
            } catch (error) {
              throw new CliError({
                category: 'DIRECTIVE',
                code: 'DIRECTIVE_SECRET_JSON_INVALID',
                message: `Cannot resolve key \`${jsonKey}\` from container secret \`$Secret('${secretName}')\` because the secret is not valid JSON.`,
                cause: error
              });
            }
            if (
              typeof parsedSecret !== 'object' ||
              parsedSecret === null ||
              Array.isArray(parsedSecret) ||
              !Object.hasOwn(parsedSecret, jsonKey)
            ) {
              throw new CliError({
                category: 'DIRECTIVE',
                code: 'DIRECTIVE_SECRET_JSON_KEY_MISSING',
                message: `Secret \`${secretName}\` does not contain JSON key \`${jsonKey}\` required by \`${describeSecretDirective(args)}\`.`
              });
            }
          }

          if (!secret.ARN || !secret.VersionId) {
            throw new CliError({
              category: 'DIRECTIVE',
              code: 'DIRECTIVE_SECRET_UNRESOLVED',
              message: `Cannot resolve an ARN and current version for container secret \`${secretName}\`.`
            });
          }
          return `${secret.ARN}:${jsonKey || ''}::${secret.VersionId}`;
        }
    },
    {
      // Internal directive used as non-sensitive task metadata so a new SSM version creates a new task definition.
      name: 'ContainerSsmParameterVersion',
      requiredParams: { paramName: 'string' },
      isRuntime: true,
      resolveFunction: () => async (paramName: string) => {
        // Only while `deploy` builds the template it asks for confirmation with, before it asks for the parameter.
        if (configManager.isSsmParamReportedMissing(paramName)) return '1';
        let param;
        try {
          param = await awsSdkManager.parameterStore.get({ name: paramName });
        } catch (error) {
          throw new CliError({
            category: 'DIRECTIVE',
            code: 'DIRECTIVE_SSM_PARAMETER_UNRESOLVED',
            message: `Cannot resolve container secret \`$SsmParam('${paramName}')\`.\n${String(error)}`,
            hints: `If the parameter does not exist yet, create it in the Stacktape Console: ${stacktapeConsoleUrl('/ssm-params')}`,
            cause: error
          });
        }
        if (param.Parameter.Type !== 'SecureString') {
          throw new CliError({
            category: 'CONFIG_VALIDATION',
            code: 'CONFIG_CONTAINER_SECRET_SSM_TYPE_INVALID',
            message: `Container secret \`$SsmParam('${paramName}')\` must reference a SecureString parameter, but it is \`${param.Parameter.Type}\`.`
          });
        }
        return String(param.Parameter.Version);
      }
    },
    {
      name: 'SsmParam',
      requiredParams: { paramName: 'string' },
      isRuntime: true,
      resolveFunction: () => async (paramReference: string) => {
        // Only while `deploy` builds the template it asks for confirmation with, before it asks for the parameter.
        if (configManager.isSsmParamReportedMissing(paramReference)) return `{{resolve:ssm:${paramReference}}}`;
        let param;
        try {
          param = await awsSdkManager.parameterStore.get({ name: paramReference });
        } catch (error) {
          throw new CliError({
            category: 'DIRECTIVE',
            code: 'DIRECTIVE_SSM_PARAMETER_UNRESOLVED',
            message: `Cannot resolve \`$SsmParam('${paramReference}')\`.\n${String(error)}`,
            hints: `If the parameter does not exist yet, create it in the Stacktape Console: ${stacktapeConsoleUrl('/ssm-params')}`,
            cause: error
          });
        }
        const paramType = param.Parameter.Type;
        const paramVersion = String(param.Parameter.Version);
        const resolvePrefix = paramType === 'SecureString' ? 'ssm-secure' : 'ssm';

        const outputName = getStackOutputName(paramReference.replace(/\//g, '-'), 'CurrentSsmParamVersion');
        templateManager.addFinalTemplateOverrideFn(async () => {
          templateManager.addStackOutput({
            cfOutputName: outputName,
            value: paramVersion,
            description: `Added by $SsmParam('${paramReference}') directive`
          });
        });

        return `{{resolve:${resolvePrefix}:${paramReference}:${paramVersion}}}`;
      },
      localResolveFunction: () => async (paramReference: string) => {
        try {
          const result = await awsSdkManager.parameterStore.get({ name: paramReference });
          const value = result.Parameter?.Value;
          if (!value) {
            throw new Error(`SSM parameter "${paramReference}" has no value.`);
          }
          return value;
        } catch (error) {
          throw new CliError({
            category: 'DIRECTIVE',
            code: 'DIRECTIVE_SSM_PARAMETER_UNRESOLVED',
            message: `Cannot resolve SSM parameter \`${paramReference}\`.\n${String(error)}`,
            cause: error
          });
        }
      }
    },
    {
      name: 'CfFormat',
      requiredParams: { interpolatedString: 'string' },
      isRuntime: true,
      resolveFunction:
        () =>
        (interpolatedString: string, ...values: unknown[]) => {
          validateFormatDirectiveParams(interpolatedString, 'CfFormat', values);
          const substitutions = {};
          let finalString = interpolatedString;
          for (const [idx, value] of values.entries()) {
            const subName = `\${sub${idx}}`;
            finalString = finalString.replace('{}', subName);
            substitutions[`sub${idx}`] = value;
          }
          return serialize(values.length ? sub(finalString, substitutions) : sub(finalString));
        },
      localResolveFunction:
        () =>
        (interpolatedString: string, ...values: any[]) => {
          let res = interpolatedString;
          values.forEach((val) => {
            res = res.replace('{}', val);
          });
          return res;
        }
    },
    {
      name: 'StackOutput',
      requiredParams: { stackName: 'string', outputName: 'string' },
      isRuntime: false,
      resolveFunction: () => async (stackName: string, outputName: string, region?: AWSRegion) => {
        return resolveStackOutput({
          directive: 'StackOutput',
          disableEmulation: context.disableEmulation,
          outputName,
          stackName,
          region
        });
      }
    },
    {
      name: 'CfStackOutput',
      requiredParams: { stackName: 'string', outputName: 'string' },
      isRuntime: true,
      resolveFunction: () => async (stackName: string, outputName: string, region?: AWSRegion) => {
        return resolveStackOutput({
          directive: 'CfStackOutput',
          disableEmulation: context.disableEmulation,
          outputName,
          stackName,
          region
        });
      },
      localResolveFunction: () => async (stackName: string, outputName: string, region?: AWSRegion) => {
        // in case of local resolving of CfStackOutput, we treat it as StackOutput.
        return resolveStackOutput({
          directive: 'StackOutput',
          disableEmulation: context.disableEmulation,
          outputName,
          stackName,
          region
        });
      }
    },
    {
      name: 'GitInfo',
      requiredParams: { property: 'string' },
      isRuntime: false,
      lazyLoad: true,
      resolveFunction: () => async (property: string) => {
        const gitInfo = await gitInfoManager.getGitInfo(context.workingDir);
        const res = gitInfo[property];
        if (!res) {
          throw new CliError({
            category: 'DIRECTIVE',
            code: 'DIRECTIVE_GIT_PROPERTY_INVALID',
            message: `\`$GitInfo\` property \`${property}\` is invalid.`,
            hints: `Valid properties: ${Object.keys(gitInfo)
              .map((key) => `\`${key}\``)
              .join(', ')}.`
          });
        }
        return res;
      }
    }
  ];
  const { ensureAwsAccount } = context;
  return ensureAwsAccount
    ? directives.map((directive) =>
        LOCAL_DIRECTIVES.has(directive.name) ? directive : withAwsAccount(directive, ensureAwsAccount)
      )
    : directives;
};

const getDisableEmulationHint = () =>
  'Use `--no-emulation` (`--de`) to disable automatic injection of deployed resource values.';

const resolveStackOutput = async ({
  directive,
  disableEmulation,
  outputName,
  stackName,
  region
}: {
  directive: 'StackOutput' | 'CfStackOutput';
  disableEmulation: boolean;
  outputName: string;
  stackName: string;
  region?: string;
}) => {
  validateStackOutputName(outputName);
  const stackDetails = await awsSdkManager.cloudFormation.getDetails(stackName, region);
  if (!stackDetails) {
    if (!disableEmulation) {
      throw new CliError({
        category: 'DIRECTIVE',
        code: 'DIRECTIVE_STACK_NOT_FOUND',
        message: `\`$${directive}\` cannot fetch outputs from stack \`${stackName}\`.`,
        hints:
          'Make sure the stack is deployed and its full name is correct. Full stack names use the `{stackName}-{stage}` format.'
      });
    }
    return IDENTIFIER_FOR_MISSING_OUTPUT;
  }
  // `getDetails` lists the outputs of every stack it finds, as an empty list when there are none.
  const outputs = stackDetails.Outputs ?? [];
  const result = outputs.find(({ OutputKey }) => OutputKey === outputName);
  if (!result) {
    const exportedOutputNames = outputs
      .filter(({ ExportName }) => ExportName)
      .map(({ OutputKey }) => `\`${OutputKey}\``);
    throw new CliError({
      category: 'DIRECTIVE',
      code: 'DIRECTIVE_STACK_OUTPUT_NOT_FOUND',
      message: `\`$${directive}\` cannot find output \`${outputName}\` on stack \`${stackName}\`.`,
      hints: [
        `Only exported outputs can be referenced by \`$${directive}\`.`,
        exportedOutputNames.length
          ? `Exported output names: ${exportedOutputNames.join(', ')}.`
          : `Stack \`${stackName}\` has no exported outputs.`,
        `Export \`${outputName}\` before referencing it.`
      ]
    });
  }
  if (!result.ExportName) {
    throw new CliError({
      category: 'DIRECTIVE',
      code: 'DIRECTIVE_STACK_OUTPUT_NOT_EXPORTED',
      message: `Output \`${outputName}\` on stack \`${stackName}\` is not exported.`,
      hints: `Export the output before referencing it with \`$${directive}\`.`
    });
  }
  return directive === 'StackOutput' ? result.OutputValue : importValue(result.ExportName);
};
