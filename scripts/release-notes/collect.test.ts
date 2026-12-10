import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseChanges, parseReleaseNote } from './collect.ts';

test('reads the pull request number from a squash-merge subject', () => {
  const [first, second] = parseChanges(
    'abc123\t2026-12-03\tRemove unattended database autoResize (#642)\ndef456\t2026-12-02\tFix a typo'
  );
  assert.deepEqual(first, {
    date: '2026-12-03',
    pullRequest: 642,
    sha: 'abc123',
    subject: 'Remove unattended database autoResize (#642)'
  });
  assert.equal(second?.pullRequest, undefined);
});

test('reads the release note under its heading and stops at the next heading', () => {
  const body = [
    '## Problem',
    'Staging runs all night.',
    '## Release note',
    '<!-- One sentence for users, or `none`. -->',
    'A stage can now sleep outside',
    'the hours you set.',
    '## Verification',
    'Ran the tests.'
  ].join('\n');
  assert.equal(parseReleaseNote(body), 'A stage can now sleep outside the hours you set.');
});

test('treats a missing, empty or "none" release note as no note', () => {
  assert.equal(parseReleaseNote('## Problem\nNothing for users.'), undefined);
  assert.equal(parseReleaseNote('## Release note\n<!-- hint -->\n\n## Verification\nok'), undefined);
  assert.equal(parseReleaseNote('## Release note\nNone.\n'), undefined);
});
