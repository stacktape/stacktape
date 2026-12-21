import type { ResourceOverrides } from './shared';
/**
 * #### Visual workflow engine for orchestrating Lambda functions, API calls, and other AWS services.
 *
 * ---
 *
 * Define multi-step workflows with branching, retries, parallel execution, and error handling —
 * all without writing orchestration code. Pay per state transition (~$0.025/1,000 transitions).
 * Defined using [Amazon States Language (ASL)](https://states-language.net/spec.html).
 *
 * **Example (YAML):**
 *
 * ```yaml
 * resources:
 *   processOrder:
 *     type: function
 *     properties:
 *       packaging:
 *         type: js-bundle
 *         properties:
 *           entryfilePath: ./src/process-order.ts
 *
 *   # stp-focus
 *   orderWorkflow:
 *     type: state-machine
 *     properties:
 *       definition:
 *         StartAt: ProcessOrder
 *         States:
 *           ProcessOrder:
 *             Type: Task
 *             Resource:
 *               Fn::GetAtt:
 *                 - ProcessOrderFunction
 *                 - Arn
 *             End: true
 *   # stp-end-focus
 * ```
 *
 * **Example (TypeScript):**
 *
 * ```ts
 * import { LambdaFunction, StateMachine, defineConfig, JsBundleLambdaPackaging } from 'stacktape';
 *
 * export default defineConfig(() => {
 *   const processOrder = new LambdaFunction({
 *     packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/process-order.ts' })
 *   });
 *   // stp-focus
 *   const orderWorkflow = new StateMachine({
 *     definition: {
 *       StartAt: 'ProcessOrder',
 *       States: {
 *         ProcessOrder: {
 *           Type: 'Task',
 *           Resource: { 'Fn::GetAtt': ['ProcessOrderFunction', 'Arn'] },
 *           End: true
 *         }
 *       }
 *     }
 *   });
 *   // stp-end-focus
 *   return { resources: { processOrder, orderWorkflow } };
 * });
 * ```
 */
export interface StateMachine {
  type: 'state-machine';
  properties: StateMachineProps;
  overrides?: ResourceOverrides;
}


export interface StateMachineProps {
  /**
   * #### The workflow definition in [Amazon States Language (ASL)](https://states-language.net/spec.html).
   */
  definition: StateMachineDefinition;
}

export interface StateMachineDefinition {
  /**
   * #### A human-readable description of the state machine.
   */
  Comment?: string;
  /**
   * #### The name of the state to start the execution at.
   */
  StartAt: string;
  /**
   * #### An object containing the states of the state machine.
   */
  States: {
    [k: string]: State;
  };
  /**
   * #### The version of the Amazon States Language.
   */
  Version?: string;
  /**
   * #### The maximum time, in seconds, that a state machine can run.
   */
  TimeoutSeconds?: number;
  /** Other Amazon States Language fields are passed to AWS unchanged. */
  [field: string]: unknown;
}


export interface Choice {
  Type: 'Choice';
  Next?: string;
  End?: true;
  Comment?: string;
  OutputPath?: string | null;
  InputPath?: string | null;
  Choices: Operator[];
  Default?: string;
  /** Other Amazon States Language fields are passed to AWS unchanged. */
  [field: string]: unknown;
}

export interface Operator {
  Variable?: string;
  Next?: string;
  And?: Operator[];
  Or?: Operator[];
  Not?: Operator;
  BooleanEquals?: boolean;
  NumericEquals?: number;
  NumericGreaterThan?: number;
  NumericGreaterThanEquals?: number;
  NumericLessThan?: number;
  NumericLessThanEquals?: number;
  StringEquals?: string;
  StringGreaterThan?: string;
  StringGreaterThanEquals?: string;
  StringLessThan?: string;
  StringLessThanEquals?: string;
  TimestampEquals?: string;
  TimestampGreaterThan?: string;
  TimestampGreaterThanEquals?: string;
  TimestampLessThan?: string;
  TimestampLessThanEquals?: string;
  [k: string]: unknown;
}


export interface Fail {
  Type: 'Fail';
  Comment?: string;
  OutputPath?: string | null;
  InputPath?: string | null;
  Cause?: string;
  Error?: string;
  /** Other Amazon States Language fields are passed to AWS unchanged. */
  [field: string]: unknown;
}


export interface StateMachineMap {
  Type: 'Map';
  Next?: string;
  End?: true;
  Comment?: string;
  OutputPath?: string | null;
  InputPath?: string | null;
  ResultPath?: string | null;
  ItemsPath?: string | null;
  MaxConcurrency?: number;
  /** #### The workflow that runs for each item (the older name for `ItemProcessor`). */
  Iterator?: StateMachineBranch;
  /** #### The workflow that runs for each item. */
  ItemProcessor?: StateMachineItemProcessor;
  Parameters?: {
    [k: string]: unknown;
  };
  Retry?: {
    ErrorEquals: string[];
    IntervalSeconds?: number;
    MaxAttempts?: number;
    BackoffRate?: number;
    [k: string]: unknown;
  }[];
  Catch?: {
    ErrorEquals: string[];
    Next: string;
    [k: string]: unknown;
  }[];
  /** Other Amazon States Language fields are passed to AWS unchanged. */
  [field: string]: unknown;
}


export interface Parallel {
  Type: 'Parallel';
  Next?: string;
  End?: true;
  Comment?: string;
  OutputPath?: string | null;
  InputPath?: string | null;
  ResultPath?: string | null;
  /** #### The workflows that run in parallel. Each is a native Amazon States Language branch. */
  Branches: StateMachineBranch[];
  Retry?: {
    ErrorEquals: string[];
    IntervalSeconds?: number;
    MaxAttempts?: number;
    BackoffRate?: number;
    [k: string]: unknown;
  }[];
  Catch?: {
    ErrorEquals: string[];
    Next: string;
    [k: string]: unknown;
  }[];
  /** Other Amazon States Language fields are passed to AWS unchanged. */
  [field: string]: unknown;
}


export interface Pass {
  Type: 'Pass';
  Next?: string;
  End?: true;
  Comment?: string;
  OutputPath?: string | null;
  InputPath?: string | null;
  ResultPath?: string | null;
  Parameters?: {
    [k: string]: unknown;
  };
  Result?: unknown;
  /** Other Amazon States Language fields are passed to AWS unchanged. */
  [field: string]: unknown;
}


export type State = Choice | Fail | Parallel | Pass | Succeed | Task | Wait | StateMachineMap;


/**
 * #### A nested workflow: a `Parallel` branch or the workflow a `Map` state runs for each item.
 *
 * ---
 *
 * Written in Amazon States Language, like the top-level definition. Stacktape passes it to AWS unchanged.
 */
export interface StateMachineBranch {
  Comment?: string;
  StartAt: string;
  States: {
    [k: string]: State;
  };
  /** Other Amazon States Language fields, such as `QueryLanguage`, are passed to AWS unchanged. */
  [field: string]: unknown;
}


export interface StateMachineItemProcessor extends StateMachineBranch {
  /** #### How the `Map` state runs its items: `INLINE`, or `DISTRIBUTED` with an `ExecutionType`. */
  ProcessorConfig?: {
    [k: string]: unknown;
  };
  /** Other Amazon States Language fields are passed to AWS unchanged. */
  [field: string]: unknown;
}


export interface Succeed {
  Type: 'Succeed';
  Comment?: string;
  /** Other Amazon States Language fields are passed to AWS unchanged. */
  [field: string]: unknown;
}


export interface Task {
  Type: 'Task';
  Next?: string;
  End?: true;
  Comment?: string;
  OutputPath?: string | null;
  InputPath?: string | null;
  Resource:
    | string
    | {
        [k: string]: unknown;
      };
  ResultPath?: string | null;
  Retry?: {
    ErrorEquals: string[];
    IntervalSeconds?: number;
    MaxAttempts?: number;
    BackoffRate?: number;
    [k: string]: unknown;
  }[];
  Catch?: {
    ErrorEquals: string[];
    Next: string;
    [k: string]: unknown;
  }[];
  TimeoutSeconds?: number;
  HeartbeatSeconds?: number;
  Parameters?: {
    [k: string]: unknown;
  };
  /** Other Amazon States Language fields are passed to AWS unchanged. */
  [field: string]: unknown;
}


export interface Wait {
  Type: 'Wait';
  Next?: string;
  End?: true;
  Comment?: string;
  OutputPath?: string | null;
  InputPath?: string | null;
  Seconds?: number;
  Timestamp?: string;
  SecondsPath?: string | null;
  TimestampPath?: string | null;
  /** Other Amazon States Language fields are passed to AWS unchanged. */
  [field: string]: unknown;
}
