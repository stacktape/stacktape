import { InvokeCommand, LambdaClient, ListDurableExecutionsByFunctionCommand } from '@aws-sdk/client-lambda';
import { S3Client } from '@aws-sdk/client-s3';
import {
  type StacktapeFeature,
  isStageCheckEvent,
  STAGE_RUNTIME_ENV,
  STAGE_STATE_S3_KEY
} from '../stage-runtime/contracts';
import { createRuntimeRecordStore } from '../stage-runtime/record-store';
import { readStageSettings } from '../stage-runtime/stage-settings';
import { runTick, type TickResult } from './dispatch';
import { STAGE_CHECKS } from './registry';

/**
 * The stage check: one small function per stack, present only when a feature that needs it is on. A scheduled rule
 * invokes it every five minutes. It reads the stage's settings and state, decides, and starts runs of the internal
 * workflows. It never changes a resource itself, and its role cannot.
 *
 * It is its own function, not a part of the stack's service function, so that a stack without these features keeps
 * exactly the template it has today.
 */

const requestHandler = { requestTimeout: 8000, connectionTimeout: 2000 };
const s3 = new S3Client({ maxAttempts: 2, requestHandler });
const lambda = new LambdaClient({ maxAttempts: 2, requestHandler });

/**
 * How far back the check looks for failed runs: three ticks. A workflow that fails on every tick keeps its alert, and
 * one that stopped failing has its alert closed a quarter of an hour later.
 */
const FAILED_RUN_WINDOW_MS = 15 * 60_000;

const requiredEnv = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`The stage check is missing its ${name} setting.`);
  return value;
};

const handler = async (event: unknown): Promise<TickResult | undefined> => {
  if (!isStageCheckEvent(event)) {
    console.log(JSON.stringify({ message: 'stage check ignored an event that is not a scheduled tick' }));
    return undefined;
  }
  const bucketName = requiredEnv(STAGE_RUNTIME_ENV.deploymentBucket);
  const serviceFunctionName = requiredEnv(STAGE_RUNTIME_ENV.serviceFunctionName);
  const workflowAliasArns = JSON.parse(requiredEnv(STAGE_RUNTIME_ENV.workflowAliasArns)) as {
    [feature in StacktapeFeature]?: string;
  };

  return runTick({
    event,
    environment: {
      stackId: requiredEnv(STAGE_RUNTIME_ENV.stackId),
      settingsRevision: requiredEnv(STAGE_RUNTIME_ENV.settingsRevision),
      region: requiredEnv('AWS_REGION')
    },
    checks: STAGE_CHECKS,
    dependencies: {
      readSettings: (revision) => readStageSettings({ s3, bucketName, revision }),
      stateStore: createRuntimeRecordStore({ s3, bucketName, s3Key: STAGE_STATE_S3_KEY }),
      startRun: async ({ feature, runId, action, subjectId }) => {
        const aliasArn = workflowAliasArns[feature];
        if (!aliasArn) throw new Error(`The stack has no ${feature} workflow.`);
        try {
          // The input names an action, and at most the ID of something the state record already holds. The workflow
          // reads what to act on from the stage's records.
          await lambda.send(
            new InvokeCommand({
              FunctionName: aliasArn,
              InvocationType: 'Event',
              DurableExecutionName: runId,
              Payload: Buffer.from(JSON.stringify({ action, ...(subjectId && { subjectId }) }))
            })
          );
          return 'accepted';
        } catch (error) {
          if ((error as { name?: string }).name === 'DurableExecutionAlreadyStartedException') return 'id-taken';
          throw error;
        }
      },
      listFailedRuns: async (feature) => {
        const aliasArn = workflowAliasArns[feature];
        if (!aliasArn) return [];
        // AWS filters by one status per call.
        const perStatus = await Promise.all(
          (['FAILED', 'TIMED_OUT'] as const).map(async (status) => {
            const { DurableExecutions = [] } = await lambda.send(
              new ListDurableExecutionsByFunctionCommand({
                // The function, not the alias: runs are listed per function.
                FunctionName: aliasArn.slice(0, aliasArn.lastIndexOf(':')),
                Statuses: [status],
                StartedAfter: new Date(Date.now() - FAILED_RUN_WINDOW_MS),
                MaxItems: 5
              })
            );
            return DurableExecutions.map(({ DurableExecutionName }) => ({
              runId: DurableExecutionName ?? 'unknown',
              status
            }));
          })
        );
        return perStatus.flat();
      },
      sendAlert: async (alert) => {
        await lambda.send(
          new InvokeCommand({
            FunctionName: serviceFunctionName,
            // Asynchronous: Lambda retries the delivery, and the handler sends each notification once.
            InvocationType: 'Event',
            Payload: Buffer.from(JSON.stringify(alert))
          })
        );
      }
    }
  });
};

export default handler;
