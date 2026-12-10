import { describe, expect, it } from 'bun:test';
import { gapsToList, notesHeading, plainNote } from './gaps';

describe('gapsToList', () => {
  const render = [{ tool: 'render' }];

  it('drops only the generic note the platform alert already makes', () => {
    const gaps = [
      { subject: 'render', message: 'This project has Render config. If your app is already running there…' },
      {
        subject: 'render',
        message:
          "Stacktape couldn't find the start command for render. Set its start command in your config before you deploy."
      },
      { subject: 'api.RMQ_URL', message: 'Set the rmq_url secret because Stacktape doesn’t create…' }
    ];
    expect(gapsToList(gaps, render).map((gap) => gap.message)).toEqual([gaps[1]!.message, gaps[2]!.message]);
  });

  it('keeps a specific instruction attached to a tool', () => {
    const gaps = [{ subject: 'cloudflare-workers', message: 'This project uses Cloudflare Workers runtime APIs…' }];
    expect(gapsToList(gaps, [{ tool: 'cloudflare-workers' }])).toEqual(gaps);
  });
});

describe('notes said as what they mean for the deploy', () => {
  it.each([
    [
      {
        subject: 'backend.internalHealthCheck',
        message:
          "backend will run without a health check on AWS. Your deployment files check backend with curl -f http://localhost:8000/health/ for a Dockerfile Stacktape doesn't use. Before you deploy, add an internalHealthCheck its image can run, or package it from that Dockerfile."
      },
      '`backend` will run without a health check on AWS',
      'deployment files'
    ],
    [
      {
        subject: 'compose.yml:networks.traefik-public',
        message:
          "`external` on `networks.traefik-public` in compose.yml won't apply on AWS. Add the equivalent setting to your config before you deploy if your app needs it."
      },
      "The `traefik-public` network from compose.yml won't be created",
      'compose.yml'
    ],
    [
      {
        subject: 'compose.yml:services',
        message:
          "`adminer` from compose.yml won't be deployed. Add it to your config before you deploy if your app needs it on AWS."
      },
      "`adminer` from compose.yml won't be deployed",
      'compose.yml'
    ],
    [
      {
        subject: 'compose.yml:services',
        message:
          "`adminer` and `mailcatcher` from compose.yml won't be deployed. Add them to your config before you deploy if your app needs them on AWS."
      },
      "`adminer` and `mailcatcher` from compose.yml won't be deployed",
      'compose.yml'
    ],
    [
      {
        subject: 'serverless.yml:functions.api',
        message:
          "`reservedConcurrency` on `functions.api` in serverless.yml won't apply on AWS: it would run with different limits, ordering, or concurrency than configured. Add the equivalent setting to your config before you deploy if your app needs it."
      },
      "`reservedConcurrency` on `functions.api` in serverless.yml won't apply on AWS",
      'serverless.yml'
    ],
    [
      {
        subject: 'template.yaml:Gateway',
        message:
          "`Gateway` from template.yaml won't be deployed because Stacktape couldn't convert `Auth.ResourcePolicy`: without it, the route would accept requests your original file blocks. Add it to your config with an equivalent setting before you deploy if you need it."
      },
      "`Gateway` from template.yaml won't be deployed",
      'template.yaml'
    ]
  ])('%#', (gap, title, file) => {
    const note = plainNote(gap);
    expect(note.title).toBe(title);
    expect(note.file).toBe(file);
    expect(note.body).not.toContain('before you deploy');
  });

  it('keeps any other note whole, split after its first sentence', () => {
    const message =
      'SQLite on the attached disk needs its default journal mode. If your code turns on WAL, turn it off: during a deploy the new copy starts before the old one stops.';
    expect(plainNote({ subject: 'localDatabase.journal', message })).toEqual({
      key: 'localDatabase.journal',
      title: 'SQLite on the attached disk needs its default journal mode.',
      body: 'If your code turns on WAL, turn it off: during a deploy the new copy starts before the old one stops.'
    });
  });

  it('names the file when every note is about it', () => {
    const notes = [
      { key: 'a', title: '', body: '', file: 'deployment files' },
      { key: 'b', title: '', body: '', file: 'compose.yml' },
      { key: 'c', title: '', body: '', file: 'compose.yml' }
    ];
    expect(notesHeading(notes)).toBe('3 notes about compose.yml');
    expect(notesHeading([...notes, { key: 'd', title: '', body: '' }])).toBe('4 notes from the analysis');
    expect(notesHeading([{ key: 'e', title: '', body: '' }])).toBe('1 note from the analysis');
  });
});
