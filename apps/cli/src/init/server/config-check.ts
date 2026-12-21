import { isCollection, isMap, isScalar, isSeq, LineCounter, parse as parseYaml, parseDocument } from 'yaml';
import { lineInTypescript, readTypescriptConfig } from './typescript-edit';

/** Something in an edited configuration that a deploy would refuse. */
export type ConfigProblem = {
  message: string;
  /** How to put it right, when the compile knows. */
  hint?: string;
  /** The line of the edited text it is on, from 1. Absent when no line can be told. */
  line?: number;
};

type Located = { message: string; hint?: string; path?: string[]; token?: string; resource?: string; isMissing?: true };

const plain = (text: string): string => text.replaceAll(/`([^`]*)`/g, '$1').trim();

/** `.resources.app.properties.alarms[0].trigger` as its keys. */
const keysOf = (path: string): string[] =>
  path
    .replaceAll(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter((key) => key !== '' && key !== '/');

const humanise = (text: string, resource: string | undefined, path: string[]): Located => {
  const missing = /^Required property(?: `([^`]+)`)? is missing/.exec(text);
  if (missing !== null) {
    const full = missing[1] === undefined ? path : keysOf(missing[1]);
    return {
      message: full.length > 0 ? `${full.at(-1)} is required.` : 'A required property is missing.',
      path: full,
      isMissing: true,
      ...(resource ? { resource } : {})
    };
  }
  const badType = /^Invalid resource type `"([^"]*)"`/.exec(text);
  if (badType !== null) {
    return {
      message: `${badType[1]} isn't a resource type.`,
      path: [...path, 'type'],
      ...(resource ? { resource } : {})
    };
  }
  const unknownKey = /^Unknown propert(?:y|ies): `([^`]+)`/.exec(text);
  if (unknownKey !== null) {
    return {
      message: `${unknownKey[1]} isn't a valid property here.`,
      path: [...path, unknownKey[1]!],
      ...(resource ? { resource } : {})
    };
  }
  // "Invalid value `"no"` at `.resources.db.properties.deletionProtection`", or with the path in front.
  const badValue = /^Invalid value `(.+?)`(?: at `([^`]+)`)?/.exec(text);
  const where = badValue?.[2] === undefined ? path : keysOf(badValue[2]);
  const name = where.findLast((key) => !/^\d+$/.test(key));
  if (badValue !== null && name !== undefined) {
    return {
      message: badValue[1]!.length > 40 ? `${name} has an invalid value.` : `${name} can't be ${badValue[1]}.`,
      path: where,
      ...(resource ? { resource } : {})
    };
  }
  const of = resource ? { resource } : {};
  // `Expected `number`, received `string` ("5 GB")`, or with ` at `.resources.app.properties.memory`` deeper in.
  const badKind = /^Expected `([^`]+)`, received `([^`]+)`(?: \((.+)\)| at `([^`]+)`)$/.exec(text);
  if (badKind !== null) {
    return badKind[3] === undefined
      ? {
          message: `This value must be of type ${badKind[1]}, not ${badKind[2]}.`,
          path: keysOf(badKind[4]!),
          ...of
        }
      : { message: `${badKind[3]} must be of type ${badKind[1]}, not ${badKind[2]}.`, path, ...of };
  }
  const nestedKey = /^Unknown propert(?:y|ies) `([^`]+)`.* at `([^`]+)`$/.exec(text);
  if (nestedKey !== null) {
    return {
      message: `${nestedKey[1]} isn't a valid property here.`,
      path: [...keysOf(nestedKey[2]!), nestedKey[1]!],
      ...of
    };
  }
  const badScript = /^Invalid script type `([^`]+)`/.exec(text);
  if (badScript !== null) return { message: `${badScript[1]} isn't a script type.`, path: [...path, 'type'], ...of };
  const nestedType = /^Invalid type `([^`]+)`(?: at `([^`]+)`)?$/.exec(text);
  if (nestedType !== null) {
    return {
      message: `${nestedType[1]} isn't a valid type here.`,
      path: [...(nestedType[2] === undefined ? path : keysOf(nestedType[2])), 'type'],
      ...of
    };
  }
  const invalid = /^Invalid configuration at `([^`]+)`$/.exec(text);
  if (invalid !== null) return { message: "This part of the file isn't valid.", path: keysOf(invalid[1]!), ...of };
  return { message: plain(text), path, ...of };
};

const sentence = (error: string): Located => {
  const noResource =
    /^Referenced resource with name `([^`]+)` could not be resolved in the config \(referenced from `([^`]+)`\)/.exec(
      error
    );
  if (noResource !== null) {
    return {
      message: `There's no resource named ${noResource[1]}.`,
      token: noResource[1]!,
      resource: noResource[2]!.split('.')[0]!
    };
  }
  const noParam = /^Cannot resolve resource `([^`]+)` referenced by `\$ResourceParam`/.exec(error);
  if (noParam !== null) return { message: `There's no resource named ${noParam[1]}.`, token: `'${noParam[1]}'` };
  const noDirective = /^Unknown directive `([^`]+)`/.exec(error);
  if (noDirective !== null) {
    return { message: `$${noDirective[1]} isn't a Stacktape directive.`, token: `$${noDirective[1]}(` };
  }
  const named = /`([^`]+)`/.exec(error)?.[1];
  return {
    message: plain(
      error
        .split('\n')
        .filter((line) => line.trim() !== '')
        .join(' ')
    ),
    ...(named === undefined ? {} : { token: named })
  };
};

/** The problems a failed compile names, from the message it fails with. */
const problemsIn = (error: string): Located[] => {
  const lines = error.split('\n');
  const found: Located[] = [];
  let resource: string | undefined;
  for (const line of lines) {
    const header = /^(Resource|Script) `([^`]+)` is invalid:$/.exec(line.trim());
    if (header !== null) {
      resource = header[2];
      continue;
    }
    const entry = /^• (?:Line \d+, )?`([^`]*)`: (.+)$/.exec(line.trim());
    if (entry !== null) {
      const path = keysOf(entry[1]!);
      found.push(humanise(entry[2]!, resource, resource === undefined ? path : ['resources', resource, ...path]));
      continue;
    }
    const hint = /^Hint: (.+)$/.exec(line.trim());
    const last = found.at(-1);
    // The list of every type there is: the editor suggests them.
    const help = hint === null ? '' : plain(hint[1]!.replace(/\s*Valid types:.*$/, ''));
    if (help !== '' && last !== undefined) last.hint = help;
  }
  return found.length === 0 ? [sentence(error.trim())] : found;
};

/** The line a path is written on in YAML, or the deepest part of it the file has. */
export const lineInYaml = (yaml: string, path: readonly string[]): number | undefined => {
  const lines = new LineCounter();
  const document = parseDocument(yaml, { lineCounter: lines });
  let node: unknown = document.contents;
  let offset: number | undefined;
  for (const key of path) {
    if (!isCollection(node)) break;
    if (isMap(node)) {
      const pair = node.items.find((item) => isScalar(item.key) && String(item.key.value) === key);
      if (pair === undefined) break;
      offset = isScalar(pair.key) ? pair.key.range?.[0] : offset;
      node = pair.value;
    } else if (isSeq(node)) {
      const entry = node.items[Number(key)] as { range?: [number, number, number] } | undefined;
      if (entry === undefined) break;
      offset = entry.range?.[0] ?? offset;
      node = entry;
    }
  }
  return offset === undefined ? undefined : lines.linePos(offset).line;
};

const lineOfToken = (text: string, token: string, from = 1): number | undefined => {
  const lines = text.split('\n');
  const index = lines.findIndex((line, position) => position >= from - 1 && line.includes(token));
  return index === -1 ? undefined : index + 1;
};

/** How many single-letter changes turn one word into the other. */
const changesBetween = (left: string, right: string): number => {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (const [row, letter] of Array.from(left).entries()) {
    const current = [row + 1];
    for (let column = 1; column <= right.length; column += 1) {
      const replaced = previous[column - 1]! + (letter === right[column - 1] ? 0 : 1);
      current.push(Math.min(current[column - 1]! + 1, previous[column]! + 1, replaced));
    }
    previous = current;
  }
  return previous[right.length]!;
};

/** The key written where `path` should be, when one beside it is that name misspelled. */
const misspelled = (yaml: string, path: readonly string[]): string | undefined => {
  let parent: unknown;
  try {
    parent = parseYaml(yaml);
  } catch {
    return undefined;
  }
  for (const key of path.slice(0, -1)) parent = (parent as Record<string, unknown> | null | undefined)?.[key];
  if (typeof parent !== 'object' || parent === null) return undefined;
  const name = path.at(-1)!;
  return Object.keys(parent).find(
    (key) => changesBetween(key.toLowerCase(), name.toLowerCase()) <= Math.min(2, Math.floor(name.length / 3))
  );
};

/** An edited file: its text in YAML or TypeScript, and the configuration it defines. */
type Edited = { yaml: string; typescript?: string };

const lineFinder = async (edit: Edited): Promise<(path: readonly string[]) => number | undefined> => {
  if (edit.typescript === undefined) return (path) => lineInYaml(edit.yaml, path);
  const typescript = await readTypescriptConfig(edit.typescript);
  return (path) => lineInTypescript(typescript, path);
};

const YAML_ERRORS: ReadonlyArray<[RegExp, string]> = [
  [/end with a \]/, "An opening [ isn't closed."],
  [/end with a \}/, "An opening { isn't closed."],
  [/^Missing closing ['"]/, "A quote isn't closed."],
  [
    /^(Implicit map keys need to be followed|Implicit keys need to be on a single line)/,
    'A colon is missing after a key.'
  ],
  [
    /^(All (mapping|sequence) items must start|Nested mappings are not allowed)/,
    "Indentation doesn't line up. Check nearby lines too."
  ],
  [/^Map keys must be unique/, 'This key appears twice here. Remove one.'],
  [/^Tabs are not allowed/, "YAML doesn't allow tabs. Use spaces to indent."]
];

/** What the YAML parser says, without the words of the YAML specification where there are plain ones. */
export const plainYamlError = (message: string): string =>
  YAML_ERRORS.find(([pattern]) => pattern.test(message))?.[1] ?? message;

/** A file that compiles and deploys nothing. */
export const nothingToDeploy = async (edit: Edited): Promise<ConfigProblem> => {
  const line = (await lineFinder(edit))(['resources']);
  return { message: 'The file has no resources. Add at least one to deploy.', ...(line === undefined ? {} : { line }) };
};

/** What a compile says is wrong with an edited file, each with the line of the file it is about. */
export const configProblems = async (error: string, edit: Edited): Promise<ConfigProblem[]> => {
  const text = edit.typescript ?? edit.yaml;
  const lineOf = await lineFinder(edit);
  return problemsIn(error).map((problem) => {
    const written =
      problem.isMissing === true && problem.path !== undefined ? misspelled(edit.yaml, problem.path) : undefined;
    const { message, hint, path, token, resource } =
      written === undefined
        ? problem
        : {
            ...problem,
            message: `${written} isn't a valid property here.`,
            hint: `Did you mean ${problem.path!.at(-1)}?`,
            path: [...problem.path!.slice(0, -1), written]
          };
    const start = resource === undefined ? undefined : lineOf(['resources', resource]);
    const line =
      (path === undefined || path.length === 0 ? undefined : lineOf(path)) ??
      (token === undefined ? undefined : lineOfToken(text, token, start)) ??
      start;
    return { message, ...(hint === undefined ? {} : { hint }), ...(line === undefined ? {} : { line }) };
  });
};
