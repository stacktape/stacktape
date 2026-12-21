import type { z } from 'zod';
import { capitalizeFirstLetter } from '@utils/misc';
import { getIsDirective } from '@utils/directives';
import { readFileSync } from 'fs-extra';
import get from 'lodash/get';
import yaml from 'yaml';
// yaml v2 exports these from the package root; the /types subpath was a v1 layout.
import { Scalar, YAMLMap, YAMLSeq } from 'yaml';
import { stacktapeConfigSchema } from '../../../../@generated/schemas/validate-config-zod';
import { STACKTAPE_RESOURCE_TYPES } from '@stacktape/config/resource-types';
import { uptimeCheckCredentialChannelHint } from './uptime-checks';
import { v3PackagingTypeHint, v3PropertyHint } from './v3-config-names';

type FormattedError = {
  path: string;
  message: string;
  hint?: string;
  resourceName?: string;
  section?: string;
  lineNumber?: number;
  lineNumbers?: number[]; // Multiple line numbers for errors spanning multiple lines (e.g., unrecognized_keys)
  actualValue?: unknown;
};

type ZodIssue = z.core.$ZodIssue;

type SourceMap = Map<string, { line: number; col: number }>;

const inlineCode = (value: unknown) => `\`${String(value)}\``;

// Levenshtein distance for "did you mean?" suggestions
const levenshteinDistance = (a: string, b: string): number => {
  const matrix: number[][] = [];
  for (let i = 0; i <= b.length; i++) {
    matrix[i] = [i];
  }
  for (let j = 0; j <= a.length; j++) {
    matrix[0][j] = j;
  }
  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      if (b.charAt(i - 1) === a.charAt(j - 1)) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(matrix[i - 1][j - 1] + 1, matrix[i][j - 1] + 1, matrix[i - 1][j] + 1);
      }
    }
  }
  return matrix[b.length][a.length];
};

// A property can take words and other values at once (`deletionProtection`: true, false or `production`).
const findClosestMatch = (value: string, candidates: readonly unknown[], maxDistance = 3): string | null => {
  if (!value || !candidates?.length) return null;
  const valueLower = String(value).toLowerCase();
  let closest: string | null = null;
  let minDistance = Infinity;

  for (const candidate of candidates) {
    const option = String(candidate);
    const distance = levenshteinDistance(valueLower, option.toLowerCase());
    if (distance < minDistance && distance <= maxDistance) {
      minDistance = distance;
      closest = option;
    }
  }
  return closest;
};

// Build source map from YAML file for line numbers
const buildSourceMap = (configPath: string | undefined): SourceMap | null => {
  if (!configPath || configPath.endsWith('.ts') || configPath.endsWith('.js')) {
    return null; // TypeScript configs don't have line numbers we can map
  }

  try {
    const content = readFileSync(configPath, 'utf-8');
    const doc = yaml.parseDocument(content);
    const sourceMap: SourceMap = new Map();

    const processNode = (node: any, path: string[] = []) => {
      if (!node) return;

      if (node.range) {
        const [start] = node.range;
        // Count newlines to get line number
        let line = 1;
        for (let i = 0; i < start && i < content.length; i++) {
          if (content[i] === '\n') line++;
        }
        sourceMap.set(path.join('.'), { line, col: 0 });
      }

      if (node instanceof YAMLMap) {
        for (const item of node.items) {
          const key = item.key instanceof Scalar ? String(item.key.value) : String(item.key);
          processNode(item.value, [...path, key]);
        }
      } else if (node instanceof YAMLSeq) {
        node.items.forEach((item: any, index: number) => {
          processNode(item, [...path, String(index)]);
        });
      }
    };

    processNode(doc.contents);
    return sourceMap;
  } catch {
    return null;
  }
};

type SnippetLine = { isHighlighted: boolean; lineNum: string; content: string };

// Get code snippet around line(s) - supports multiple highlighted lines
const getCodeSnippet = (
  configPath: string | undefined,
  lineNumbers: number | number[],
  contextLines = 2
): SnippetLine[] | null => {
  if (!configPath || configPath.endsWith('.ts') || configPath.endsWith('.js')) {
    return null;
  }

  try {
    const content = readFileSync(configPath, 'utf-8');
    const lines = content.split('\n');

    // Normalize to array
    const highlightLines = Array.isArray(lineNumbers) ? lineNumbers : [lineNumbers];
    const highlightSet = new Set(highlightLines);

    // Calculate range to show (from first highlighted - context to last highlighted + context)
    const minLine = Math.min(...highlightLines);
    const maxLine = Math.max(...highlightLines);
    const startLine = Math.max(0, minLine - contextLines - 1);
    const endLine = Math.min(lines.length, maxLine + contextLines);

    const snippetLines: SnippetLine[] = [];
    const lineNumWidth = String(endLine).length;

    for (let i = startLine; i < endLine; i++) {
      const lineNum = String(i + 1).padStart(lineNumWidth, ' ');
      snippetLines.push({
        isHighlighted: highlightSet.has(i + 1),
        lineNum,
        content: lines[i]
      });
    }

    return snippetLines;
  } catch {
    return null;
  }
};

const formatZodIssuePath = (path: PropertyKey[]): string => {
  return path.map((p) => (typeof p === 'number' ? `[${p}]` : `.${String(p)}`)).join('');
};

const formatActualValue = (value: unknown): string => {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (typeof value === 'string') return `"${value}"`;
  if (typeof value === 'object') {
    try {
      const str = JSON.stringify(value);
      return str.length > 50 ? `${str.slice(0, 47)}...` : str;
    } catch {
      return '[object]';
    }
  }
  return String(value);
};

type UnionMemberIssue = {
  code: string;
  errors?: UnionMemberIssue[][];
  expected?: string;
  keys?: string[];
  path: PropertyKey[];
  received?: string;
  values?: string[];
};

const findMatchingUnionMemberErrors = (unionErrors: UnionMemberIssue[][]) =>
  unionErrors.find(
    (memberErrors) =>
      !memberErrors.some(
        (error) => error.code === 'invalid_value' && error.path.length === 1 && error.path[0] === 'type'
      )
  );

const formatUnionMemberIssue = ({
  basePath,
  config,
  depth = 0,
  issue
}: {
  basePath: PropertyKey[];
  config: unknown;
  depth?: number;
  issue: UnionMemberIssue;
}): Pick<FormattedError, 'hint' | 'message'> => {
  const errorPath = [...basePath, ...issue.path];
  const errorValue = get(config, errorPath.join('.'));

  if (issue.code === 'invalid_union' && issue.errors) {
    if (depth >= 8) {
      return { message: `Invalid configuration at ${inlineCode(formatZodIssuePath(errorPath))}` };
    }
    if (errorValue === undefined) {
      return { message: `Required property ${inlineCode(formatZodIssuePath(errorPath))} is missing` };
    }

    const matchingMemberErrors = findMatchingUnionMemberErrors(issue.errors);
    if (matchingMemberErrors?.length) {
      return formatUnionMemberIssue({
        basePath: errorPath,
        config,
        depth: depth + 1,
        issue: matchingMemberErrors[0]
      });
    }

    const unionType = typeof errorValue === 'object' && errorValue !== null ? (errorValue as any).type : undefined;
    if (typeof unionType === 'string') {
      const validTypes = issue.errors.flatMap(
        (memberErrors) =>
          memberErrors.find(
            (memberIssue) =>
              memberIssue.code === 'invalid_value' && memberIssue.path.length === 1 && memberIssue.path[0] === 'type'
          )?.values || []
      );
      const result: Pick<FormattedError, 'hint' | 'message'> = {
        message: `Invalid type ${inlineCode(`"${unionType}"`)} at ${inlineCode(formatZodIssuePath(errorPath))}`
      };
      const v3Hint = v3PackagingTypeHint(unionType);
      const uptimeChannelHint = uptimeCheckCredentialChannelHint({ config, path: errorPath, channelType: unionType });
      if (uptimeChannelHint) {
        result.hint = uptimeChannelHint;
      } else if (v3Hint) {
        result.hint = v3Hint;
      } else if (validTypes.length) {
        const suggestion = findClosestMatch(unionType, validTypes);
        result.hint = suggestion
          ? `Did you mean ${inlineCode(`"${suggestion}"`)}? Valid types: ${validTypes.map(inlineCode).join(', ')}`
          : `Valid types: ${validTypes.map(inlineCode).join(', ')}`;
      }
      return result;
    }

    return { message: `Invalid configuration at ${inlineCode(formatZodIssuePath(errorPath))}` };
  }

  if (issue.code === 'invalid_value' && issue.values) {
    const result: Pick<FormattedError, 'hint' | 'message'> = {
      message: `Invalid value ${inlineCode(formatActualValue(errorValue))} at ${inlineCode(formatZodIssuePath(errorPath))}`
    };
    if (typeof errorValue === 'string') {
      const suggestion = findClosestMatch(errorValue, issue.values);
      if (suggestion) {
        result.hint = `Did you mean ${inlineCode(`"${suggestion}"`)}?`;
      }
    }
    return result;
  }

  if (issue.code === 'invalid_type') {
    return {
      message:
        errorValue === undefined
          ? `Required property ${inlineCode(formatZodIssuePath(errorPath))} is missing (expected ${inlineCode(issue.expected)})`
          : `Expected ${inlineCode(issue.expected)}, received ${inlineCode(issue.received || typeof errorValue)} at ${inlineCode(formatZodIssuePath(errorPath))}`
    };
  }

  if (issue.code === 'unrecognized_keys') {
    const unknownKeys = issue.keys || [];
    const v3Hint = joinV3PropertyHints(unknownKeys, config, errorPath);
    return {
      message: `Unknown ${unknownKeys.length === 1 ? 'property' : 'properties'} ${unknownKeys
        .map(inlineCode)
        .join(', ')} at ${inlineCode(formatZodIssuePath(errorPath))}`,
      ...(v3Hint && { hint: v3Hint })
    };
  }

  return { message: `Invalid configuration at ${inlineCode(formatZodIssuePath(errorPath))}` };
};

/** Resource properties that a v4 preview had and no release has: the resource type that had each, and what to do instead. */
const REMOVED_PROPERTIES: Record<string, { resourceType: string; hint: string }> = {
  autoResize: {
    resourceType: 'relational-database',
    hint: '`autoResize` was removed: Stacktape does not resize databases by itself. Delete it. To change the size, set `instanceSize` and run `stacktape database resize`.'
  }
};

/** The hint for a removed property, when `path` is the `properties` of a resource of the type that had it. */
const removedPropertyHint = (key: string, config: unknown, path: PropertyKey[]) => {
  const removed = REMOVED_PROPERTIES[key];
  if (!removed || path.length < 2 || path.at(-1) !== 'properties') return undefined;
  const resource: unknown = get(config, path.slice(0, -1) as string[]);
  return (resource as { type?: unknown } | undefined)?.type === removed.resourceType ? removed.hint : undefined;
};

/** The v3 renames and removed properties among the unknown properties at `path`, one sentence each. */
const joinV3PropertyHints = (keys: string[], config: unknown, path: PropertyKey[]) =>
  keys
    .map((key) => removedPropertyHint(key, config, path) ?? v3PropertyHint(key))
    .filter((hint): hint is string => Boolean(hint))
    .join(' ') || undefined;

const SCRIPT_TYPES = ['local-script', 'bastion-script', 'local-script-with-bastion-tunneling'];

const formatZodIssue = (issue: ZodIssue, config: unknown, sourceMap: SourceMap | null): FormattedError => {
  const path = formatZodIssuePath(issue.path);
  const pathStr = issue.path.join('.');
  const actualValue = get(config, pathStr);
  let message = issue.message;
  let hint: string | undefined;

  // Enhance messages for common error types
  if (issue.code === 'invalid_type') {
    const expected = (issue as any).expected;
    let received = (issue as any).received ?? 'unknown';

    // If Zod reports "unknown", derive the actual JS type from the value
    if (received === 'unknown' && actualValue !== undefined) {
      if (Array.isArray(actualValue)) {
        received = 'array';
      } else if (actualValue === null) {
        received = 'null';
      } else {
        received = typeof actualValue; // 'string', 'number', 'boolean', 'object'
      }
    }

    // Handle missing required property (undefined value)
    if (actualValue === undefined || received === 'undefined') {
      message = `Required property is missing (expected ${inlineCode(expected)})`;
    } else {
      message = `Expected ${inlineCode(expected)}, received ${inlineCode(received)} (${formatActualValue(actualValue)})`;
    }
  } else if (issue.code === 'invalid_union') {
    // Handle missing required union property
    if (actualValue === undefined) {
      message = `Required property is missing`;
    } else if ('note' in issue && issue.note === 'No matching discriminator') {
      // Discriminated union error - check if top-level resource/script
      const isTopLevelResourceType =
        issue.path[0] === 'resources' && issue.path.length === 3 && issue.path[2] === 'type';
      const isTopLevelScriptType = issue.path[0] === 'scripts' && issue.path.length === 3 && issue.path[2] === 'type';

      if (isTopLevelResourceType || isTopLevelScriptType) {
        const thingType = isTopLevelScriptType ? 'script' : 'resource';
        const validTypes = isTopLevelScriptType ? SCRIPT_TYPES : STACKTAPE_RESOURCE_TYPES;

        message = `Invalid ${thingType} type ${inlineCode(formatActualValue(actualValue))}`;

        if (typeof actualValue === 'string') {
          const suggestion = findClosestMatch(actualValue, validTypes);
          if (suggestion) {
            hint = `Did you mean ${inlineCode(`"${suggestion}"`)}?`;
          }
        }
      } else {
        message = `Invalid type ${inlineCode(formatActualValue(actualValue))}`;
      }
    } else if ('errors' in issue && Array.isArray((issue as any).errors)) {
      // Regular union error - try to find the best matching union member
      // The matching member is the one that does NOT have a top-level type mismatch error
      const unionErrors = (issue as any).errors as UnionMemberIssue[][];
      const configType =
        typeof actualValue === 'object' && actualValue !== null ? (actualValue as any).type : undefined;

      // Find the union member that doesn't have a type mismatch at root level
      const matchingMemberErrors = findMatchingUnionMemberErrors(unionErrors);

      if (matchingMemberErrors && matchingMemberErrors.length > 0) {
        // Found the matching member - show its specific errors
        const firstError = matchingMemberErrors[0] as any;
        const formattedIssue = formatUnionMemberIssue({ basePath: issue.path, config, issue: firstError });
        message = formattedIssue.message;
        hint = formattedIssue.hint;
      } else if (configType && typeof configType === 'string') {
        // No matching member found - the type itself is invalid
        const isTopLevelResource = issue.path[0] === 'resources' && issue.path.length === 2;
        const isTopLevelScript = issue.path[0] === 'scripts' && issue.path.length === 2;

        if (isTopLevelResource) {
          message = `Invalid resource type ${inlineCode(`"${configType}"`)}`;
          const suggestion = findClosestMatch(configType, STACKTAPE_RESOURCE_TYPES);
          if (suggestion) {
            hint = `Did you mean ${inlineCode(`"${suggestion}"`)}?`;
          }
        } else if (isTopLevelScript) {
          message = `Invalid script type ${inlineCode(`"${configType}"`)}`;
          const suggestion = findClosestMatch(configType, SCRIPT_TYPES);
          if (suggestion) {
            hint = `Did you mean ${inlineCode(`"${suggestion}"`)}?`;
          }
        } else {
          message = `Invalid type ${inlineCode(`"${configType}"`)}`;
        }
      }
    }
  } else if (issue.code === 'invalid_value') {
    const values = 'values' in issue ? (issue as any).values : [];
    if (values?.length) {
      // Handle missing required property (undefined value)
      if (actualValue === undefined) {
        message = `Required property is missing. Expected one of: ${values
          .slice(0, 5)
          .map((value: string) => inlineCode(`"${value}"`))
          .join(', ')}${values.length > 5 ? ', ...' : ''}`;
      } else {
        const actualStr = formatActualValue(actualValue);
        message = `Invalid value ${inlineCode(actualStr)}`;

        // Try to find a close match for "did you mean?"
        if (typeof actualValue === 'string') {
          const suggestion = findClosestMatch(actualValue, values);
          if (suggestion) {
            hint = `Did you mean ${inlineCode(`"${suggestion}"`)}?`;
          }
        }
      }
    }
  } else if (issue.code === 'unrecognized_keys') {
    const unknownKeys = issue.keys as string[];
    const formattedKeys = unknownKeys.map(inlineCode).join(', ');
    message = `Unknown ${unknownKeys.length === 1 ? 'property' : 'properties'}: ${formattedKeys}`;

    hint = joinV3PropertyHints(unknownKeys, config, issue.path);
    // For single unknown property, try to suggest
    if (!hint && unknownKeys.length === 1 && 'allowedKeys' in (issue as any)) {
      const allowed = (issue as any).allowedKeys as string[];
      const suggestion = findClosestMatch(unknownKeys[0], allowed);
      if (suggestion) {
        hint = `Did you mean ${inlineCode(suggestion)}?`;
      }
    }
  }

  // Extract resource/script name from path
  let resourceName: string | undefined;
  let section: string | undefined;
  const pathParts = issue.path;

  if (pathParts[0] === 'resources' && typeof pathParts[1] === 'string') {
    section = 'resources';
    resourceName = pathParts[1];
  } else if (pathParts[0] === 'scripts' && typeof pathParts[1] === 'string') {
    section = 'scripts';
    resourceName = pathParts[1];
  }

  // Get line number(s) from source map
  let lineNumber: number | undefined;
  let lineNumbers: number[] | undefined;

  if (sourceMap) {
    // For unrecognized_keys, find line numbers for ALL unknown keys
    if (issue.code === 'unrecognized_keys') {
      const unknownKeys = issue.keys as string[];
      const foundLines: number[] = [];
      for (const key of unknownKeys) {
        const keyPath = pathStr ? `${pathStr}.${key}` : key;
        const location = sourceMap.get(keyPath);
        if (location) {
          foundLines.push(location.line);
        }
      }
      if (foundLines.length > 0) {
        lineNumber = foundLines[0]; // First line for the "Line X" display
        lineNumbers = foundLines; // All lines for snippet highlighting
      }
    }
    // Fall back to the issue path if no unknown key found or not unrecognized_keys
    if (!lineNumber) {
      const location = sourceMap.get(pathStr);
      if (location) {
        lineNumber = location.line;
      }
    }
  }

  return { path, message, hint, resourceName, section, lineNumber, lineNumbers, actualValue };
};

const groupErrorsByResource = (errors: FormattedError[]): Map<string, FormattedError[]> => {
  const grouped = new Map<string, FormattedError[]>();

  for (const error of errors) {
    const key = error.resourceName ? `${error.section}:${error.resourceName}` : '_root';
    if (!grouped.has(key)) {
      grouped.set(key, []);
    }
    grouped.get(key)!.push(error);
  }

  return grouped;
};

const formatErrorGroup = (
  key: string,
  errors: FormattedError[],
  configPath: string | undefined,
  showSnippets: boolean
): string => {
  // Fixed indent for code snippets and hints
  const snippetIndent = '      ';
  const hintPrefix = `${snippetIndent}Hint: `;

  // Format snippet with proper indentation - colorize each line separately to preserve spacing
  const formatSnippet = (snippetLines: SnippetLine[]): string => {
    return snippetLines
      .map(({ isHighlighted, lineNum, content }) => {
        // Highlighted: "> 14 |", Non-highlighted: "  14 |" - keeps | aligned
        if (isHighlighted) {
          // Extract comment if present
          const commentMatch = content.match(/^([^#]*)(#.*)$/);
          if (commentMatch) {
            const [, code, comment] = commentMatch;
            const lineText = `${lineNum} | ${code}`;
            return `${snippetIndent}> ${lineText}${comment}`;
          }
          const lineText = `${lineNum} | ${content}`;
          return `${snippetIndent}> ${lineText}`;
        }
        const lineText = `  ${lineNum} | ${content}`;
        return `${snippetIndent}${lineText}`;
      })
      .join('\n');
  };

  if (key === '_root') {
    return errors
      .map((e) => {
        const lineInfo = e.lineNumber ? `Line ${e.lineNumber}, ` : '';
        let errorLine = `• ${lineInfo}${inlineCode(e.path || '/')}: ${e.message}`;

        // Add hint if available
        if (e.hint) {
          errorLine += `\n${hintPrefix}${e.hint}`;
        }

        // Add code snippet if available - use lineNumbers array if available for multi-line highlighting
        if (showSnippets && e.lineNumber) {
          const snippet = getCodeSnippet(configPath, e.lineNumbers || e.lineNumber);
          if (snippet) {
            errorLine += `\n\n${formatSnippet(snippet)}`;
          }
        }
        return errorLine;
      })
      .join('\n');
  }

  const [section, name] = key.split(':');
  const sectionName = capitalizeFirstLetter(section.slice(0, -1)); // "resources" -> "Resource"

  const header = `${sectionName} ${inlineCode(name)} is invalid:`;

  const errorLines = errors.map((e) => {
    // Remove the resource prefix from path for cleaner output
    const shortPath = e.path.replace(new RegExp(`^\\.${section}\\.${name}`), '') || '/';
    const lineInfo = e.lineNumber ? `Line ${e.lineNumber}, ` : '';
    let errorLine = `• ${lineInfo}${inlineCode(shortPath)}: ${e.message}`;

    // Add hint if available
    if (e.hint) {
      errorLine += `\n${hintPrefix}${e.hint}`;
    }

    // Add code snippet if available and this is a YAML config - use lineNumbers array if available
    if (showSnippets && e.lineNumber) {
      const snippet = getCodeSnippet(configPath, e.lineNumbers || e.lineNumber);
      if (snippet) {
        errorLine += `\n\n${formatSnippet(snippet)}`;
      }
    }
    return errorLine;
  });

  return `${header}\n${errorLines.join('\n')}`;
};

export const validateConfigWithZod = ({
  config,
  configPath
}: {
  config: unknown;
  /** Absent for a configuration given in code. */
  configPath: string | undefined;
}): { valid: true } | { valid: false; errorMessage: string } => {
  const result = stacktapeConfigSchema.safeParse(config);

  if (result.success) {
    return { valid: true };
  }

  const zodError = result.error;

  // Filter out errors on directive values
  const filteredIssues = zodError.issues.filter((issue) => {
    const pathStr = issue.path.join('.');
    const value = get(config, pathStr);
    return !getIsDirective(value);
  });

  if (filteredIssues.length === 0) {
    return { valid: true };
  }

  // Build source map for YAML configs
  const isYamlConfig = !!configPath && !configPath.endsWith('.ts') && !configPath.endsWith('.js');
  const sourceMap = isYamlConfig ? buildSourceMap(configPath) : null;

  // Show snippets only for YAML configs and when there aren't too many errors
  const showSnippets = isYamlConfig && filteredIssues.length <= 5;

  // Format and group errors
  const formattedErrors = filteredIssues.map((issue) => formatZodIssue(issue, config, sourceMap));
  const groupedErrors = groupErrorsByResource(formattedErrors);

  // Build error message
  const configLocation = inlineCode(configPath);

  const configType = isYamlConfig ? '' : ' (TypeScript)';
  const baseMessage = `Config${configType} at ${configLocation} is invalid.\n\n`;

  const errorSections: string[] = [];

  // Process root-level errors first
  const rootErrors = groupedErrors.get('_root');
  if (rootErrors?.length) {
    errorSections.push(formatErrorGroup('_root', rootErrors, configPath, showSnippets));
    groupedErrors.delete('_root');
  }

  // Process resource/script errors
  for (const [key, errors] of groupedErrors) {
    errorSections.push(formatErrorGroup(key, errors, configPath, showSnippets));
  }

  return {
    valid: false,
    errorMessage: `${baseMessage}${errorSections.join('\n\n')}`
  };
};

export { stacktapeConfigSchema };
