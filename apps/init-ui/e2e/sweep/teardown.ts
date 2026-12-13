/**
 * Numbers the pictures of each journey this run touched and writes its `index.json` and `index.md`. A run takes its
 * pictures into `<journey>/.raw`; the numbered files beside it are links to those, made again every time.
 */

import { existsSync, linkSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  journeyDirectory,
  onlySlugs,
  outRoot,
  rawDirectory,
  readIndex,
  SIZES,
  type IndexedStep,
  type RawStep,
  type Size
} from './output';

const readJson = <T>(path: string) => JSON.parse(readFileSync(path, 'utf8')) as T;

const numberJourney = (journey: string, run: string) => {
  const raw = rawDirectory(journey);
  const names = readdirSync(raw);
  const ran = names
    .filter((name) => name.endsWith('.flow'))
    .map((name) => readJson<{ run: string; flow: string; size: Size }>(join(raw, name)))
    .filter((entry) => entry.run === run);
  if (ran.length === 0) return;
  const flows = readJson<string[]>(join(raw, 'flows.json'));

  const records: RawStep[] = [];
  for (const name of names.filter((entry) => entry.endsWith('.json') && entry !== 'flows.json')) {
    const record = readJson<RawStep>(join(raw, name));
    const wasRun = ran.some((entry) => entry.flow === record.flow && entry.size === record.size);
    const isStale = !flows.includes(record.flow) || (onlySlugs === undefined && wasRun && record.run !== run);
    const wasStopped = record.slug.startsWith('stopped-') && wasRun && record.run !== run;
    if (!isStale && !wasStopped) {
      records.push(record);
      continue;
    }
    for (const file of [...record.pictures, record.text, name]) rmSync(join(raw, file), { force: true });
  }

  const orderOf = (record: RawStep) => flows.indexOf(record.flow) * 1000 + record.order[1];
  const bySlug = new Map<string, RawStep[]>();
  for (const record of records.toSorted((a, b) => orderOf(a) - orderOf(b))) {
    bySlug.set(record.slug, [...(bySlug.get(record.slug) ?? []), record]);
  }
  const before = new Map(
    onlySlugs === undefined ? [] : readIndex(journey).map((step) => [step.slug, step.number] as const)
  );
  let next = Math.max(0, ...before.values());

  const directory = journeyDirectory(journey);
  for (const name of readdirSync(directory)) {
    if (/^\d{3}-.*\.(png|txt)$/.test(name)) rmSync(join(directory, name));
  }
  const steps: IndexedStep[] = [];
  for (const [slug, sized] of bySlug) {
    const number = before.get(slug) ?? (next += 1);
    const prefix = `${String(number).padStart(3, '0')}-`;
    const first = sized[0]!;
    const step: IndexedStep = {
      number,
      slug,
      title: first.title,
      note: first.note,
      flow: first.flow,
      scenario: first.scenario,
      sizes: [],
      files: {},
      text: {}
    };
    const problems: string[] = [];
    for (const size of SIZES) {
      const record = sized.find((entry) => entry.size === size);
      if (record === undefined) continue;
      step.sizes.push(size);
      step.files[size] = record.pictures.map((file) => `${prefix}${file}`);
      step.text[size] = `${prefix}${record.text}`;
      if (record.problem !== undefined) problems.push(`${size}: ${record.problem}`);
      for (const file of [...record.pictures, record.text]) linkSync(join(raw, file), join(directory, prefix + file));
    }
    if (problems.length > 0) step.problem = problems.join('\n');
    steps.push(step);
  }
  steps.sort((a, b) => a.number - b.number);
  writeFileSync(join(directory, 'index.json'), `${JSON.stringify({ journey, steps }, null, 2)}\n`);

  const problems = steps.filter((step) => step.problem !== undefined);
  const lines = [
    `# ${journey}`,
    '',
    `${steps.length} steps. Pictures per size: ${SIZES.map((size) => `${size} ${steps.reduce((sum, step) => sum + (step.files[size]?.length ?? 0), 0)}`).join(', ')}.`,
    ''
  ];
  if (problems.length > 0) {
    lines.push('## Problems', '');
    for (const step of problems) {
      lines.push(`- ${step.number} ${step.title}: ${step.problem!.replaceAll(/\s+/g, ' ').slice(0, 300)}`);
    }
    lines.push('');
  }
  let flow = '';
  for (const step of steps) {
    if (step.flow !== flow) {
      flow = step.flow;
      lines.push(`## ${flow}`, '', `World: \`${JSON.stringify(step.scenario)}\``, '');
    }
    lines.push(`### ${String(step.number).padStart(3, '0')} ${step.title}`, '', step.note, '');
    if (step.problem !== undefined) lines.push('**Not reached:** see Problems.', '');
    for (const size of step.sizes) {
      lines.push(`${size}: ${step.files[size]!.map((file) => `![${file}](${file})`).join(' ')}`, '');
    }
  }
  writeFileSync(join(directory, 'index.md'), `${lines.join('\n')}\n`);
  console.log(`${journey}: ${steps.length} steps, ${problems.length} with a problem, in ${directory}`);
};

export default function teardown() {
  const run = process.env.SWEEP_RUN ?? '';
  if (!existsSync(outRoot)) return;
  for (const journey of readdirSync(outRoot)) {
    if (existsSync(join(rawDirectory(journey), 'flows.json'))) numberJourney(journey, run);
  }
}
