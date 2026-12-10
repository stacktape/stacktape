import { describe, expect, it } from 'bun:test';
import { isOverdue, scanActivity, scanTime } from './scan-activity';

describe('what the agent is doing', () => {
  it('names the file it reads, and says that of an environment file it gets the names only', () => {
    expect(scanActivity('read_file lib/db.ts')).toEqual({ text: 'is reading', subject: 'lib/db.ts' });
    expect(scanActivity('read_file api/.env.local')).toEqual({
      text: 'is reading only the names in',
      subject: 'api/.env.local'
    });
  });
});

describe('how long it takes', () => {
  it('keeps the promise in sight, and says when it is broken', () => {
    expect(scanTime(5, true)).toBe('0:05 of about 1 min');
    expect(scanTime(60, true)).toBe('1:00 of about 1 min');
    expect(scanTime(72, true)).toBe('1:12, longer than usual');
    expect([isOverdue(60), isOverdue(61)]).toEqual([false, true]);
  });

  it('promises nothing for a read without an agent', () => {
    expect(scanTime(3, false)).toBe('0:03');
  });
});
