import { pRateLimit } from 'p-ratelimit';
import type { ExecutionStatus, FunctionConfiguration, LambdaClient, Runtime } from '@aws-sdk/client-lambda';
import {
  DeleteFunctionUrlConfigCommand,
  DeleteLayerVersionCommand,
  GetAccountSettingsCommand,
  GetAliasCommand,
  GetFunctionCommand,
  GetLayerVersionByArnCommand,
  GetFunctionConfigurationCommand,
  GetFunctionUrlConfigCommand,
  GetProvisionedConcurrencyConfigCommand,
  InvokeCommand,
  ListDurableExecutionsByFunctionCommand,
  ListFunctionsCommand,
  ListLayerVersionsCommand,
  ListTagsCommand,
  PublishLayerVersionCommand,
  PublishVersionCommand,
  TagResourceCommand,
  UntagResourceCommand,
  UpdateAliasCommand,
  UpdateFunctionCodeCommand,
  UpdateFunctionConfigurationCommand
} from '@aws-sdk/client-lambda';
import { fromUtf8, toUtf8 } from '@smithy/util-utf8';
import { setTimeout as sleep } from 'node:timers/promises';

type ErrorHandlerFactory = (message: string) => (error: Error) => never;

export type InvokeLambdaReturnValue = Omit<import('@aws-sdk/client-lambda').InvokeCommandOutput, 'Payload'> & {
  Payload: string;
};

/** The statuses of a durable run that has not ended. A paused run resumes on its original function and role. */
export const OPEN_DURABLE_EXECUTION_STATUSES = ['RUNNING', 'PAUSING', 'PAUSED'] as const;

export class AwsLambda {
  /**
   * Reads of a deployment's functions share one budget, half of Lambda's GetFunction quota of 100 requests per second,
   * so a stack with many functions is not throttled.
   */
  readonly #readFunctionStatus = pRateLimit({ interval: 1000, rate: 50, concurrency: 10 });
  readonly #createClient: () => LambdaClient;
  readonly #getErrorHandler: ErrorHandlerFactory;

  constructor({
    createClient,
    getErrorHandler
  }: {
    createClient: () => LambdaClient;
    getErrorHandler: ErrorHandlerFactory;
  }) {
    this.#createClient = createClient;
    this.#getErrorHandler = getErrorHandler;
  }

  /** The account's concurrency in this region: its quota, and how much of it no function has reserved. */
  getAccountConcurrency = async () => {
    const { AccountLimit } = await this.#createClient().send(new GetAccountSettingsCommand({}));
    return {
      limit: AccountLimit?.ConcurrentExecutions ?? 0,
      unreserved: AccountLimit?.UnreservedConcurrentExecutions ?? 0
    };
  };

  /** Whether the function URL still exists. A deleted function has no URL. */
  functionUrlExists = async ({ functionName, qualifier }: { functionName: string; qualifier?: string }) => {
    try {
      await this.#createClient().send(
        new GetFunctionUrlConfigCommand({ FunctionName: functionName, Qualifier: qualifier })
      );
      return true;
    } catch (error) {
      if (error instanceof Error && error.name === 'ResourceNotFoundException') return false;
      throw error;
    }
  };

  /** Deletes a function URL; requests to it fail at once. AWS errors are passed through unchanged. */
  deleteFunctionUrl = async ({ functionName, qualifier }: { functionName: string; qualifier?: string }) => {
    await this.#createClient().send(
      new DeleteFunctionUrlConfigCommand({ FunctionName: functionName, Qualifier: qualifier })
    );
  };

  updateFunctionCode = async ({
    lambdaResourceName,
    artifactBucketName,
    artifactS3Key
  }: {
    lambdaResourceName: string;
    artifactBucketName: string;
    artifactS3Key: string;
  }) => {
    const errorHandler = this.#getErrorHandler(`Failed to update function code of function ${lambdaResourceName}.`);
    return this.#createClient()
      .send(
        new UpdateFunctionCodeCommand({
          FunctionName: lambdaResourceName,
          S3Bucket: artifactBucketName,
          S3Key: artifactS3Key
        })
      )
      .catch(errorHandler);
  };

  /**
   * Replaces the function's layers. Lambda refuses a configuration update while another update of the function is in
   * progress, so wait for a preceding code update first.
   */
  updateFunctionLayers = async ({
    lambdaResourceName,
    layerArns
  }: {
    lambdaResourceName: string;
    layerArns: string[];
  }) => {
    const errorHandler = this.#getErrorHandler(`Failed to update the layers of function ${lambdaResourceName}.`);
    return this.#createClient()
      .send(new UpdateFunctionConfigurationCommand({ FunctionName: lambdaResourceName, Layers: layerArns }))
      .catch(errorHandler);
  };

  /** The layer ARNs the function runs with now. Shares the status read budget, as it reads with GetFunction. */
  getFunctionLayerArns = async ({ lambdaResourceName }: { lambdaResourceName: string }): Promise<string[]> => {
    const errorHandler = this.#getErrorHandler(`Failed to read the layers of function ${lambdaResourceName}.`);
    const { Configuration } = await this.#readFunctionStatus(() =>
      this.#createClient().send(new GetFunctionCommand({ FunctionName: lambdaResourceName }))
    ).catch(errorHandler);
    return (Configuration?.Layers ?? []).flatMap(({ Arn }) => (Arn ? [Arn] : []));
  };

  /**
   * One GetFunction call. Reading the configuration and the tags separately takes two calls from the 15 requests per
   * second that all other Lambda management calls of the account share, CloudFormation's included. A role that may not
   * use GetFunction still gets both that way.
   */
  getFunctionWithTags = async ({
    lambdaResourceName
  }: {
    lambdaResourceName: string;
  }): Promise<{ configuration: FunctionConfiguration; tags: Record<string, string> }> => {
    const read = await this.#readFunctionWithTags(lambdaResourceName);
    if (read) return read;
    const configuration = await this.getFunction({ lambdaResourceName });
    return { configuration, tags: await this.#listTags(configuration.FunctionArn) };
  };

  /** The function's tags only: with `getFunctionWithTags`'s call or, when that is refused, with ListTags. */
  getFunctionTags = async ({ lambdaResourceName, lambdaArn }: { lambdaResourceName: string; lambdaArn: string }) =>
    (await this.#readFunctionWithTags(lambdaResourceName))?.tags ?? (await this.#listTags(lambdaArn));

  /** `undefined` when AWS refused the function or left out its tags. */
  #readFunctionWithTags = (lambdaResourceName: string) =>
    this.#readFunctionStatus(() =>
      this.#createClient().send(new GetFunctionCommand({ FunctionName: lambdaResourceName }))
    ).then(
      ({ Configuration, Tags, TagsError }) =>
        TagsError ? undefined : { configuration: Configuration ?? {}, tags: Tags ?? {} },
      () => undefined
    );

  #listTags = async (lambdaArn: string | undefined) => {
    const errorHandler = this.#getErrorHandler('Failed to get lambda tags.');
    const { Tags } = await this.#createClient()
      .send(new ListTagsCommand({ Resource: lambdaArn }))
      .catch(errorHandler);
    return Tags ?? {};
  };

  /** Download locations stay inside the deployment workflow; never include these signed URLs in diagnostics. */
  getFunctionDeployment = async ({ lambdaResourceName }: { lambdaResourceName: string }) =>
    this.#readFunctionStatus(() =>
      this.#createClient().send(new GetFunctionCommand({ FunctionName: lambdaResourceName }))
    ).catch(this.#getErrorHandler(`Failed to read deployed code of function ${lambdaResourceName}.`));

  getLayerVersion = async ({ arn }: { arn: string }) =>
    this.#createClient()
      .send(new GetLayerVersionByArnCommand({ Arn: arn }))
      .catch(this.#getErrorHandler('Failed to read a deployed layer version.'));

  /** Signed Lambda artifact URLs must never appear in errors, including a failed response-body read. */
  downloadArtifact = async ({ location }: { location?: string }): Promise<Buffer> => {
    if (!location) throw new Error('AWS did not return the deployed artifact download location.');
    try {
      const response = await fetch(location, { redirect: 'error' });
      if (!response.ok) throw new Error('Artifact download failed.');
      return Buffer.from(await response.arrayBuffer());
    } catch {
      throw new Error('Could not download a deployed Lambda artifact.');
    }
  };

  publishLayerVersion = async ({
    layerName,
    description,
    compatibleRuntimes,
    artifactBucketName,
    artifactS3Key,
    zipFile
  }: {
    layerName: string;
    description?: string;
    compatibleRuntimes?: string[];
    artifactBucketName?: string;
    artifactS3Key?: string;
    zipFile?: Uint8Array;
  }) => {
    const errorHandler = this.#getErrorHandler(`Failed to publish a version of layer ${layerName}.`);
    return this.#createClient()
      .send(
        new PublishLayerVersionCommand({
          LayerName: layerName,
          Description: description,
          CompatibleRuntimes: compatibleRuntimes as Runtime[] | undefined,
          Content: zipFile ? { ZipFile: zipFile } : { S3Bucket: artifactBucketName, S3Key: artifactS3Key }
        })
      )
      .catch(errorHandler);
  };

  /** Every version of the layer, newest first. A layer that was never published has no versions. */
  listLayerVersions = async ({ layerName }: { layerName: string }) => {
    const errorHandler = this.#getErrorHandler(`Failed to list the versions of layer ${layerName}.`);
    const versions: { version: number; arn: string; description?: string }[] = [];
    let marker: string | undefined;
    do {
      const page = await this.#createClient()
        .send(new ListLayerVersionsCommand({ LayerName: layerName, Marker: marker }))
        .catch(errorHandler);
      for (const { Version, LayerVersionArn, Description } of page.LayerVersions ?? []) {
        if (Version !== undefined && LayerVersionArn) {
          versions.push({ version: Version, arn: LayerVersionArn, description: Description });
        }
      }
      marker = page.NextMarker;
    } while (marker);
    return versions;
  };

  deleteLayerVersion = async ({ layerName, version }: { layerName: string; version: number }) => {
    const errorHandler = this.#getErrorHandler(`Failed to delete version ${version} of layer ${layerName}.`);
    await this.#createClient()
      .send(new DeleteLayerVersionCommand({ LayerName: layerName, VersionNumber: version }))
      .catch(errorHandler);
  };

  /**
   * The environment variables of a function, or `null` when the function does not exist. Every other failure (a
   * throttled or refused call) is thrown: "could not be read" must never be taken for "is not there".
   */
  getFunctionEnvironmentIfExists = async ({
    lambdaResourceName
  }: {
    lambdaResourceName: string;
  }): Promise<Record<string, string> | null> => {
    try {
      const { Environment } = await this.#createClient().send(
        new GetFunctionConfigurationCommand({ FunctionName: lambdaResourceName })
      );
      return Environment?.Variables ?? {};
    } catch (error) {
      if (error instanceof Error && error.name === 'ResourceNotFoundException') return null;
      throw error;
    }
  };

  getFunction = async ({ lambdaResourceName, qualifier }: { lambdaResourceName: string; qualifier?: string }) => {
    const errorHandler = this.#getErrorHandler(`Failed to get configuration of function ${lambdaResourceName}.`);
    return this.#createClient()
      .send(new GetFunctionConfigurationCommand({ FunctionName: lambdaResourceName, Qualifier: qualifier }))
      .catch(errorHandler);
  };

  invoke = async ({
    lambdaResourceName,
    payload,
    asynchronous
  }: {
    lambdaResourceName: string;
    payload: unknown;
    asynchronous?: boolean;
  }): Promise<InvokeLambdaReturnValue> => {
    const errorHandler = this.#getErrorHandler(`Failed to invoke function ${lambdaResourceName}.`);
    const response = await this.#createClient()
      .send(
        new InvokeCommand({
          FunctionName: lambdaResourceName,
          Payload: fromUtf8(JSON.stringify(payload)),
          InvocationType: asynchronous ? 'Event' : 'RequestResponse'
        })
      )
      .catch(errorHandler);
    return {
      ...response,
      // An asynchronous invocation returns no payload.
      Payload: response.Payload ? toUtf8(response.Payload) : ''
    };
  };

  getProvisionedConcurrencyConfig = async ({
    functionName,
    qualifier
  }: {
    functionName: string;
    qualifier: string;
  }) => {
    const errorHandler = this.#getErrorHandler('Failed to get provisioned concurrency config.');
    return this.#createClient()
      .send(new GetProvisionedConcurrencyConfigCommand({ FunctionName: functionName, Qualifier: qualifier }))
      .catch(errorHandler);
  };

  tagFunction = async ({ lambdaArn, tags }: { lambdaArn: string; tags: { key: string; value: string }[] }) => {
    const errorHandler = this.#getErrorHandler('Failed to tag lambda.');
    const tagObject: Record<string, string> = {};
    tags.forEach(({ key, value }) => {
      tagObject[key] = value;
    });
    return this.#createClient()
      .send(new TagResourceCommand({ Resource: lambdaArn, Tags: tagObject }))
      .catch(errorHandler);
  };

  untagFunction = async ({ lambdaArn, tagKeys }: { lambdaArn: string; tagKeys: string[] }) => {
    const errorHandler = this.#getErrorHandler('Failed to remove lambda tags.');
    return this.#createClient()
      .send(new UntagResourceCommand({ Resource: lambdaArn, TagKeys: tagKeys }))
      .catch(errorHandler);
  };

  /**
   * Waits until the function's last update has finished. Lambda needs 1.0 to 1.2 seconds for a code or configuration
   * update, and about 3 seconds for a 12 MB package, so the first check comes after one second and the next ones follow
   * closely. The SDK waiter checks only every five seconds. It reads the state with GetFunction, whose request quota is
   * several times that of GetFunctionConfiguration.
   */
  waitUntilUpdated = async ({
    lambdaResourceName,
    maxWaitTimeMs = 120_000
  }: {
    lambdaResourceName: string;
    maxWaitTimeMs?: number;
  }) => {
    const errorHandler = this.#getErrorHandler(
      `Failure when waiting for update of lambda function ${lambdaResourceName}.`
    );
    const deadline = Date.now() + maxWaitTimeMs;
    await sleep(1000);
    for (let delayMs = 150; ; delayMs = Math.min(delayMs * 1.5, 500)) {
      const { Configuration } = await this.#readFunctionStatus(() =>
        this.#createClient().send(new GetFunctionCommand({ FunctionName: lambdaResourceName }))
      ).catch(errorHandler);
      const { LastUpdateStatus, LastUpdateStatusReason } = Configuration ?? {};
      if (LastUpdateStatus === 'Successful') {
        return;
      }
      if (LastUpdateStatus === 'Failed') {
        errorHandler(new Error(LastUpdateStatusReason || 'The update failed.'));
      }
      if (Date.now() >= deadline) {
        errorHandler(new Error(`The update did not finish within ${maxWaitTimeMs / 1000} seconds.`));
      }
      await sleep(delayMs);
    }
  };

  publishVersion = async ({
    lambdaResourceName,
    description
  }: {
    lambdaResourceName: string;
    description?: string;
  }) => {
    const errorHandler = this.#getErrorHandler(
      `Failure when publishing lambda function ${lambdaResourceName} version.`
    );
    return this.#createClient()
      .send(new PublishVersionCommand({ FunctionName: lambdaResourceName, Description: description }))
      .catch(errorHandler);
  };

  /**
   * Runs of a durable function that have not ended: running, pausing or paused, up to `maxItems` of each. AWS filters by
   * one status per call, so each status is listed on its own and a run seen twice (it changed status in between) counts
   * once. A function that does not exist has none. Any other failure rejects, so the caller can treat the count as
   * unknown.
   */
  listOpenDurableExecutions = async ({ functionName, maxItems }: { functionName: string; maxItems: number }) => {
    const errorHandler = this.#getErrorHandler(`Failed to list the runs in progress of ${functionName}.`);
    const client = this.#createClient();
    const pages = await Promise.all(
      OPEN_DURABLE_EXECUTION_STATUSES.map((status) =>
        client
          .send(
            new ListDurableExecutionsByFunctionCommand({
              FunctionName: functionName,
              // The pinned SDK predates pause and resume, so its type does not list PAUSING and PAUSED yet.
              Statuses: [status as ExecutionStatus],
              MaxItems: maxItems
            })
          )
          .then(({ DurableExecutions }) => DurableExecutions ?? [])
      )
    ).catch((error) => (error?.name === 'ResourceNotFoundException' ? [] : errorHandler(error)));
    const byArn = new Map(pages.flat().map((execution) => [execution.DurableExecutionArn, execution]));
    return [...byArn.values()];
  };

  getAlias = async ({ lambdaResourceName, aliasName }: { lambdaResourceName: string; aliasName: string }) => {
    const errorHandler = this.#getErrorHandler(`Failed to get alias ${aliasName} of function ${lambdaResourceName}.`);
    return this.#createClient()
      .send(new GetAliasCommand({ FunctionName: lambdaResourceName, Name: aliasName }))
      .catch(errorHandler);
  };

  /** The version an alias serves, or `null` when the function or the alias does not exist. */
  getAliasVersion = async ({ lambdaResourceName, aliasName }: { lambdaResourceName: string; aliasName: string }) =>
    this.#createClient()
      .send(new GetAliasCommand({ FunctionName: lambdaResourceName, Name: aliasName }))
      .then(({ FunctionVersion }) => FunctionVersion ?? null)
      .catch((error) => {
        if (error instanceof Error && error.name === 'ResourceNotFoundException') return null;
        return this.#getErrorHandler(`Failed to get alias ${aliasName} of function ${lambdaResourceName}.`)(error);
      });

  updateAlias = async ({
    lambdaResourceName,
    aliasName,
    version
  }: {
    lambdaResourceName: string;
    aliasName: string;
    version: string;
  }) => {
    const errorHandler = this.#getErrorHandler(
      `Failure when updating lambda function ${lambdaResourceName} alias ${aliasName}.`
    );
    return this.#createClient()
      .send(new UpdateAliasCommand({ FunctionName: lambdaResourceName, Name: aliasName, FunctionVersion: version }))
      .catch(errorHandler);
  };

  /** Names of the functions whose VPC configuration uses the security group. */
  listFunctionsInSecurityGroup = async (securityGroupId: string) => {
    const errorHandler = this.#getErrorHandler('Failed to list Lambda functions.');
    const names: string[] = [];
    let marker: string | undefined;
    do {
      const page = await this.#createClient()
        .send(new ListFunctionsCommand({ Marker: marker }))
        .catch(errorHandler);
      for (const { FunctionName, VpcConfig } of page.Functions ?? []) {
        if (FunctionName && VpcConfig?.SecurityGroupIds?.includes(securityGroupId)) names.push(FunctionName);
      }
      marker = page.NextMarker;
    } while (marker);
    return names;
  };
}
