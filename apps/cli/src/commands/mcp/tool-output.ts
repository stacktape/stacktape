import { randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { publicCommandName } from '../../config/cli/public-names';
import { INFO_STACK_AGENT_SCHEMA_VERSION } from '../info-stack/agent-contract';

export type ToolOutput = {
  ok: boolean;
  code: string;
  message: string;
  data?: Record<string, unknown>;
  rawTail?: string;
  nextActions?: string[];
};

export const MCP_TOOL_RESULT_SCHEMA_VERSION = 'stacktape.mcp.tool-result.v1' as const;

type McpToolResultEnvelope = ToolOutput & {
  schemaVersion: typeof MCP_TOOL_RESULT_SCHEMA_VERSION;
};

export const maskSecretString = (value: string): string => {
  if (value.length <= 8) {
    return '*'.repeat(Math.max(value.length, 1));
  }
  return `${value.slice(0, 4)}...${value.slice(-4)}`;
};

const maskSensitiveText = (value: string): string =>
  value
    .replace(/\bstp_(?:live|test)_[A-Za-z0-9]+_[A-Za-z0-9._-]{12,}\b/g, (match) => `${match.slice(0, 16)}...REDACTED`)
    .replace(/\bsk_(?:live|test)_[A-Za-z0-9._-]{8,}/g, (match) => `${match.slice(0, 8)}...REDACTED`)
    .replace(/\bsk-ant-[A-Za-z0-9_-]{16,}/g, 'sk-ant-...REDACTED')
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{16,}/g, (match) => `${match.slice(0, 8)}...REDACTED`)
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{20,}/g, (match) => `${match.slice(0, 8)}...REDACTED`)
    .replace(/\bpostgres(?:ql)?:\/\/[^:\s/@]+:[^\s/@]+@/gi, 'postgresql://<REDACTED>@')
    .replace(/\bmysql:\/\/[^:\s/@]+:[^\s/@]+@/gi, 'mysql://<REDACTED>@')
    // Any other URL with a password, including Redis URLs that carry no user (`rediss://:<password>@host`).
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:<]*:[^\s/@]+@/gi, '$1<REDACTED>@');

const shouldMaskValueForKey = (key: string): boolean => {
  const normalizedKey = key.toLowerCase();
  if (normalizedKey === 'secretname' || normalizedKey === 'secretfile') return false;
  return (
    normalizedKey === 'value' ||
    normalizedKey.includes('secretvalue') ||
    normalizedKey.includes('password') ||
    normalizedKey.includes('token') ||
    normalizedKey.includes('credential') ||
    normalizedKey.includes('privatekey') ||
    normalizedKey.includes('apikey') ||
    normalizedKey.includes('accesskey')
  );
};

/** The CLI's placeholder for a value it withheld; masking it again would only garble it. */
const OMITTED_PLACEHOLDER = '<<OMITTED>>';

export const maskSensitiveValues = (input: unknown, parentKey = ''): unknown => {
  if (input === OMITTED_PLACEHOLDER) return input;
  if (typeof input === 'string') {
    // Script and CLI output keeps terminal colors; an MCP client gets them as `\u001b[33m` noise, and they split text
    // that masking must recognize.
    const maskedText = maskSensitiveText(stripVTControlCharacters(input));
    if (shouldMaskValueForKey(parentKey)) {
      return maskSecretString(maskedText);
    }
    return maskedText;
  }

  if (Array.isArray(input)) {
    return input.map((item) => maskSensitiveValues(item, parentKey));
  }

  if (input && typeof input === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      result[key] = maskSensitiveValues(value, key);
    }
    return result;
  }

  return input;
};

/**
 * Keeps the CLI's raw output of a failure that its result already explains in a log file instead of the tool result.
 * The message names what failed; the output (a progress log, sometimes a whole template) only fills the agent's
 * context. Returns the file's path, or undefined when it cannot be written.
 */
/**
 * This user's directory for MCP output logs in the shared temp directory, readable by the user only. A path another
 * user created first, or a symlink, is refused: the logs hold project output.
 */
const getOutputLogDirectory = () => {
  const uid = process.getuid?.();
  const directory = join(tmpdir(), `stacktape-mcp-${uid ?? userInfo().username.replace(/[^\w-]/g, '-')}`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory() || (uid !== undefined && stat.uid !== uid)) return undefined;
  if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) chmodSync(directory, 0o700);
  return directory;
};

/**
 * Keeps the CLI's raw output of a failure that its result already explains in a log file instead of the tool result.
 * The message names what failed; the output (a progress log, sometimes a whole template) only fills the agent's
 * context. The file gets a random name and is created exclusively, so an existing file or symlink is never written
 * through. Returns the file's path, or undefined when it cannot be written.
 */
export const keepRawTailInLogFile = ({ command, rawTail }: { command: string; rawTail: string }) => {
  try {
    const directory = getOutputLogDirectory();
    if (!directory) return undefined;
    const file = join(directory, `${command.replace(/[^\w-]/g, '-')}-${randomBytes(8).toString('hex')}.log`);
    writeFileSync(file, `${maskSensitiveText(stripVTControlCharacters(rawTail))}\n`, { flag: 'wx', mode: 0o600 });
    return file;
  } catch {
    return undefined;
  }
};

/** The object a log message holds as JSON, or undefined when the message is not a JSON object. */
const jsonObjectOf = (message: string): Record<string, unknown> | undefined => {
  try {
    const payload = JSON.parse(message);
    if (payload && typeof payload === 'object') return payload as Record<string, unknown>;
  } catch {
    // ignore non-json log message
  }
  return undefined;
};

const extractJsonLogPayload = (rawTail?: string): Record<string, unknown> | undefined => {
  if (!rawTail) return undefined;
  const lines = rawTail
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    try {
      const parsed = JSON.parse(line);
      if (parsed?.type === 'log' && typeof parsed.message === 'string') {
        const messagePayload = jsonObjectOf(parsed.message);
        if (messagePayload) return messagePayload;
      }
    } catch {
      // ignore non-json tail line
    }
  }
  return undefined;
};

// Read commands such as logs, metrics, alarms, aws:call and query:* print their agent payload as a JSON log line and
// return null, which the CLI reports as `{ result: null }`. Without this the agent gets a successful call with no data.
const withLogPayload = (data: Record<string, unknown> | undefined, rawTail?: string) => {
  if (data?.result !== undefined && data.result !== null) return data;
  const payload = extractJsonLogPayload(rawTail);
  if (!payload) return data;
  const { result: _empty, ...rest } = data || {};
  return { ...rest, result: payload };
};

const MAX_RESPONSE_CHARS = 30000;
export const GENERIC_AWS_MCP_BOUNDARY =
  'Do not call generic AWS/AWS SDK MCP tools for this Stacktape-managed operation. Use Stacktape MCP to preserve project/stage/resource mapping and safety gates; ask the user for missing Stacktape args if this response is insufficient.';
const AUTH_FAILURE_RE =
  /\b(auth|authentication|authenticate|authorization|unauthorized|forbidden|invalid api key|api key|credential|credentials|login)\b/i;
const STACKTAPE_AUTH_FAILURE_NEXT_ACTIONS = [
  'Stacktape authentication failed. Stop here and ask the user to authenticate Stacktape in their own terminal with stacktape login. For CI, tell them to configure a dedicated STACKTAPE_API_KEY secret outside this conversation.',
  'Do not call generic AWS/AWS SDK MCP tools to work around a Stacktape authentication failure. Raw AWS access bypasses Stacktape project/stage/resource mapping and safety gates.',
  'Never read ~/.stacktape, ~/.aws, ~/.ssh, or persisted credential files to recover from this failure.',
  'Never ask the user to paste an API key into chat, and never inline an API key, token, password, or connection string into shell commands, MCP arguments, rawTail, or the final answer.'
];

/** The CLI's error codes that mean "this command needs the Console, and this machine has no sign-in that works". */
const CONSOLE_SIGN_IN_FAILURE_CODES: ReadonlySet<string> = new Set([
  'CONSOLE_SIGN_IN_REQUIRED',
  'STACKTAPE_API_KEY_MISSING',
  'STACKTAPE_API_KEY_INVALID',
  'STACKTAPE_API_KEY_EXPIRED',
  'STACKTAPE_API_KEY_REVOKED'
]);
/**
 * A missing sign-in only stops the commands that need the Console. A rejected key stops every command, also a deploy
 * that would run without an account, because a stored key is always used.
 */
const consoleSignInNextActions = (code: string) => [
  code === 'CONSOLE_SIGN_IN_REQUIRED' || code === 'STACKTAPE_API_KEY_MISSING'
    ? 'This command needs a Stacktape Console sign-in, and this machine has none. Stop here, tell the user, and ask whether they want to sign in now. Deploys and most stack commands work without an account.'
    : 'The Stacktape API key this command used was rejected: it is invalid, expired or revoked. Stop here, tell the user, and ask whether they want to sign in again.',
  'If the user wants to sign in, call stacktape_sign_in action=start and show them the link and the code it returns. Do not start a sign-in they did not ask for. They can sign in from their own terminal instead with stacktape login. For CI, a dedicated STACKTAPE_API_KEY secret is configured outside this conversation.',
  ...STACKTAPE_AUTH_FAILURE_NEXT_ACTIONS.slice(1)
];

export const clampInteger = ({
  value,
  defaultValue,
  min,
  max
}: {
  value?: number;
  defaultValue: number;
  min: number;
  max: number;
}) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return defaultValue;
  return Math.max(min, Math.min(Math.trunc(value), max));
};

const truncateRawTail = (rawTail: string | undefined, maxChars: number): string | undefined => {
  if (!rawTail || rawTail.length <= maxChars) return rawTail;
  const lines = rawTail.split('\n');
  // Keep first few lines and last lines to stay within limit
  const head = lines.slice(0, 5).join('\n');
  const tail = lines.slice(-20).join('\n');
  const truncated = `${head}\n\n... [${lines.length - 25} lines truncated] ...\n\n${tail}`;
  return truncated.length <= maxChars ? truncated : truncated.slice(0, maxChars);
};

const truncateText = (value: string, maxChars: number): string =>
  value.length <= maxChars ? value : `${value.slice(0, maxChars).trimEnd()}\n\n... [truncated]`;

const isStacktapeAuthFailure = ({ code, message, rawTail }: { code?: string; message?: string; rawTail?: string }) =>
  AUTH_FAILURE_RE.test([code, message, rawTail].filter(Boolean).join('\n'));

const shrinkToolPayload = (payload: ToolOutput | Record<string, unknown>): ToolOutput | Record<string, unknown> => {
  const compact = { ...payload } as Record<string, unknown>;
  if (typeof compact.answer === 'string') {
    compact.answer = truncateText(compact.answer, 6000);
  }
  if (Array.isArray(compact.references)) {
    compact.references = compact.references.slice(0, 10);
  }
  if (Array.isArray(compact.snippets)) {
    compact.snippets = compact.snippets.slice(0, 8).map((snippet) => {
      if (!snippet || typeof snippet !== 'object') return snippet;
      const snippetRecord = { ...(snippet as Record<string, unknown>) };
      if (typeof snippetRecord.code === 'string') {
        snippetRecord.code = truncateText(snippetRecord.code, 900);
      }
      if (typeof snippetRecord.context === 'string') {
        snippetRecord.context = truncateText(snippetRecord.context, 900);
      }
      return snippetRecord;
    });
  }
  if (compact.data && typeof compact.data === 'object' && !Array.isArray(compact.data)) {
    const data = { ...(compact.data as Record<string, unknown>) };
    if (typeof data.content === 'string') {
      data.content = truncateText(data.content, 12000);
    }
    if (Array.isArray(data.references)) {
      data.references = data.references.slice(0, 10);
    }
    compact.data = data;
  }
  compact.truncated = true;
  return compact;
};

// Read commands return whole lists: log events, table items, datapoints. Rather than failing the call, keep as much of
// each list as fits (the newest log events, the first entries of anything else) and say how many were left out.
const trimCliResultLists = (payload: Record<string, unknown>): Record<string, unknown> | undefined => {
  const data = payload.data as Record<string, unknown> | undefined;
  const cli = data?.cli as Record<string, unknown> | undefined;
  const result = cli?.result;
  if (!result || typeof result !== 'object' || Array.isArray(result)) return undefined;
  const trimmed = { ...(result as Record<string, unknown>) };
  const omittedItems: Record<string, number> = {};
  for (let attempt = 0; attempt < 16; attempt++) {
    const candidate = {
      ...payload,
      data: { ...data, cli: { ...cli, result: { ...trimmed, omittedItems } } },
      truncated: true
    };
    if (JSON.stringify(candidate).length <= MAX_RESPONSE_CHARS) return candidate;
    const longest = Object.entries(trimmed)
      .filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1]) && entry[1].length > 1)
      .sort(([, left], [, right]) => right.length - left.length)[0];
    if (!longest) return undefined;
    const [key, items] = longest;
    const keep = Math.floor(items.length / 2);
    trimmed[key] = key === 'events' ? items.slice(-keep) : items.slice(0, keep);
    omittedItems[key] = (omittedItems[key] ?? 0) + items.length - keep;
  }
  return undefined;
};

const isToolOutput = (payload: ToolOutput | Record<string, unknown>): payload is ToolOutput =>
  typeof payload.ok === 'boolean' && typeof payload.code === 'string' && typeof payload.message === 'string';

export const toToolText = (payload: ToolOutput | Record<string, unknown>) => {
  const normalizedPayload: ToolOutput = isToolOutput(payload)
    ? payload
    : {
        ok: true,
        code: 'OK',
        message: 'Stacktape MCP request completed.',
        data: payload
      };
  payload = maskSensitiveValues({
    schemaVersion: MCP_TOOL_RESULT_SCHEMA_VERSION,
    ...normalizedPayload
  }) as McpToolResultEnvelope;

  // Truncate rawTail if present
  if ('rawTail' in payload && typeof payload.rawTail === 'string') {
    payload = { ...payload, rawTail: truncateRawTail(payload.rawTail as string, 8000) };
  }

  // Indented while it fits; a larger result is sent compact before anything of it is dropped. Indentation alone
  // doubles a nested result such as a template structure.
  let text = JSON.stringify(payload, null, 2);
  if (text.length > MAX_RESPONSE_CHARS) text = JSON.stringify(payload);
  if (text.length > MAX_RESPONSE_CHARS) {
    // Remove rawTail entirely if still too large
    const withoutTail = { ...payload };
    delete (withoutTail as Record<string, unknown>).rawTail;
    text = JSON.stringify(withoutTail);

    if (text.length > MAX_RESPONSE_CHARS) {
      text = JSON.stringify(shrinkToolPayload(withoutTail));
    }

    if (text.length > MAX_RESPONSE_CHARS) {
      const trimmedLists = trimCliResultLists(withoutTail);
      if (trimmedLists) text = JSON.stringify(trimmedLists);
    }

    if (text.length > MAX_RESPONSE_CHARS) {
      text = JSON.stringify(
        {
          schemaVersion: MCP_TOOL_RESULT_SCHEMA_VERSION,
          ok: false,
          code: 'RESPONSE_TOO_LARGE',
          message: `Tool response exceeded ${MAX_RESPONSE_CHARS} characters even after compaction.`,
          truncated: true,
          nextActions: [
            'Retry the same Stacktape MCP tool with a narrower request: fewer results, a narrower query, or a more specific selector this tool documents.',
            GENERIC_AWS_MCP_BOUNDARY
          ]
        },
        null,
        2
      );
    }
  }

  const structuredContent = JSON.parse(text) as McpToolResultEnvelope;

  return {
    content: [
      {
        type: 'text' as const,
        text
      }
    ],
    structuredContent,
    isError: !structuredContent.ok
  };
};

const summarizeCompileTemplateData = (data?: Record<string, unknown>): Record<string, unknown> | undefined => {
  const template = data?.result;
  if (!template || typeof template !== 'object') return data;
  const templateRecord = template as Record<string, unknown>;
  const resources = templateRecord.Resources;
  const outputs = templateRecord.Outputs;
  const resourceCount = resources && typeof resources === 'object' ? Object.keys(resources).length : undefined;
  const outputCount = outputs && typeof outputs === 'object' ? Object.keys(outputs).length : undefined;

  return {
    summary: {
      compiled: true,
      description: templateRecord.Description,
      resourceCount,
      outputCount
    },
    note: 'Full compiled CloudFormation template omitted from MCP output to avoid dumping secrets, ARNs, and large generated data into the conversation.'
  };
};

const parseJsonObject = (value: unknown): Record<string, unknown> | undefined => {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value !== 'string') return undefined;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};

const summarizeMapCounts = (items: string[]): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const item of items) {
    counts[item] = (counts[item] || 0) + 1;
  }
  return counts;
};

const summarizeStackInfoMapResources = (stackInfoMap: Record<string, unknown> | undefined) => {
  const resources = parseJsonObject(stackInfoMap?.resources);
  if (!resources) return undefined;

  const entries = Object.entries(resources);
  const resourceSummaries = entries.slice(0, 45).map(([name, value]) => {
    const resource = parseJsonObject(value);
    const childResources = parseJsonObject(resource?.cloudformationChildResources);
    const childEntries = Object.entries(childResources || {});
    const links = parseJsonObject(resource?.links);
    const referencableParams = parseJsonObject(resource?.referencableParams);

    return {
      name,
      resourceType: resource?.resourceType,
      links: links ? Object.keys(links).slice(0, 8) : [],
      referencableParams: referencableParams ? Object.keys(referencableParams).slice(0, 8) : [],
      cloudformationChildResourceCount: childEntries.length,
      cloudformationChildResources: childEntries.slice(0, 10).map(([logicalId, child]) => {
        const childRecord = parseJsonObject(child);
        return {
          logicalId,
          type: childRecord?.cloudformationResourceType
        };
      })
    };
  });

  return {
    resourceCount: entries.length,
    omittedResources: Math.max(entries.length - resourceSummaries.length, 0),
    resources: resourceSummaries
  };
};

const summarizeCloudformationResources = (stackResources: unknown) => {
  if (!Array.isArray(stackResources)) return undefined;
  const resources = stackResources.filter((resource): resource is Record<string, unknown> =>
    Boolean(resource && typeof resource === 'object' && !Array.isArray(resource))
  );
  const resourceTypes = resources
    .map((resource) => (typeof resource.ResourceType === 'string' ? resource.ResourceType : undefined))
    .filter((resourceType): resourceType is string => Boolean(resourceType));

  return {
    resourceCount: resources.length,
    resourceTypeCounts: summarizeMapCounts(resourceTypes),
    omittedResources: Math.max(resources.length - 120, 0),
    resources: resources.slice(0, 120).map((resource) => ({
      logicalId: resource.LogicalResourceId,
      physicalId: resource.PhysicalResourceId,
      type: resource.ResourceType,
      status: resource.ResourceStatus,
      lastUpdated: resource.LastUpdatedTimestamp
    }))
  };
};

const summarizeInfoStackData = (data?: Record<string, unknown>): Record<string, unknown> | undefined => {
  if (!data) return data;

  const result = parseJsonObject(data.result);
  if (result?.schemaVersion !== INFO_STACK_AGENT_SCHEMA_VERSION) {
    return {
      sourceSchemaVersion: result?.schemaVersion,
      note: `Stacktape expected ${INFO_STACK_AGENT_SCHEMA_VERSION} from status but received an unsupported result.`
    };
  }

  const stackInfoMap = parseJsonObject(result.stackInfoMap);
  const stackInfoResources = summarizeStackInfoMapResources(stackInfoMap);
  const cloudformation = summarizeCloudformationResources(result.resources);

  return {
    sourceSchemaVersion: INFO_STACK_AGENT_SCHEMA_VERSION,
    stackName: result.stackName,
    region: result.region,
    description: result.description,
    ...(stackInfoResources ? { stacktapeResources: stackInfoResources } : {}),
    ...(cloudformation ? { cloudformation } : {}),
    note: 'Full status output was compacted for MCP. It can contain hundreds of CloudFormation records and sensitive-looking metadata; use this Stacktape summary instead of generic AWS MCP tools for Stacktape-managed stacks.'
  };
};

const summarizeCliDataForAgent = ({
  command,
  data
}: {
  command: string;
  data?: Record<string, unknown>;
}): Record<string, unknown> | undefined => {
  if (command === 'synth') {
    return summarizeCompileTemplateData(data);
  }
  if (command === 'info:stack') {
    return summarizeInfoStackData(data);
  }
  return data;
};

const SENSITIVE_OUTPUT_REDACTION = '[REDACTED: this command can return sensitive values]';

export const buildCliRunOutput = ({
  result,
  command,
  policy,
  args
}: {
  result: {
    ok: boolean;
    code: string;
    message: string;
    data?: Record<string, unknown>;
    rawTail?: string;
    cliReportedResult?: boolean;
    resolvedContext?: {
      cwd: string;
      currentWorkingDirectory?: string;
    };
  };
  command: string;
  policy: { category: string; safety: string; sensitiveOutput?: boolean; runData?: boolean };
  /** The arguments the command ran with. */
  args?: Record<string, unknown>;
}): ToolOutput => {
  let data = summarizeCliDataForAgent({
    command,
    // A sensitive command's printed payload holds the value itself (secret:get); it never reaches the agent.
    data: policy.sensitiveOutput ? result.data : withLogPayload(result.data, result.rawTail)
  });
  // A workflow run's payloads may reach the agent, but never a file on disk.
  const outputLog =
    !result.ok && result.cliReportedResult && result.rawTail && !policy.sensitiveOutput && !policy.runData
      ? keepRawTailInLogFile({ command, rawTail: result.rawTail })
      : undefined;
  let rawTail = (result.ok && data) || outputLog ? undefined : result.rawTail;

  if (policy.sensitiveOutput) {
    // The command's return value is the value itself (param get). The CLI replaces a sensitive one with <<OMITTED>>
    // unless it is asked to show it; MCP refuses that argument, and the value is withheld if it is ever set.
    const { result: value, ...rest } = data || {};
    const shown = args?.showSensitiveValues ? SENSITIVE_OUTPUT_REDACTION : value;
    data = maskSensitiveValues(value === undefined ? rest : { ...rest, result: shown }) as Record<string, unknown>;
    rawTail = SENSITIVE_OUTPUT_REDACTION;
  } else {
    data = maskSensitiveValues(data || {}) as Record<string, unknown>;
    rawTail = rawTail ? maskSensitiveText(rawTail) : undefined;
  }

  const authFailure = !result.ok && (CONSOLE_SIGN_IN_FAILURE_CODES.has(result.code) || isStacktapeAuthFailure(result));
  const failureNextActions = authFailure
    ? CONSOLE_SIGN_IN_FAILURE_CODES.has(result.code)
      ? consoleSignInNextActions(result.code)
      : STACKTAPE_AUTH_FAILURE_NEXT_ACTIONS
    : [
        `Do not retry stacktape ${publicCommandName(command)} as a shell command. The MCP result above is the canonical execution result.`,
        rawTail
          ? 'Use rawTail to explain the failure, then ask the user for the missing input or auth step if needed.'
          : outputLog
            ? `The message explains the failure; the CLI's last output lines are in ${outputLog} if you need more.`
            : 'If the CLI produced no raw output, report that limitation and ask the user for the missing input or auth step if needed.',
        GENERIC_AWS_MCP_BOUNDARY,
        'Never read ~/.stacktape, ~/.aws, ~/.ssh, or persisted credential files to recover from this failure.'
      ];

  return {
    ok: result.ok,
    code: result.code,
    message: result.message,
    data: {
      command,
      policy,
      ...(result.resolvedContext ? { resolvedContext: result.resolvedContext } : {}),
      ...(data ? { cli: data } : {}),
      ...(outputLog ? { outputLog } : {})
    },
    ...(rawTail ? { rawTail } : {}),
    ...(!result.ok
      ? {
          nextActions: failureNextActions
        }
      : {})
  };
};
