export type DevPhase = 'startup' | 'running' | 'rebuilding';

export type ResourceStatus = 'pending' | 'starting' | 'running' | 'error' | 'stopped';

export type LocalResource = {
  name: string;
  type: 'postgres' | 'mysql' | 'mariadb' | 'redis' | 'dynamodb' | 'opensearch';
  status: ResourceStatus;
  port?: number;
  host?: string;
  connectionString?: string;
  error?: string;
};

export type WorkloadType = 'container' | 'function' | 'hosting-bucket' | 'nextjs-web' | 'ssr-web';

export type Workload = {
  name: string;
  type: WorkloadType;
  status: ResourceStatus;
  url?: string;
  /** The public URL of a workload this session made public (`stacktape dev --public`). */
  publicUrl?: string;
  /** Why requests to `publicUrl` do not reach this session, such as another session serving it. */
  publicUrlProblem?: string;
  /** Whether `publicUrl` carries WebSockets (`--websockets`). */
  publicUrlWebSockets?: boolean;
  port?: number;
  statusMessage?: string;
  error?: string;
  /** How to fix `error`, kept apart from it: a packaging failure's hint, for example. */
  hints?: string[];
  /** The last error a running frontend printed (a failed request or compile); its server still serves. */
  requestError?: string;
  hostingContentType?: string;
  size?: string;
};

export type HookStatus = 'pending' | 'running' | 'success' | 'error';

export type Hook = {
  name: string;
  status: HookStatus;
  duration?: number;
  message?: string;
  error?: string;
};

export type SetupStepStatus = 'pending' | 'running' | 'done' | 'skipped';

export type SetupStep = {
  id: string;
  label: string;
  status: SetupStepStatus;
  detail?: string;
};

type LogLevel = 'info' | 'warn' | 'error' | 'debug';

export type LogEntry = {
  id: string;
  timestamp: number;
  source: string;
  sourceType: 'workload' | 'hook' | 'system';
  message: string;
  level: LogLevel;
};

export type RebuildStep = 'stopping' | 'packaging' | 'starting' | 'updating-code' | 'done' | 'error';

export type RebuildWorkloadState = {
  name: string;
  type: WorkloadType;
  status: 'pending' | 'in-progress' | 'done' | 'error';
  step?: RebuildStep;
  stepDetail?: string;
  startTime: number;
  endTime?: number;
  size?: string;
  error?: string;
};

export type DevTuiState = {
  phase: DevPhase;
  projectName: string;
  stageName: string;

  localResources: LocalResource[];
  setupSteps: SetupStep[];
  hooks: Hook[];
  workloads: Workload[];

  rebuildPickerActive: boolean;
  rebuildingWorkloads: RebuildWorkloadState[];
  logs: LogEntry[];
  startTime: number;
};

export const WORKLOAD_COLORS = ['cyan', 'magenta', 'yellow', 'blue', 'green', 'red', 'white', 'gray'] as const;

export type WorkloadColor = (typeof WORKLOAD_COLORS)[number];
