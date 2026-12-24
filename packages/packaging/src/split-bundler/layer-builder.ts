import type { LayerArtifact, SplitBundleResult } from './types';
import { join } from 'node:path';
import { emptyDir, ensureDir, outputJSON } from 'fs-extra';
import { LAYER_CHUNKS_PATH } from './chunk-rewriter';
import { getArchiveLayoutDigest, listArchiveEntries } from '../artifact/archive-entries';
import { getArchiveInventoryChecksum, mergeHashes } from '../artifact/hashing';
import { getFolderSizeBytes } from '../fs/files';
import { writeSourceMapBundle } from '../es/packaged-source-map';
import { writeJavaScript } from '../es/source-map-edits';

/**
 * Writes the layers a split build assigned its chunks to, each with its chunks under `nodejs/chunks/`. The functions'
 * packages already import those chunks from the layer mount and do not contain them.
 */
export const createLayerArtifacts = async ({
  split: { chunks, layerAssignment },
  layerBasePath,
  keepSourceMapsInPackage = false
}: {
  /** The build, made with `assignLayers`. */
  split: Pick<SplitBundleResult, 'chunks' | 'layerAssignment'>;
  /** Base path for layer directories (e.g., /build/layers/) */
  layerBasePath: string;
  /** Leave the chunks' maps in the layer instead of a bundle beside it (`writeSourceMapBundle`). */
  keepSourceMapsInPackage?: boolean;
}): Promise<{
  /** Layer artifacts with paths and content hashes */
  layerArtifacts: LayerArtifact[];
}> => {
  const layerArtifacts = await Promise.all(
    layerAssignment.layers.map(async (layer) => {
      const layerDir = join(layerBasePath, `layer-${layer.layerNumber}`);
      const layerChunksDir = join(layerDir, 'nodejs', 'chunks');
      // Layer numbers are stable across rebuilds while content hashes are not. Clear the prior publishable tree so a
      // changed chunk graph cannot leave obsolete bytes in the next layer ZIP or content digest.
      await emptyDir(layerDir);
      await ensureDir(layerChunksDir);

      const layerChunks = layer.chunks.map((name) => {
        const chunk = chunks.get(name);
        if (!chunk) throw new Error(`Layer ${layer.layerNumber} names a chunk the build did not produce: ${name}.`);
        return { name, ...chunk };
      });
      const [sourceMapBundle] = await Promise.all([
        keepSourceMapsInPackage
          ? undefined
          : writeSourceMapBundle(
              layerDir,
              layerChunks.flatMap(({ name, sourceMap }) =>
                sourceMap === undefined ? [] : [[`${LAYER_CHUNKS_PATH}${name}`, sourceMap]]
              )
            ),
        ...layerChunks.map(({ name, code, sourceMap }) =>
          writeJavaScript(join(layerChunksDir, name), {
            code,
            sourceMap: keepSourceMapsInPackage ? sourceMap : undefined
          })
        ),
        // Create package.json for ESM support in layer
        outputJSON(join(layerDir, 'nodejs', 'package.json'), { type: 'module' })
      ]);

      // Hash and measure the final publishable tree: rewritten code, package metadata and any maps kept inside.
      const [{ entries }, sizeBytes] = await Promise.all([
        listArchiveEntries({ sourcePath: layerDir }),
        getFolderSizeBytes(layerDir)
      ]);
      const directoryChecksum = await getArchiveInventoryChecksum(entries);

      return {
        layerNumber: layer.layerNumber,
        layerPath: layerDir,
        chunks: layer.chunks,
        sizeBytes,
        // The layer's S3 key is built from this hash, so it carries the archive layout too: a layer zipped under
        // older rules gets a new key instead of being reused.
        contentHash: mergeHashes(
          directoryChecksum,
          getArchiveLayoutDigest(entries),
          // Maps kept outside the layer are part of its identity, so a map-only change publishes a new layer.
          ...(sourceMapBundle ? [`source-maps:${sourceMapBundle.sha256}`] : [])
        ).slice(0, 12),
        ...(sourceMapBundle && { sourceMapsPath: sourceMapBundle.path })
      };
    })
  );

  return { layerArtifacts };
};
