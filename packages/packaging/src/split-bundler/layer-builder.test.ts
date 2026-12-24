import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getDirectoryChecksum } from '../artifact/hashing';
import { readSourceMapBundle } from '../es/packaged-source-map';
import { createLayerArtifacts } from './layer-builder';

const workspaces: string[] = [];

const createLayer = async (options: { keepSourceMapsInPackage?: boolean } = {}) => {
  const root = await mkdtemp(join(tmpdir(), 'stacktape-layer-builder-'));
  workspaces.push(root);
  const chunks = {
    'chunk-shared.js': {
      code: 'import "/opt/nodejs/chunks/chunk-dep.js";\nexport const shared = 1;\n',
      sourceMap: '{"version":3}'
    },
    'chunk-dep.js': { code: 'export const dep = 1;\n' },
    'chunk-local.js': { code: 'import "/opt/nodejs/chunks/chunk-shared.js";\nexport const local = 1;\n' }
  };
  const { layerArtifacts } = await createLayerArtifacts({
    split: {
      chunks: new Map(Object.entries(chunks)),
      layerAssignment: {
        layeredChunks: ['chunk-shared.js', 'chunk-dep.js'].map((chunkName) => ({ chunkName, layerNumber: 1 })),
        unLayeredChunks: [{ chunkName: 'chunk-local.js', layerNumber: 0 }],
        layers: [{ layerNumber: 1, chunks: ['chunk-shared.js', 'chunk-dep.js'], totalSizeBytes: 4242 }],
        totalBytesSaved: 4242
      }
    },
    layerBasePath: join(root, 'layers'),
    ...options
  });
  return layerArtifacts[0]!;
};

afterEach(async () => {
  await Promise.all(workspaces.map((dir) => rm(dir, { recursive: true, force: true })));
  workspaces.length = 0;
});

describe('createLayerArtifacts', () => {
  test('names a layer by a hash its pre-format ZIP never had, so that ZIP is not reused', async () => {
    const layer = await createLayer();
    // The hash, and so the S3 key, a layer had before Lambda archives had a format: its directory checksum alone.
    const previousFormula = (await getDirectoryChecksum({ absoluteDirectoryPath: layer.layerPath })).slice(0, 12);

    expect(layer.contentHash).not.toBe(previousFormula);
  });

  test('holds only its own chunks, with their maps beside the layer or, when asked, inside it', async () => {
    const files = (layerPath: string) => readdir(join(layerPath, 'nodejs', 'chunks')).then((names) => names.toSorted());
    const layer = await createLayer();
    expect(await files(layer.layerPath)).toEqual(['chunk-dep.js', 'chunk-shared.js']);
    expect(await readSourceMapBundle(layer.sourceMapsPath!)).toEqual({
      files: { '/opt/nodejs/chunks/chunk-shared.js': { version: 3 } }
    });

    const withMaps = await createLayer({ keepSourceMapsInPackage: true });
    expect(await files(withMaps.layerPath)).toEqual(['chunk-dep.js', 'chunk-shared.js', 'chunk-shared.js.map']);
    expect(withMaps.sourceMapsPath).toBeUndefined();
  });
});
