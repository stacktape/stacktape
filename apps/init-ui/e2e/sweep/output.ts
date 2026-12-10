import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const SIZES = ['desktop', 'narrow', 'phone'] as const;
export type Size = (typeof SIZES)[number];

/** One step at one size, as the run leaves it for `teardown.ts` to number. */
export type RawStep = {
  run: string;
  journey: string;
  flow: string;
  /** The flow's place in the journey, then the step's place in the flow. */
  order: [number, number];
  slug: string;
  title: string;
  note: string;
  scenario: unknown;
  size: Size;
  pictures: string[];
  text: string;
  problem?: string;
};

/** One step of a journey's `index.json`. */
export type IndexedStep = {
  number: number;
  slug: string;
  title: string;
  note: string;
  flow: string;
  scenario: unknown;
  sizes: Size[];
  files: Partial<Record<Size, string[]>>;
  text: Partial<Record<Size, string>>;
  problem?: string;
};

const DEFAULT_OUT = join(homedir(), '.local/share/stacktape-init-review/sweep/shots');
export const outRoot = process.env.SWEEP_OUT ?? DEFAULT_OUT;
export const journeyDirectory = (journey: string) => join(outRoot, journey);
export const rawDirectory = (journey: string) => join(journeyDirectory(journey), '.raw');

export const slugOf = (title: string) =>
  title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-|-$/g, '')
    .slice(0, 70);

export const onlySlugs =
  process.env.SWEEP_ONLY === undefined || process.env.SWEEP_ONLY === ''
    ? undefined
    : new Set(process.env.SWEEP_ONLY.split(',').map((slug) => slug.trim().replace(/^\d{3}-/, '')));

export const readIndex = (journey: string, root = outRoot): IndexedStep[] => {
  const path = join(root, journey, 'index.json');
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as { steps: IndexedStep[] }).steps : [];
};

/** Which flows hold these steps, by an earlier run's index; undefined (run every flow) when one is not known. */
export const knownFlowsOf = (journey: string, slugs: ReadonlySet<string>): Set<string> | undefined => {
  const steps = [...readIndex(journey), ...readIndex(journey, DEFAULT_OUT)];
  const flows = steps.filter((step) => slugs.has(step.slug)).map((step) => step.flow);
  return steps.length === 0 ? undefined : new Set(flows);
};
