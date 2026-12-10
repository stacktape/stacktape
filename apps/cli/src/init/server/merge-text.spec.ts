import { describe, expect, it } from 'bun:test';
import { changedLines, mergeText } from './merge-text';

const base = 'a\nb\nc\nd\n';

describe('mergeText', () => {
  it('makes a change to a text edited elsewhere', () => {
    expect(mergeText({ base, next: 'a\nb\nc\nd\ne\n', edited: '# mine\na\nB\nc\nd\n' })).toBe(
      '# mine\na\nB\nc\nd\ne\n'
    );
    expect(mergeText({ base, next: 'a\nc\nd\n', edited: 'a\nb\nc\nD\n' })).toBe('a\nc\nD\n');
  });

  it('keeps both additions at one place, the edit first', () => {
    expect(mergeText({ base, next: 'a\nb\nours\nc\nd\n', edited: 'a\nb\nmine\nc\nd\n' })).toBe(
      'a\nb\nmine\nours\nc\nd\n'
    );
  });

  it('makes a change that the edit already has once', () => {
    expect(mergeText({ base, next: 'a\nB\nc\nd\n', edited: 'a\nB\nc\nd\n' })).toBe('a\nB\nc\nd\n');
  });

  it('refuses when both changed the same line', () => {
    expect(mergeText({ base, next: 'a\nB\nc\nd\n', edited: 'a\nbb\nc\nd\n' })).toBeUndefined();
    expect(mergeText({ base, next: 'a\nd\n', edited: 'a\nb\nC\nd\n' })).toBeUndefined();
  });
});

describe('changedLines', () => {
  it('says what stood where and what stands there now, at the new file’s lines', () => {
    expect(changedLines(base, 'a\nx\ny\nc\nD\n')).toEqual([
      { line: 2, removed: ['b'], added: ['x', 'y'] },
      { line: 5, removed: ['d'], added: ['D'] }
    ]);
    expect(changedLines(base, base)).toEqual([]);
  });
});
