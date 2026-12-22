/**
 * Where each resource on Review comes from: what it was found by, and for the ones that run the project's own code, how
 * that code is built. A few words of it stand beside the resource's name; the sentences and the cited line are in the
 * opened resource.
 *
 * Pure functions over the session state, so the words can be tested without a browser. Nothing here guesses: a resource
 * the analysis cites nothing for says nothing about where it was found.
 */

import type { WizardState } from '../session';

type Resource = { type: string; properties: Record<string, unknown> };
type Citation = { file: string; line: number; quote: string; field?: string };

/** "from `compose.yml`": quiet words, and the file or folder they end with. */
export type Phrase = { text: string; code?: string };

export type Origin = {
  /** Beside the resource's name. */
  short?: Phrase;
  /** Why it is there, in a sentence or two. */
  reason?: string;
  /** The line of the project that shows it. */
  citation?: { file: string; line: number; quote: string };
};

/** How a resource's own code gets onto AWS. `undefined` for a resource that runs none (a database, a bucket). */
export type Build = {
  /** Beside the resource's name. */
  short: Phrase;
  /** In the opened resource: words, with the files and commands in them between backticks. */
  about: string;
};

const CODE_FILE =
  /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|go|rb|php|java|kt|scala|rs|cs|fs|ex|exs|swift|dart|sql|prisma)$/i;
const DEPLOYMENT_FILE =
  /(?:^|\/)(?:(?:docker-)?compose[^/]*\.ya?ml|serverless[^/]*\.(?:ya?ml|ts|js|json)|template\.ya?ml|fly[^/]*\.toml|render\.ya?ml|railway[^/]*|app\.json|procfile[^/]*|sst\.config\.[^/]*|[^/]*\.tf)$/i;
const SETTINGS_FILE = /(?:^|\/)\.env[^/]*$/i;

/** The reader's own code says most, then a file that describes a deployment, then a package list, then `.env`. */
const weightOf = (file: string): number =>
  DEPLOYMENT_FILE.test(file) ? 1 : CODE_FILE.test(file) ? 0 : SETTINGS_FILE.test(file) ? 3 : 2;

const bestCitation = (evidence: readonly Citation[]): Citation | undefined =>
  evidence.toSorted((left, right) => weightOf(left.file) - weightOf(right.file))[0];

/** The last two parts of a long path. The whole one is in the opened resource. */
const shortFile = (file: string): string => {
  const parts = file.split('/');
  return file.length <= 32 || parts.length <= 2 ? file : `…/${parts.slice(-2).join('/')}`;
};

const foundIn = ({ file }: Citation): Phrase => ({
  text: DEPLOYMENT_FILE.test(file)
    ? 'from'
    : /\.(?:prisma|sql)$/i.test(file) || !CODE_FILE.test(file)
      ? 'found in'
      : 'used in',
  code: shortFile(file)
});

/** A quote of a line can stop at the value it leaves out (`POSTGRES_URL=`, `"build":`): without the loose end. */
const quoteOf = (quote: string): string =>
  quote
    .trim()
    .replaceAll(/\s+/g, ' ')
    .replace(/\s*[=:]$/, '');

const cited = (citation: Citation | undefined): Pick<Origin, 'citation'> =>
  citation === undefined || quoteOf(citation.quote) === ''
    ? {}
    : { citation: { file: citation.file, line: citation.line, quote: quoteOf(citation.quote) } };

const squash = (name: string) => name.toLowerCase().replaceAll(/[^a-z0-9]/g, '');

/** What shows best that a service is what it is: its framework, then the file it starts from, then any other line. */
const serviceCitation = (evidence: readonly Citation[], framework: string | undefined): Citation | undefined => {
  const word = framework?.toLowerCase().replace(/js$/, '');
  const weight = ({ quote, field }: Citation) =>
    word !== undefined && word !== '' && quote.toLowerCase().includes(word)
      ? 0
      : field === 'containerEntrypoint' || field === 'functionEntrypoint'
        ? 1
        : /^"(?:start|build)":$/.test(quote.trim())
          ? 3
          : 2;
  return evidence.toSorted((left, right) => weight(left) - weight(right))[0];
};

/** What Stacktape adds by itself for something else in the file. */
const ADDED: ReadonlySet<string> = new Set(['bastion', 'http-api-gateway']);

/**
 * Where a resource comes from. One the customer wrote into the file, or turned into another type, has no line of the
 * project behind it, and what the analysis said about the old one is not repeated for it.
 */
export const originOf = (state: WizardState, name: string, resource: Resource): Origin => {
  const provenance = state.composition?.provenance[name];
  const composed = state.composition?.resources[name];
  if (provenance === undefined || composed?.type !== resource.type) {
    return state.configEdit !== undefined && composed?.type !== resource.type
      ? { short: { text: 'added in your config' } }
      : {};
  }
  if (ADDED.has(resource.type)) return { short: { text: 'added by Stacktape' }, reason: provenance.reason };
  const services = state.facts?.services ?? [];
  const service = services.find((entry) => squash(entry.name) === squash(name));
  if (buildOf(resource) !== undefined) {
    const evidence = [...provenance.evidence, ...((service?.evidence ?? []) as Citation[])];
    return { reason: provenance.reason, ...cited(serviceCitation(evidence, service?.framework)) };
  }
  const best = bestCitation(provenance.evidence);
  return { reason: provenance.reason, ...(best === undefined ? {} : { short: foundIn(best) }), ...cited(best) };
};

// ── How its code is built ───────────────────────────────────────────────────────────────────────────────────────────

const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;

const propertiesOf = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value)) : {};

const isProjectRoot = (folder: string | undefined) => folder === undefined || /^(?:\.\/?)?$/.test(folder);
const asFolder = (folder: string) => `${folder.replace(/^\.\//, '').replace(/\/+$/, '')}/`;

const fromFolder = (folder: string | undefined): { short: Phrase; place: string } =>
  folder === undefined || isProjectRoot(folder)
    ? { short: { text: 'built from your code' }, place: 'your project folder' }
    : { short: { text: 'built from', code: shortFile(asFolder(folder)) }, place: `\`${asFolder(folder)}\`` };

const EVERY_DEPLOY = 'on every deploy';

/**
 * How the code of a resource is built, from the configuration as it is now. `undefined` for a resource that runs none,
 * and for a kind of packaging not known here: nothing is said rather than something that may be wrong.
 */
export const buildOf = ({ type, properties }: Resource): Build | undefined => {
  if (type === 'hosting-bucket') {
    const upload = textOf(properties.uploadDirectoryPath);
    const build = propertiesOf(properties.build);
    const command = textOf(build.command);
    if (upload === undefined) return undefined;
    if (command === undefined) {
      const { place } = fromFolder(upload);
      return {
        short: isProjectRoot(upload)
          ? { text: 'your files' }
          : { text: 'files from', code: shortFile(asFolder(upload)) },
        about: `Stacktape uploads the files in ${place} ${EVERY_DEPLOY}. There is nothing to build.`
      };
    }
    const { short, place } = fromFolder(textOf(build.workingDirectory));
    return {
      short,
      about: `Built automatically ${EVERY_DEPLOY}: Stacktape runs \`${command}\` in ${place} and uploads \`${asFolder(upload)}\`.`
    };
  }
  if (type.endsWith('-web')) {
    const { short, place } = fromFolder(textOf(properties.appDirectory));
    return { short, about: `Built from ${place} and uploaded automatically ${EVERY_DEPLOY}. No Dockerfile needed.` };
  }
  const packaging = propertiesOf(properties.packaging ?? propertiesOf(properties.container).packaging);
  const settings = propertiesOf(packaging.properties);
  const entry = textOf(settings.entryfilePath);
  switch (packaging.type) {
    case 'js-bundle':
      return entry === undefined
        ? undefined
        : {
            short: { text: 'built from', code: shortFile(entry.replace(/^\.\//, '')) },
            about: `Built from \`${entry}\` and uploaded automatically ${EVERY_DEPLOY}. No Dockerfile needed.`
          };
    case 'buildpack': {
      if (entry !== undefined) {
        return {
          short: { text: 'built from', code: shortFile(entry.replace(/^\.\//, '')) },
          about: `Built from \`${entry}\` and uploaded automatically ${EVERY_DEPLOY}. No Dockerfile needed.`
        };
      }
      const { short, place } = fromFolder(textOf(settings.sourceDirectoryPath));
      return {
        short,
        about: `Built from ${place} and uploaded automatically ${EVERY_DEPLOY}. No Dockerfile needed.`
      };
    }
    case 'dockerfile': {
      const context = textOf(settings.buildContextPath);
      const file = (textOf(settings.dockerfilePath) ?? 'Dockerfile').replace(/^\.\//, '');
      const path = context === undefined || isProjectRoot(context) ? file : `${asFolder(context)}${file}`;
      return {
        short: { text: 'built from', code: shortFile(path) },
        about: `Built with your \`${path}\` and uploaded automatically ${EVERY_DEPLOY}.`
      };
    }
    case 'prebuilt-image': {
      const image = textOf(settings.image);
      return image === undefined
        ? undefined
        : {
            short: { text: 'runs', code: image },
            about: `Runs \`${image}\` directly. There is nothing to build.`
          };
    }
    case 'custom-artifact': {
      const path = textOf(settings.packagePath);
      return path === undefined
        ? undefined
        : {
            short: { text: 'runs', code: shortFile(path.replace(/^\.\//, '')) },
            about: `Stacktape uploads \`${path}\` as it is ${EVERY_DEPLOY}. Build it before you deploy.`
          };
    }
    default:
      return undefined;
  }
};

/** The words beside a resource's name: how its code is built when it runs some, where it was found when it does not. */
export const shortOrigin = (state: WizardState, name: string, resource: Resource): Phrase | undefined =>
  buildOf(resource)?.short ?? originOf(state, name, resource).short;
