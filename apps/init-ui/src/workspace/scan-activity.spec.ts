import { describe, expect, it } from 'bun:test';
import { clockTime, isEnvironmentFile, isOverdue, scanActivity } from './scan-activity';

describe('what the agent is doing', () => {
  it('names the file it reads, and says that of an environment file it gets the names only', () => {
    expect(scanActivity('read_file lib/db.ts')).toEqual({ text: 'is reading', subject: 'lib/db.ts' });
    expect(scanActivity('read_file api/.env.local')).toEqual({
      text: 'is reading only names in',
      subject: 'api/.env.local'
    });
  });
});

describe('environment files', () => {
  it('knows environment files, whose values the analysis never gets', () => {
    for (const path of ['.env', 'api/.env.local', '.env.example', 'prod.env', '.envrc']) {
      expect(isEnvironmentFile(path)).toBe(true);
    }
    for (const path of ['src/env.ts', 'environment.yml', '.env/readme.md']) expect(isEnvironmentFile(path)).toBe(false);
  });
});

describe('how long it takes', () => {
  it('is overdue once it takes longer than Start promised', () => {
    expect([isOverdue(60), isOverdue(61)]).toEqual([false, true]);
    expect([clockTime(5), clockTime(72)]).toEqual(['0:05', '1:12']);
  });
});
