import { describe, expect, test } from 'bun:test';
import { renderErrorToString } from './errors';
import { stripAnsi, terminalWrapWidth, visibleWidth, wrapLine } from './text';

const identity = (_color: string, text: string) => text;
const red = (_color: string, text: string) => `\x1b[31m${text}\x1b[39m`;

describe('native terminal width formatting', () => {
  test('ignores ANSI and OSC control sequences and measures emoji graphemes as terminal cells', () => {
    expect(visibleWidth('\x1b[31m👨‍👩‍👧\x1b[0m')).toBe(2);
    expect(visibleWidth('\x1b]8;;https://stacktape.com\x07Stacktape\x1b]8;;\x07')).toBe(9);
  });

  test('wraps wide Unicode words by terminal width rather than UTF-16 length', () => {
    expect(wrapLine('ab 你好 cd', 4, 0)).toEqual(['ab', '你好', 'cd']);
  });
});

describe('wrapLine', () => {
  // The sleep tip of the cost estimate, which a 110-column terminal cut in the middle of `$15` and `tip`.
  const tip =
    'Tip: dev runs all day. If it slept outside Mon-Fri 08:00-19:00 UTC, its fixed cost would be about $15/mo instead of $31/mo. See https://docs.stacktape.com/managing-costs/sleeping-stages/. To hide this tip, set `stackConfig.sleep: false`.';

  test('breaks at spaces, never inside a word, and keeps every line within the width', () => {
    const lines = wrapLine(`  ${tip}`, 109);
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(109);
    expect(lines.join(' ').replace(/\s+/g, ' ').trim()).toBe(tip);
    expect(lines.some((line) => line.includes('$15/mo'))).toBe(true);
    expect(lines.some((line) => line.endsWith('this') || line.includes('this tip'))).toBe(true);
  });

  test('lines continuation lines up under the text after the indentation and a marker', () => {
    expect(wrapLine('✓ Loading AWS credentials — loaded for account 123456789012', 30)).toEqual([
      '✓ Loading AWS credentials —',
      '  loaded for account',
      '  123456789012'
    ]);
    expect(wrapLine('  → No function or service was changed.', 24)).toEqual([
      '  → No function or',
      '    service was changed.'
    ]);
    expect(wrapLine('[x] Release command failed badly', 20)).toEqual(['[x] Release command', '    failed badly']);
    // A letter is not a marker: an ordinary sentence wraps to its own indentation.
    expect(wrapLine('A migration failed to apply here', 20)).toEqual(['A migration failed', 'to apply here']);
    expect(wrapLine('i Deploy history, costs and alerts', 20, 2)).toEqual(['i Deploy history,', '  costs and alerts']);
  });

  test('never splits a URL: a word longer than the line gets a line of its own', () => {
    const url = 'https://abcdefghijklmnopqrstuvwxyz234567.lambda-url.eu-west-1.on.aws';
    expect(wrapLine(`  api URL: ${url} (public)`, 40)).toEqual(['  api URL:', `  ${url}`, '  (public)']);
    expect(wrapLine(url, 20)).toEqual([url]);
  });

  test('keeps a command on one line, so it can be copied', () => {
    const command = `  stacktape container exec --resource-name api --command 'sh -c "tar -czf - -C /data ."' > api.tar.gz`;
    expect(wrapLine(command, 40)).toEqual([command]);
  });

  test('keeps colors and links, and measures them as zero width', () => {
    const link = '\x1b]8;;https://stacktape.com\x07stacktape.com\x1b]8;;\x07';
    const lines = wrapLine(`\x1b[32m✓\x1b[39m Open ${link} to see the stage now`, 24);
    expect(lines.map(stripAnsi)).toEqual(['✓ Open stacktape.com to', '  see the stage now']);
    expect(lines[0]).toContain(link);
  });

  test('returns the line unchanged when it fits, at the exact width, or without a width', () => {
    expect(wrapLine('exactly ten', 11)).toEqual(['exactly ten']);
    expect(wrapLine('one two three', 12)).toEqual(['one two', 'three']);
    expect(wrapLine(tip, undefined)).toEqual([tip]);
    expect(wrapLine('', 10)).toEqual(['']);
  });

  test('keeps runs of spaces inside a line and drops them only at a break', () => {
    expect(wrapLine('  db:    $15/mo    fixed', 15)).toEqual(['  db:    $15/mo', '  fixed']);
  });

  test('a hanging indent never takes more than half the line', () => {
    expect(wrapLine('            → one two three four', 20)).toEqual([
      '            → one',
      '          two three',
      '          four'
    ]);
  });
});

describe('terminalWrapWidth', () => {
  test('is one column less than a terminal, and undefined for pipes, CI and agents', () => {
    expect(terminalWrapWidth({ isTTY: true, columns: 110 })).toBe(109);
    expect(terminalWrapWidth({ isTTY: true, columns: 10 })).toBe(20);
    expect(terminalWrapWidth({ isTTY: false, columns: 110 })).toBeUndefined();
    expect(terminalWrapWidth({ isTTY: true })).toBeUndefined();
    expect(terminalWrapWidth({})).toBeUndefined();
  });
});

describe('renderErrorToString', () => {
  const error = {
    errorType: 'RELEASE_COMMAND',
    message: 'api: The release command failed with exit code 1 after it printed the lines above this message.',
    hints: ['No function or service was changed. Fix the problem and deploy again.'],
    isExpected: true
  };

  test('names a failed release command and wraps the message and hints to a terminal', () => {
    const lines = renderErrorToString(error, red, (text) => text, 40)
      .split('\n')
      .map(stripAnsi);
    expect(lines).toContain('[x] Release Command Error');
    expect(lines).toContain('  → No function or service was changed.');
    expect(lines).toContain('    Fix the problem and deploy again.');
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(40);
  });

  test('leaves the message and hints unwrapped without a terminal', () => {
    const rendered = renderErrorToString(error, identity, (text) => text);
    expect(rendered).toContain(error.message);
    expect(rendered).toContain(`  → ${error.hints[0]}`);
  });
});
