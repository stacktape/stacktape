import { describe, expect, it } from 'bun:test';
import { mergeText } from './merge-text';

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
