const REDACTED_CONTENT = '...hidden sensitive content...';
const REDACTED_BODY = '...hidden body content...';
const REDACTED_LOGS = '...hidden logs content...';
const AWS_REDACTED_CONTENT = '***SensitiveInformation***';

/**
 * Lambda durable execution requests carry run payloads, callback IDs and answers, and reasons people type. Their debug
 * log keeps only these fields, which name the function, the run and the listing.
 */
const DURABLE_EXECUTION_REQUEST_FIELDS = new Set([
  'FunctionName',
  'Qualifier',
  'InvocationType',
  'DurableExecutionArn',
  'DurableExecutionName',
  'Statuses',
  'StartedAfter',
  'StartedBefore',
  'ReverseOrder',
  'MaxItems',
  'Marker',
  'IncludeExecutionData'
]);

const isDurableExecutionRequest = (commandName: string, input: object) =>
  commandName.includes('DurableExecution') || (commandName === 'InvokeCommand' && 'DurableExecutionName' in input);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isEnvironmentVariableValue = (path: string[], key: string) =>
  key === 'value' &&
  path.some(
    (segment) =>
      segment === 'environment' || segment === 'environmentVariables' || segment === 'environmentVariablesOverride'
  );

const shouldRedactField = ({
  commandName,
  key,
  path,
  value
}: {
  commandName: string;
  key: string;
  path: string[];
  value: unknown;
}) => {
  if (value === AWS_REDACTED_CONTENT) return false;
  const normalizedKey = key.toLowerCase();
  if (normalizedKey === 'secretstring' || normalizedKey === 'secretbinary') return true;
  if (key === 'TemplateBody') return true;
  if (key === 'ParameterValue' && path.includes('Parameters')) return true;
  if (commandName === 'ExecuteCommandCommand' && path.length === 0 && key === 'command') return true;
  if (commandName === 'SendCommandCommand' && path.includes('Parameters') && key === 'commands') return true;
  if (commandName === 'PutParameterCommand' && path.length === 0 && key === 'Value') return true;
  return isEnvironmentVariableValue(path, key);
};

const toLoggableValue = ({
  commandName,
  path,
  seen,
  value
}: {
  commandName: string;
  path: string[];
  seen: WeakSet<object>;
  value: unknown;
}): unknown => {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return REDACTED_CONTENT;
  if (seen.has(value)) return '...circular reference...';

  seen.add(value);
  const result = Array.isArray(value)
    ? value.map((item) => toLoggableValue({ commandName, path, seen, value: item }))
    : Object.fromEntries(
        Object.entries(value).map(([key, child]) => {
          if (key === 'Body') return [key, REDACTED_BODY];
          if (key === 'logEvents') return [key, REDACTED_LOGS];
          if (shouldRedactField({ commandName, key, path, value: child })) return [key, REDACTED_CONTENT];
          return [key, toLoggableValue({ commandName, path: [...path, key], seen, value: child })];
        })
      );
  seen.delete(value);
  return result;
};

export const redactAwsRequestInput = <Input extends object>({
  commandName,
  filterSensitiveLog,
  input
}: {
  commandName: string;
  filterSensitiveLog?: (input: Input) => unknown;
  input: Input;
}): Record<string, unknown> => {
  const modelFiltered = filterSensitiveLog?.(input) ?? input;
  const allowed = isDurableExecutionRequest(commandName, input)
    ? Object.fromEntries(
        Object.entries(modelFiltered as Record<string, unknown>).map(([key, value]) => [
          key,
          DURABLE_EXECUTION_REQUEST_FIELDS.has(key) ? value : REDACTED_CONTENT
        ])
      )
    : modelFiltered;
  const redacted = toLoggableValue({ commandName, path: [], seen: new WeakSet(), value: allowed });
  return isRecord(redacted) ? redacted : {};
};
