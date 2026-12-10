import { isCollection, isMap, isScalar, isSeq, LineCounter, parseDocument } from 'yaml';
import { lineInTypescript, readTypescriptConfig } from './typescript-edit';

/** Something in an edited configuration that a deploy would refuse. */
export type ConfigProblem = {
  message: string;
  /** How to put it right, when the compile knows. */
  hint?: string;
  /** The line of the edited text it is on, from 1. Absent when no line can be told. */
  line?: number;
};

type Located = { message: string; hint?: string; path?: string[]; token?: string; resource?: string };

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
    return { message: `${full.at(-1) ?? 'A property'} is missing.`, path: full, ...(resource ? { resource } : {}) };
  }
  const badType = /^Invalid resource type `"([^"]*)"`/.exec(text);
  if (badType !== null) {
    return {
      message: `${badType[1]} is not a resource type.`,
      path: [...path, 'type'],
      ...(resource ? { resource } : {})
    };
  }
  const unknownKey = /^Unknown propert(?:y|ies): `([^`]+)`/.exec(text);
  if (unknownKey !== null) {
    return {
      message: `${unknownKey[1]} is not a property Stacktape knows.`,
      path: [...path, unknownKey[1]!],
      ...(resource ? { resource } : {})
    };
  }
  return { message: plain(text), path, ...(resource ? { resource } : {}) };
};

const sentence = (error: string): Located => {
  const noResource =
    /^Referenced resource with name `([^`]+)` could not be resolved in the config \(referenced from `([^`]+)`\)/.exec(
      error
    );
  if (noResource !== null) {
    return {
      message: `There is no resource called ${noResource[1]}.`,
      token: noResource[1]!,
      resource: noResource[2]!.split('.')[0]!
    };
  }
  const noParam = /^Cannot resolve resource `([^`]+)` referenced by `\$ResourceParam`/.exec(error);
  if (noParam !== null) return { message: `There is no resource called ${noParam[1]}.`, token: `'${noParam[1]}'` };
  const noDirective = /^Unknown directive `([^`]+)`/.exec(error);
  if (noDirective !== null) {
    return { message: `$${noDirective[1]} is not a directive Stacktape knows.`, token: `$${noDirective[1]}(` };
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
    if (hint !== null && last !== undefined) last.hint = plain(hint[1]!);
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

/** An edited file: its text in YAML or TypeScript, and the configuration it defines. */
type Edited = { yaml: string; typescript?: string };

const lineFinder = async (edit: Edited): Promise<(path: readonly string[]) => number | undefined> => {
  if (edit.typescript === undefined) return (path) => lineInYaml(edit.yaml, path);
  const typescript = await readTypescriptConfig(edit.typescript);
  return (path) => lineInTypescript(typescript, path);
};

/** A file that compiles and deploys nothing. */
export const nothingToDeploy = async (edit: Edited): Promise<ConfigProblem> => {
  const line = (await lineFinder(edit))(['resources']);
  return { message: 'There are no resources to deploy.', ...(line === undefined ? {} : { line }) };
};

/** What a compile says is wrong with an edited file, each with the line of the file it is about. */
export const configProblems = async (error: string, edit: Edited): Promise<ConfigProblem[]> => {
  const text = edit.typescript ?? edit.yaml;
  const lineOf = await lineFinder(edit);
  return problemsIn(error).map(({ message, hint, path, token, resource }) => {
    const start = resource === undefined ? undefined : lineOf(['resources', resource]);
    const line =
      (path === undefined || path.length === 0 ? undefined : lineOf(path)) ??
      (token === undefined ? undefined : lineOfToken(text, token, start)) ??
      start;
    return { message, ...(hint === undefined ? {} : { hint }), ...(line === undefined ? {} : { line }) };
  });
};
