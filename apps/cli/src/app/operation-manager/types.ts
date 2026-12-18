/**
 * Semantic operation types shared by command code and terminal presenters.
 * Nothing in this module depends on a particular renderer.
 */

export type DeploymentPhase = 'INITIALIZE' | 'BUILD_AND_PACKAGE' | 'UPLOAD' | 'DEPLOY' | 'POST_DEPLOY';

export type LoggableEventType =
  | 'PACKAGE_ARTIFACTS'
  | 'PACKAGE_WORKLOAD'
  | 'REPACKAGE_ARTIFACTS'
  | 'ROLLBACK_STACK'
  | 'CREATE_RESOURCES_FOR_ARTIFACTS'
  | 'UPLOAD_DEPLOYMENT_ARTIFACTS'
  | 'UPDATE_STACK'
  | 'HOTSWAP_UPDATE'
  | 'RUN_RELEASE_COMMAND'
  | 'UPDATE_FUNCTION_CODE'
  | 'PUBLISH_LAYER_VERSION'
  | 'REGISTER_ECS_TASK_DEFINITION'
  | 'UPDATE_ECS_SERVICE'
  | 'DELETE_OBSOLETE_ARTIFACTS'
  | 'CLEANUP'
  | 'DELETE_STACK'
  | 'DELETE_ARTIFACTS'
  | 'CALCULATE_CHANGES'
  | 'VALIDATE_TEMPLATE'
  | 'SYNC_BUCKET'
  | 'RESOLVE_DEPENDENCIES'
  | 'ANALYZE_DEPENDENCIES'
  | 'BUILD_CODE'
  | 'REBUILD_CODE'
  | 'CALCULATE_CHECKSUM'
  | 'CALCULATE_SIZE'
  | 'ZIP_PACKAGE'
  | 'UPLOAD_PACKAGE'
  | 'CREATE_DOCKERFILE'
  | 'BUILD_IMAGE'
  | 'UPLOAD_IMAGE'
  | 'UPLOAD_BUCKET_CONTENT'
  | 'DEBUG'
  | 'LOAD_CONFIG_FILE'
  | 'LOAD_METADATA_FROM_AWS'
  | 'FETCH_STACK_DATA'
  | 'REFETCH_STACK_DATA'
  | 'FETCH_DOMAIN_STATUSES'
  | 'FETCH_PREVIOUS_ARTIFACTS'
  | 'REGISTER_CF_PRIVATE_TYPES'
  | 'FETCH_BUDGET_INFO'
  | 'FETCH_MAIL_INFO'
  | 'FETCH_EC2_INFO'
  | 'FETCH_OPENSEARCH_INFO'
  | 'INVALIDATE_CACHE'
  | 'INSTALL_DEPENDENCIES'
  | 'RESOLVE_CONFIG'
  | 'ZIP_PROJECT'
  | 'UPLOAD_PROJECT'
  | 'PREPARE_PIPELINE'
  | 'START_DEPLOYMENT'
  | 'DEPLOY'
  | 'LOAD_AWS_CREDENTIALS'
  | 'ANALYZE_PROJECT'
  | 'LOAD_USER_DATA'
  | 'INJECT_ENVIRONMENT'
  | 'FETCH_USERS_FROM_USERPOOL'
  | 'BUILD_NEXTJS_PROJECT'
  | 'BUNDLING_NEXTJS_FUNCTIONS'
  | 'BUILD_SSR_WEB_PROJECT'
  | 'BUNDLING_SSR_WEB_FUNCTIONS'
  | 'GENERATE_AI_RESPONSE'
  | 'VALIDATE_CONFIG_TEMP'
  | 'LOAD_TARGET_STACK_INFO'
  | 'LOAD_PROVIDER_CREDENTIALS'
  | 'LOAD_VPC_INFO'
  | 'RUN_SCRIPT'
  | 'STOP_CONTAINER'
  | 'RUN_DEPLOYMENT_SCRIPT'
  | 'ASSUME_ROLE'
  | 'REBUILD_AND_RESTART'
  | 'DEV_SESSION_READY'
  | 'DEV_SESSION_ERROR'
  | 'BUILD_SHARED_LAYER'
  | 'UPLOAD_SHARED_LAYER'
  | 'BUILD_HOSTING_BUCKET'
  | 'CONNECT_AWS_ACCOUNT'
  | 'SETUP_CICD';

/**
 * `pending`: declared, not begun. `skipped`: ended without doing its work (declared work that never ran, or work that
 * found nothing to do). The other three are the ends of work that ran.
 */
export type OperationStatus = 'pending' | 'running' | 'success' | 'error' | 'warning' | 'skipped';
/** How an activity ended. */
export type ActivityResult = Exclude<OperationStatus, 'pending' | 'running'>;
export type OperationMessageType = 'info' | 'warn' | 'error' | 'success' | 'debug' | 'hint' | 'start' | 'announcement';

/**
 * The resource of the user's configuration an activity works for. `resource` is the top-level name exactly as the
 * configuration writes it; `part` names something inside it, such as a container or one function of a web resource.
 */
export type ActivitySubject = { resource: string; part?: string };

/** What a finished activity made or found, as data. Its human sentence is the activity's final message. */
export type ActivityOutcome =
  | {
      kind: 'artifact';
      artifact: 'lambda-zip' | 'container-image' | 'static-files' | 'layer';
      /** Unzipped size of a package, or the size of an image. */
      bytes?: number;
      zippedBytes?: number;
      digest?: string;
    }
  | { kind: 'unchanged' }
  | { kind: 'count'; unit: string; value: number };

/** A real count of work done so far, on a running activity. */
export type ActivityProgress = { done: number; total: number; unit?: string };

/** Structured context a terminal view uses for one kind of activity. */
export type ActivityDetail = { kind: 'script'; name: string; trigger?: string; target?: string };

export type StackAction = 'create' | 'update' | 'delete' | 'rollback';
export type StackResourceAction = 'CREATE' | 'UPDATE' | 'DELETE';
/**
 * `cancelled`: CloudFormation stopped the resource, or never started it, because another resource failed. `skipped`:
 * CloudFormation left it as it was (a resource a delete retains, or a planned change that turned out to be none).
 */
export type StackResourceStatus = 'planned' | 'in-progress' | 'complete' | 'failed' | 'cancelled' | 'skipped';

/** One AWS resource a stack operation touches. */
export type StackResource = {
  logicalId: string;
  /** The CloudFormation type, such as `AWS::Lambda::Function`. */
  type?: string;
  action: StackResourceAction;
  /** The resource of the configuration it belongs to. Absent for resources the stack owns itself. */
  owner?: string;
  status: StackResourceStatus;
  /** CloudFormation's status reason, kept for a failure. */
  reason?: string;
  /** Whether it was known before CloudFormation reported it. */
  planned: boolean;
  /** How long such a resource usually takes, when Stacktape has an estimate. */
  expectedSeconds?: number;
  /** When CloudFormation started on it (epoch milliseconds). */
  startedAt?: number;
  endedAt?: number;
  /** Journal sequence of the record that completed it, for "completed since" questions. */
  completedSequence?: number;
  /**
   * The removal of the old copy an update replaced, during the update's cleanup. The resource itself stays updated:
   * the removal has the same logical ID, but it is not the resource's action.
   */
  cleanup?: { status: Exclude<StackResourceStatus, 'planned'>; completedSequence?: number; reason?: string };
};

/** The CloudFormation operation of a session. A rollback of a failed update keeps its list with a new action. */
export type StackOperationState = {
  /** The activity that runs the operation. */
  activityId: string;
  action: StackAction;
  /** An update finished its changes and CloudFormation removes the resources it replaced. */
  cleanup: boolean;
  /** Journal sequence of the record that started the cleanup. */
  cleanupSequence?: number;
  resources: Record<string, StackResource>;
  resourceOrder: string[];
};

export type CloudFormationResourceProgress = {
  name: string;
  action: StackResourceAction;
  resourceType?: string;
  since?: number;
};

/** The old structured progress of a stack operation, derived from `StackOperationState` (`selectStackProgress`). */
export type CloudFormationProgressDetail = {
  kind: 'cloudformation-progress';
  stackAction: StackAction;
  status?: 'active' | 'cleanup';
  completedCount: number;
  totalPlanned?: number;
  percent?: number;
  inProgressCount?: number;
  inProgressResources?: string[];
  inProgressDetails?: CloudFormationResourceProgress[];
  waitingResources?: string[];
  changeCounts: { created: number; updated: number; deleted: number };
  /** Resources completed since the preceding progress record. */
  recentlyCompleted?: CloudFormationResourceProgress[];
};

export type OperationPhasePreset = 'deploy' | 'delete' | 'remote-deploy';
export type TtyView = 'auto' | 'stream' | 'dashboard';
export type ActiveTtyView = Exclude<TtyView, 'auto'>;

export type OperationLink = { label: string; url: string };

export type OperationHeader = {
  projectName: string;
  stageName: string;
  region: string;
  action:
    | 'DEPLOYING'
    | 'DEPLOYING DEV STACK'
    | 'COMPILING TEMPLATE'
    | 'DELETING'
    | 'UPDATING'
    | 'PREVIEWING CHANGES'
    | 'VALIDATING'
    | 'RUNNING DEV MODE'
    | 'RUNNING DEV MODE (legacy)'
    | 'RUNNING SCRIPT'
    | `RUNNING SCRIPT: ${string}`;
  subtitle?: string;
};

type OperationSelectOption = { label: string; value: string; description?: string };

type PromptBase = { id: string; message: string };
export type OperationPromptRequest =
  | (PromptBase & { type: 'select'; options: OperationSelectOption[]; defaultValue?: string })
  | (PromptBase & { type: 'multiSelect'; options: OperationSelectOption[]; defaultValues?: string[] })
  | (PromptBase & { type: 'confirm'; defaultValue?: boolean })
  | (PromptBase & {
      type: 'text';
      placeholder?: string;
      isPassword?: boolean;
      description?: string;
      defaultValue?: string;
    });

export type OperationActivity = {
  id: string;
  eventType: LoggableEventType;
  /** The title: what the activity does. */
  description: string;
  phase: DeploymentPhase;
  status: OperationStatus;
  /** When it was declared, replaced by when it began. */
  startTime: number;
  /** Whether it ever ran. A declared activity that was skipped before it began did not. */
  begun: boolean;
  endTime?: number;
  duration?: number;
  /** The latest note while it runs. */
  message?: string;
  finalMessage?: string;
  additionalMessage?: string;
  /** A short plain message of the error it failed with. */
  error?: string;
  parentActivityId?: string;
  /**
   * Groups the work of one resource: its children are that work, and terminal views show them in its place. It is
   * transparent to the wire's old `parentEventType`/`parentInstanceId` fields, which never had such a level.
   */
  group?: boolean;
  /** The name the wire's old `instanceId` carries: a job, hook or artifact name. */
  instanceId?: string;
  /** Stable human label; instanceId remains the machine correlation key. */
  label?: string;
  subject?: ActivitySubject;
  outcome?: ActivityOutcome;
  progress?: ActivityProgress;
  detail?: ActivityDetail;
  outputLines: string[];
};

export type OperationPhase = {
  id: DeploymentPhase;
  name: string;
  status: OperationStatus;
  startTime?: number;
  endTime?: number;
  duration?: number;
  activityIds: string[];
};

export type OperationSummary = {
  success: boolean;
  message: string;
  links: OperationLink[];
  consoleUrl?: string;
};

export type OperationCancellation = { message: string; isCancelling?: boolean };

export type OperationState = {
  sessionId: string;
  startTime: number;
  inputPausedMs: number;
  inputPausedSince?: number;
  phasePreset: OperationPhasePreset;
  showPhaseHeaders: boolean;
  header?: OperationHeader;
  phases: OperationPhase[];
  activities: Record<string, OperationActivity>;
  activityOrder: string[];
  /** The CloudFormation operation, once one is known. */
  stack?: StackOperationState;
  currentPhase?: DeploymentPhase;
  activePrompt?: OperationPromptRequest;
  summary?: OperationSummary;
  pendingCompletion?: OperationSummary;
  cancellation?: OperationCancellation;
  isComplete: boolean;
  isFinalizing: boolean;
};

type OperationRecordBase = { sequence: number; timestamp: number };

/** A resource a stack operation will touch, as known when it starts. */
export type PlannedStackResource = Pick<StackResource, 'logicalId' | 'type' | 'action' | 'owner' | 'expectedSeconds'>;

export type OperationRecord = OperationRecordBase &
  (
    | { type: 'session-configured'; preset: OperationPhasePreset; showPhaseHeaders: boolean }
    | { type: 'header-set'; header: OperationHeader }
    | { type: 'phase-entered'; phase: DeploymentPhase }
    | { type: 'phase-finished'; phase: DeploymentPhase; status: ActivityResult }
    /** Work known before it runs. */
    | { type: 'activity-declared'; activity: OperationActivity }
    /** Work that begins: a new activity, or a declared one (same ID) that now runs. */
    | { type: 'activity-started'; activity: OperationActivity }
    | {
        type: 'activity-updated';
        activityId: string;
        description?: string;
        additionalMessage?: string;
        label?: string;
        progress?: ActivityProgress;
        detail?: ActivityDetail;
      }
    | { type: 'activity-output'; activityId: string; lines: string[]; stream: 'stdout' | 'stderr' | 'diagnostic' }
    | {
        type: 'activity-finished';
        activityId: string;
        status: ActivityResult;
        finalMessage?: string;
        outcome?: ActivityOutcome;
        error?: string;
      }
    /** A stack operation starts, with what it is known to touch. Repeated for the same activity, it changes the action. */
    | { type: 'stack-operation'; activityId: string; action: StackAction; resources: PlannedStackResource[] }
    /** An update finished its changes; CloudFormation now removes what it replaced. */
    | { type: 'stack-cleanup-started' }
    /** One AWS resource changes. */
    | {
        type: 'stack-resource';
        logicalId: string;
        resourceType?: string;
        action: StackResourceAction;
        status: Exclude<StackResourceStatus, 'planned'>;
        reason?: string;
        owner?: string;
        /** When CloudFormation reported it (epoch milliseconds). */
        at?: number;
      }
    | { type: 'message'; level: OperationMessageType; message: string; source: string }
    | { type: 'prompt-opened'; prompt: OperationPromptRequest }
    | { type: 'prompt-closed'; promptId: string; answer?: string; cancelled: boolean; sensitive: boolean }
    | { type: 'completion-pending'; summary: OperationSummary }
    | { type: 'session-completed'; summary: OperationSummary }
    | { type: 'finalizing' }
    | { type: 'cancellation-set'; cancellation?: OperationCancellation }
    | { type: 'running-marked-error' }
  );

export type OperationRecordInput = OperationRecord extends infer Record
  ? Record extends OperationRecord
    ? Omit<Record, 'sequence' | 'timestamp'>
    : never
  : never;
