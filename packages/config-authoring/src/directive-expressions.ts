import type { StacktapeConfig } from '@stacktape/config';
import { classifyStage, parseStageType } from '@stacktape/console-api/stages';

/** The property suffix accepted by the resolver's dot paths and numeric array indices. */
export const getDirectivePropertyPath = (suffix: string): string =>
  suffix.match(/^(?:\.[\w$-]+(?:\[\d+\])*)*/)?.[0] ?? '';

/**
 * Reads the arguments that start at the opening parenthesis at `openPos`, as they are written, and finds the
 * parenthesis that closes them. Commas and parentheses inside quotes or a nested directive do not count. Null when
 * nothing closes them.
 */
export const readDirectiveArguments = (text: string, openPos: number): { args: string[]; closePos: number } | null => {
  const args: string[] = [];
  let depth = 0;
  let quote: string | undefined;
  let argumentStart = openPos + 1;
  for (let position = openPos; position < text.length; position++) {
    const char = text[position]!;
    if (char === '\\') {
      // An escaped quote neither opens nor closes a string.
      if (/['"\\]/.test(text[position + 1] ?? '')) position++;
    } else if (quote) {
      if (char === quote) quote = undefined;
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === '(') {
      depth++;
    } else if ((char === ',' && depth === 1) || (char === ')' && --depth === 0)) {
      args.push(text.slice(argumentStart, position).trim());
      argumentStart = position + 1;
      if (char === ')') return { args: args.filter((argument) => argument !== ''), closePos: position };
    }
  }
  return null;
};

export const getEmbeddedDirectives = (
  value: string
): Array<{ definition: string; name: string; startPos: number; endPos: number }> => {
  const directives: Array<{ definition: string; name: string; startPos: number; endPos: number }> = [];
  let idx = 0;
  while (idx < value.length) {
    const name = value[idx] === '$' ? value.slice(idx + 1).match(/^([A-Z_$][\w$]*)\(/i)?.[1] : undefined;
    const closePos = name && readDirectiveArguments(value, idx + 1 + name.length)?.closePos;
    if (name && closePos) {
      const endPos = closePos + 1 + getDirectivePropertyPath(value.slice(closePos + 1)).length;
      directives.push({ definition: value.slice(idx, endPos), name, startPos: idx, endPos });
      idx = endPos;
    } else {
      idx++;
    }
  }
  return directives;
};

/** Whether the entire value is one directive, optionally followed by a property path. */
export const isDirectiveExpression = (value: string): boolean => {
  const directives = getEmbeddedDirectives(value);
  const directive = directives[0];
  return directives.length === 1 && directive?.startPos === 0 && directive.endPos === value.length;
};

/** The value of an argument that is not a directive: a boolean, a number or a string. */
export const parseDirectiveLiteral = (argument: string): unknown => {
  if (argument === 'true') return true;
  if (argument === 'false') return false;
  if (argument !== '' && !Number.isNaN(Number(argument))) return Number(argument);
  if (argument.startsWith("'") && argument.endsWith("'")) return argument.slice(1, -1);
  if (argument.startsWith('"') && argument.endsWith('"')) {
    try {
      return JSON.parse(argument);
    } catch {
      // Keep accepting historical quoted values with literal, non-JSON escapes.
      return argument.slice(1, -1);
    }
  }
  // Anything else, such as an identifier, is the text itself.
  return argument;
};

/**
 * Whether `$IsProd()` is true and `$IfProd()` takes its first argument: a `stackConfig.stageType` written out in the
 * config decides, then the stage's name. The type the stage has in the Console does not count, so a config gives the
 * same result with and without the Console.
 */
export const isProductionForDirectives = ({
  stage,
  config
}: {
  stage: string;
  config: StacktapeConfig | null | undefined;
}): boolean =>
  classifyStage({ stageName: stage, explicitStageType: parseStageType(config?.stackConfig?.stageType) }).isProduction;

const chooseArguments = (directive: string, isProduction: boolean): string => {
  if (!directive.includes('$IfProd(')) return directive;
  const openPos = directive.indexOf('(');
  const { args, closePos } = readDirectiveArguments(directive, openPos)!;
  const name = directive.slice(1, openPos);
  const path = directive.slice(closePos + 1);
  if (name === 'IfProd') {
    const chosen = args[isProduction ? 0 : 1];
    if (args.length !== 2 || chosen === undefined) return directive;
    if (isDirectiveExpression(chosen)) return chooseArguments(`${chosen}${path}`, isProduction);
    return path ? directive : chosen;
  }
  const chosenArgs = args.map((argument) =>
    isDirectiveExpression(argument) ? chooseArguments(argument, isProduction) : argument
  );
  return chosenArgs.every((argument, index) => argument === args[index])
    ? directive
    : `$${name}(${chosenArgs.join(', ')})${path}`;
};

/**
 * A directive with every `$IfProd(valueForProduction, valueOtherwise)` in it replaced by the argument it stands for:
 * either another directive, still to be resolved, or the value of a literal argument. The other argument is gone, so
 * nothing looks up a file or a secret that only other stages have. A malformed `$IfProd` stays as written.
 */
export const resolveIfProd = (directive: string, isProduction: boolean): unknown => {
  const chosen = chooseArguments(directive, isProduction);
  return chosen === directive || isDirectiveExpression(chosen) ? chosen : parseDirectiveLiteral(chosen);
};
