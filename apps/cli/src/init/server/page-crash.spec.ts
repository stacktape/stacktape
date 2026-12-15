import { describe, expect, test } from 'bun:test';
import { parsePageCrash } from './page-crash';

const page = 'http://127.0.0.1:41233/assets/index.js';

describe('a crash the wizard page reports', () => {
  test('keeps the type, the screen and the places in our bundle, outermost call first', () => {
    expect(
      parsePageCrash({
        name: 'TypeError',
        message: "Cannot read properties of undefined (reading 'orders-api')",
        stack: `TypeError: Cannot read properties of undefined (reading 'orders-api')\n    at ReviewList (${page}:9:120)\n    at ${page}:4:2`,
        screen: 'review',
        stopped: true
      })
    ).toEqual({
      type: 'TypeError',
      message: "Cannot read properties of undefined (reading 'orders-api')",
      frames: [
        { functionName: '<anonymous>', file: 'assets/index.js', line: 4, column: 2 },
        { functionName: 'ReviewList', file: 'assets/index.js', line: 9, column: 120 }
      ],
      screen: 'review',
      stopped: true
    });
  });

  test('reads the stacks of Firefox and Safari', () => {
    const crash = parsePageCrash({ name: 'TypeError', stack: `ReviewList@${page}:9:120\n@${page}:4:2\n` });
    expect(crash?.frames.map(({ functionName, line }) => [functionName, line])).toEqual([
      ['<anonymous>', 4],
      ['ReviewList', 9]
    ]);
  });

  test('drops names that can be the user’s, and shapes it does not know', () => {
    const crash = parsePageCrash({
      name: 'orders-api failed',
      stack: `Error\n    at Object.render [as orders-api] (${page}:1:2)\n    at file:///home/jane/orders/index.js:1:2`,
      screen: '/home/jane/orders'
    });
    expect(crash).toMatchObject({ type: 'Error', screen: 'unknown', stopped: false, message: '' });
    expect(crash?.frames).toEqual([{ functionName: 'Object.render', file: 'assets/index.js', line: 1, column: 2 }]);
  });

  test('a crash of something else in the browser, or no crash at all, is not one of ours', () => {
    expect(parsePageCrash({ name: 'Error', stack: 'Error\n    at x (chrome-extension://abc/content.js:1:2)' })).toBe(
      undefined
    );
    for (const body of [undefined, null, 'text', 5, {}, { stack: 5 }]) expect(parsePageCrash(body)).toBe(undefined);
  });
});
