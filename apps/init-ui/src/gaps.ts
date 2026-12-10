/**
 * Which "before you deploy" notes to list.
 *
 * Composition adds a generic note per existing deployment tool ("This project has Render deployment config…"), and the
 * Review step already says the same in its alert about that platform. Only those generic notes are dropped: a tool can
 * also carry a specific instruction (Cloudflare Workers bindings, unconnected Pulumi handlers), and a service can share
 * a tool's name.
 */
export const gapsToList = <Gap extends { subject: string; message: string }>(
  gaps: readonly Gap[],
  existingDeployments: ReadonlyArray<{ tool: string }>
): Gap[] =>
  gaps.filter(
    (gap) =>
      !(
        existingDeployments.some((deployment) => deployment.tool === gap.subject) &&
        gap.message.startsWith('This project has ')
      )
  );

/**
 * A note before the first deploy, said as what it means for the deploy: a title that states the consequence, and a
 * body with the evidence and the fix. Backticked names in either are set as code.
 */
export type PlainNote = {
  key: string;
  title: string;
  body: string;
  /** The deployment file the note is about, when it names one; `deployment files` when it only says "your files". */
  file?: string | undefined;
};

const sentenceCase = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** "`adminer`" or "`a`, `b` and `c`": whether it reads as one thing or several. */
const isPlural = (quotedList: string) => /`[^`]+`(?:, | and )`/.test(quotedList);

/**
 * The composition's gap messages, which are written for completeness, reworded to lead with what happens on AWS. Each
 * known shape is matched on its exact wording; anything else keeps its own words, split into a first sentence and the
 * rest, and is never cut short.
 */
export const plainNote = (gap: { subject: string; message: string }, configPath = 'stacktape.yml'): PlainNote => {
  const { subject, message } = gap;
  const health =
    /^(\S+) will run without a health check on AWS\. Your deployment files check .+? with (.+) for a Dockerfile Stacktape doesn't use\./.exec(
      message
    );
  if (health !== null) {
    const [, name, command] = health;
    return {
      key: subject,
      file: 'deployment files',
      title: `\`${name}\` will run without a health check on AWS`,
      body: `Your deployment files run \`${command}\` in a container from your Dockerfile image. Stacktape builds \`${name}\` another way, so that command may not be in the image. Set \`internalHealthCheck\` under \`${name}\` in ${configPath} to add a health check.`
    };
  }
  const notImported = /^(`.+`) from (\S+) won't be deployed\. Add (?:it|them) to your config/.exec(message);
  if (notImported !== null) {
    const [, keys, file] = notImported;
    const plural = isPlural(keys!);
    const them = plural ? 'them' : 'it';
    return {
      key: subject,
      file,
      title: `${keys} from ${file} won't be deployed`,
      body: `${file} defines ${them}, but ${configPath} doesn't. Add ${them} to ${configPath} if your app needs ${them} on AWS.`
    };
  }
  const notCarried = /^(`.+`) on `([^`]+)` in (\S+) won't apply on AWS(?:: (.+?))?\. Add /.exec(message);
  if (notCarried !== null) {
    const [, keys, object, file, consequence] = notCarried;
    const network = /^networks\.(.+)$/.exec(object!)?.[1];
    if (network !== undefined && keys === '`external`') {
      return {
        key: subject,
        file,
        title: `The \`${network}\` network from ${file} won't be created`,
        body: `${file} expects an external network. Stacktape connects services in this stack on its own. You can ignore this unless something outside this project uses that network.`
      };
    }
    return {
      key: subject,
      file,
      title: `${keys} on \`${object}\` in ${file} won't apply on AWS`,
      body: `${consequence === undefined ? '' : `${sentenceCase(consequence)}. `}Add the equivalent setting in ${configPath} if your app needs this.`
    };
  }
  const omitted =
    /^`([^`]+)` from (\S+) won't be deployed because Stacktape couldn't convert (.+?)(?:: (.+?))?\. Add it to your config/.exec(
      message
    );
  if (omitted !== null) {
    const [, object, file, keys, consequence] = omitted;
    return {
      key: subject,
      file,
      title: `\`${object}\` from ${file} won't be deployed`,
      body: `It uses ${keys}, which Stacktape couldn't convert${consequence === undefined ? '' : `: ${consequence}`}. If you need it on AWS, add it to ${configPath} with an equivalent setting.`
    };
  }
  const first = /^(.+?[.!?])(?:\s+(?=[A-Z`"])|$)/s.exec(message.trim());
  const title = (first?.[1] ?? message).trim();
  return { key: subject, title, body: message.trim().slice(title.length).trim() };
};

/** "3 notes about compose.yml" when they share one file, else "3 notes from the analysis". */
export const notesHeading = (notes: readonly PlainNote[]): string => {
  const count = `${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`;
  const files = new Set(notes.map((note) => note.file));
  files.delete('deployment files');
  const [file] = files;
  return files.size === 1 && file !== undefined && notes.every((note) => note.file !== undefined)
    ? `${count} about ${file}`
    : `${count} from the analysis`;
};
