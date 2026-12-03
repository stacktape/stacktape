/**
 * A stage-scoped edit (`ConfigEdit.stageScoped`) written as TypeScript that changes the finding's stage only. The CLI's
 * `stacktape cost` and the Console's Savings page both show it, so a pasted snippet never changes another stage.
 *
 * The expression reads `stage`, the parameter of the documented `defineConfig(({ stage }) => …)` callback. Other stages
 * keep the value the finding's stage has now, which is the config's value when the stages share it. A rule lists every
 * way the config can say what it saw (`expect`), absent included when that means the default; the written value is the
 * one other stages keep, and an option the stage only ever leaves out stays out (`undefined`).
 */
import type { ConfigEdit, ConfigValue, ConfigValueState } from './findings';

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

const quote = (text: string) => `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
const keyOf = (key: string) => (IDENTIFIER.test(key) ? key : quote(key));

/**
 * A config value as TypeScript source: `false`, `'db.t4g.micro'`, `{ awakeHours: { from: '08:00' } }`. With
 * `maxWidth`, an object or array longer than that on one line breaks onto lines indented from `indent` spaces.
 */
export const typescriptValue = (value: ConfigValue, { indent = 0, maxWidth = Infinity } = {}): string => {
  if (value === null) return 'null';
  if (typeof value === 'string') return quote(value);
  if (typeof value !== 'object') return String(value);
  const inline = Array.isArray(value)
    ? `[${value.map((item) => typescriptValue(item)).join(', ')}]`
    : Object.keys(value).length
      ? `{ ${Object.entries(value)
          .map(([key, child]) => `${keyOf(key)}: ${typescriptValue(child)}`)
          .join(', ')} }`
      : '{}';
  if (indent + inline.length <= maxWidth) return inline;
  const pad = ' '.repeat(indent + 2);
  const child = { indent: indent + 2, maxWidth };
  const items = Array.isArray(value)
    ? value.map((item) => `${pad}${typescriptValue(item, child)}`)
    : Object.entries(value).map(([key, item]) => `${pad}${keyOf(key)}: ${typescriptValue(item, child)}`);
  const [open, close] = Array.isArray(value) ? ['[', ']'] : ['{', '}'];
  return `${open}\n${items.join(',\n')}\n${' '.repeat(indent)}${close}`;
};

const stateValue = (state: ConfigValueState, options?: { indent?: number; maxWidth?: number }) =>
  state.state === 'absent' ? 'undefined' : typescriptValue(state.value, options);

/**
 * The value an edit sets on `stage` only, other stages keeping theirs: `stage === 'staging' ? false : true`, or
 * `stage === 'staging' ? { awakeHours: … } : undefined`.
 */
export const stageConditionValue = (
  edit: Pick<ConfigEdit, 'expect' | 'set'>,
  stage: string,
  options: { indent?: number; maxWidth?: number } = {}
) => {
  const current = edit.expect.find(({ state }) => state === 'present') ?? { state: 'absent' };
  const condition = `stage === ${quote(stage)}`;
  const inline = `${condition} ? ${stateValue(edit.set)} : ${stateValue(current)}`;
  const { indent = 0, maxWidth = Infinity } = options;
  if (indent + inline.length <= maxWidth) return inline;
  // Too long for one line: the condition, then each value on its own line, as Prettier writes a long ternary.
  // A value that breaks onto lines is indented from where it starts, after `? `.
  const pad = ' '.repeat(indent + 2);
  const branch = { indent: indent + 6, maxWidth };
  return `\n${pad}${condition}\n${pad}  ? ${stateValue(edit.set, branch)}\n${pad}  : ${stateValue(current, branch)}`;
};

/**
 * The comment after a stage condition. Its value for other stages is what the finding's stage has now, which differs
 * when the config already sets the option per stage: then other stages must keep what the config gives them.
 */
export const OTHER_STAGES_NOTE = 'other stages: keep the value your config gives them now';

/** The last part of an edit's path and its stage condition, as a line of a TypeScript config, with its comment. */
export const stageConditionLine = (edit: Pick<ConfigEdit, 'expect' | 'set' | 'path'>, stage: string) =>
  `${keyOf(String(edit.path.at(-1)))}: ${stageConditionValue(edit, stage)} // ${OTHER_STAGES_NOTE}`;

/** Where `stage` comes from, as a comment line above a snippet that uses it. */
export const STAGE_PARAMETER_NOTE = '`stage` is the parameter of defineConfig(({ stage }) => …)';
