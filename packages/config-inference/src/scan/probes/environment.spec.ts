/**
 * The environment probe's hosting claim: which file speaks for where the data lives.
 *
 * The property under protection is the "never replace a live external database" guarantee. It
 * triggers off `currentlyHostedOn`, and `currentlyHostedOn` comes from environment files that can
 * disagree: the laptop's `.env` says localhost while `.env.production` says Supabase. Whichever
 * claim wins decides whether composition provisions a brand-new database next to a live one.
 */

import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'bun:test';
import { assembleCandidateFacts, createProbeContext } from '../assemble';
import { environmentProbe } from './environment';

let root: string;

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

const makeRepo = async (files: Record<string, string>): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), 'stp-env-probe-'));
  await Promise.all(
    Object.entries(files).map(async ([path, contents]) => {
      const absolute = join(directory, path);
      await mkdir(join(absolute, '..'), { recursive: true });
      await writeFile(absolute, contents, 'utf8');
    })
  );
  return directory;
};

describe('the environment probe hosting claim', () => {
  it('uses the real assignment and cites its location even with spaces, comments and multiline values', async () => {
    root = await makeRepo({
      '.env': [
        'CERT = "first',
        'DATABASE_URL=mysql://localhost/inside',
        'last"',
        'export DATABASE_URL = "postgresql+asyncpg://db.neon.tech/app" # app',
        'REDIS_HOST = cache.upstash.io:6379 # cache'
      ].join('\n')
    });
    const output = await environmentProbe.run(createProbeContext(root, ['.env']));
    expect(output.dependencies).toMatchObject([
      { kind: 'postgres', currentlyHostedOn: 'neon', evidence: [{ line: 4, quote: 'DATABASE_URL =' }] },
      { kind: 'redis', currentlyHostedOn: 'upstash', evidence: [{ line: 5, quote: 'REDIS_HOST =' }] }
    ]);
    expect(JSON.stringify(output)).not.toMatch(/neon\.tech|upstash\.io|inside/);
  });

  it('uses real settings over examples in the same folder and never treats sample endpoints as live', async () => {
    root = await makeRepo({
      '.env.production.example': 'DATABASE_URL=postgres://db.neon.tech/app\nCACHE_STORE=file',
      '.env.production': 'DATABASE_URL=jdbc:mysql://localhost/app\nCACHE_STORE=redis # enabled',
      'other/example.env': 'DATABASE_URL=postgres://db.neon.tech/other'
    });
    const output = await environmentProbe.run(
      createProbeContext(root, ['.env.production.example', '.env.production', 'other/example.env'])
    );
    expect(output.dependencies?.find((dep) => dep.kind === 'mysql')?.addressedBy).toEqual(['DATABASE_URL']);
    const pg = output.dependencies?.find((dep) => dep.kind === 'postgres');
    expect(pg?.evidence.map((item) => item.file)).toEqual(['other/example.env']);
    expect(pg?.currentlyHostedOn).toBeUndefined();
    expect(output.preferredDependencyKinds).toContain('redis');
    expect(output.disabledDependencyKinds).toBeUndefined();
  });

  it('recognizes split database settings with a driver selector and a managed hostname', async () => {
    root = await makeRepo({ '.env': 'DB_HOST=db.supabase.co\nDB_CONNECTION=pgsql\nDB_PORT=5432' });
    const { facts } = await assembleCandidateFacts({ root, probes: [environmentProbe] });
    expect(facts.dependencies).toMatchObject([
      { kind: 'postgres', currentlyHostedOn: 'supabase', addressedBy: ['DB_HOST', 'DB_PORT'] }
    ]);
  });

  it('does not provision an alternative driver listed only in a framework example', async () => {
    root = await makeRepo({ '.env.example': 'DB_CONNECTION=pgsql\nDB_HOST=localhost\nDB_PORT=5432' });
    const output = await environmentProbe.run(createProbeContext(root, ['.env.example']));
    expect(output.dependencies).toEqual([]);
    expect(output.preferredDependencyKinds).toBeUndefined();
  });

  it('lets a managed provider beat the laptop, whichever file is read first', async () => {
    root = await makeRepo({
      // `.env` sorts (and is usually listed) before `.env.production`. First-wins here would
      // record `local` and quietly bypass the live-database protection.
      '.env': 'DATABASE_URL=postgres://localhost:5432/dev\n',
      '.env.production': 'DATABASE_URL=postgres://db.abcdefgh.supabase.co:5432/postgres\n'
    });

    const { facts } = await assembleCandidateFacts({
      root,
      probes: [environmentProbe]
    });
    const database = facts.dependencies.find((entry) => entry.kind === 'postgres');

    expect(database?.currentlyHostedOn).toBe('supabase');
  });

  it('keeps the managed provider when a later file names localhost', async () => {
    root = await makeRepo({
      '.env': 'DATABASE_URL=postgres://db.abcdefgh.supabase.co:5432/postgres\n',
      '.env.development': 'DATABASE_URL=postgres://localhost:5432/dev\n'
    });

    const { facts } = await assembleCandidateFacts({
      root,
      probes: [environmentProbe]
    });
    const database = facts.dependencies.find((entry) => entry.kind === 'postgres');

    expect(database?.currentlyHostedOn).toBe('supabase');
  });

  it('uses template values to identify dependencies without claiming their example resources are live', async () => {
    root = await makeRepo({
      '.env.example': [
        'DATABASE_URL=postgres://db.abcdefgh.supabase.co:5432/postgres',
        'SQS_QUEUE_URL=https://sqs.us-east-1.amazonaws.com/123456789012/example-queue'
      ].join('\n')
    });

    const output = await environmentProbe.run(createProbeContext(root, ['.env.example']));
    const database = output.dependencies?.find((entry) => entry.kind === 'postgres');
    const queue = output.dependencies?.find((entry) => entry.kind === 'queue');

    expect(database).toMatchObject({
      kind: 'postgres',
      addressedBy: ['DATABASE_URL']
    });
    expect(queue).toMatchObject({
      kind: 'queue',
      addressedBy: ['SQS_QUEUE_URL']
    });
    expect(database?.currentlyHostedOn).toBeUndefined();
    expect(database?.hostingEvidence).toBeUndefined();
    expect(queue?.currentlyHostedOn).toBeUndefined();
    expect(queue?.hostingEvidence).toBeUndefined();
  });

  it('keeps broker protocols distinct instead of translating RabbitMQ or NATS into SQS', async () => {
    root = await makeRepo({
      '.env.example': ['RABBITMQ_URL=amqp://rabbitmq:5672/orders', 'NATS_URL=nats://nats:4222'].join('\n')
    });

    const output = await environmentProbe.run(createProbeContext(root, ['.env.example']));

    expect(output.dependencies?.map((entry) => entry.kind).toSorted()).toEqual(['amqp', 'nats']);
    expect(output.dependencies?.some((entry) => entry.kind === 'queue')).toBe(false);
  });
});
