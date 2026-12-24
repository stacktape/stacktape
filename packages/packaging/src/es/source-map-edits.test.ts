import { decode, encode } from '@jridgewell/sourcemap-codec';
import { describe, expect, test } from 'bun:test';
import { withoutDependencyMappings } from './source-map-edits';

describe('withoutDependencyMappings', () => {
  test("keeps the project's mappings and ends each of their ranges where a dependency starts", () => {
    const map = withoutDependencyMappings({
      version: 3,
      sources: ['src/handler.ts', 'node_modules/client/index.js'],
      names: ['client', 'handler'],
      mappings: encode([
        [
          [0, 0, 4, 2, 1],
          [20, 1, 7, 0, 0],
          [30, 1, 8, 0],
          [40, 0, 9, 0]
        ],
        [[5, 1, 8, 0]],
        [[5, 1, 9, 0]],
        [[0, 0, 12, 1]]
      ])
    });

    expect(map.names).toEqual(['handler']);
    expect(decode(map.mappings)).toEqual([
      [[0, 0, 4, 2, 0], [20], [40, 0, 9, 0]],
      // Node looks up a position in the lines above too, so the range left open on the first line ends here.
      [[0]],
      [],
      [[0, 0, 12, 1]]
    ]);
  });
});
