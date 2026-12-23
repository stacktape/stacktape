import type { BunPlugin } from 'bun';
import { brotliCompressSync, constants, gunzipSync } from 'node:zlib';

const replaceOnce = (source: string, text: string, replacement: string) => {
  if (source.split(text).length !== 2) {
    throw new Error('The CDK service-spec loader changed; review its embedded database path before releasing.');
  }
  return source.replace(text, replacement);
};

/** Embeds the CloudFormation resource database, recompressed: 1.6 MB with brotli, 2.5 MB with CDK's gzip. */
export const createCloudFormationSpecBuildPlugin = (): BunPlugin => ({
  name: 'stacktape-cloudformation-spec',
  setup(build) {
    build.onLoad(
      { filter: /[\\/]node_modules[\\/]@aws-cdk[\\/]aws-service-spec[\\/]lib[\\/]index\.js$/ },
      async ({ path }) => {
        const source = replaceOnce(
          replaceOnce(
            await Bun.file(path).text(),
            "const DB_PATH = path.join(__dirname, '..', DB_COMPRESSED);",
            'const DB_PATH = stacktapeServiceSpecDatabasePath;'
          ),
          '.gunzipSync)(',
          '.brotliDecompressSync)('
        );
        // CDK reads this file lazily when comparing templates. A computed __dirname path points at the build
        // machine in compiled executables; a static file import embeds the same bytes for both fs loading paths.
        return {
          contents: `import stacktapeServiceSpecDatabasePath from '../db.json.gz' with { type: 'file' };\n${source}`,
          loader: 'js'
        };
      }
    );
    build.onLoad(
      { filter: /[\\/]node_modules[\\/]@aws-cdk[\\/]aws-service-spec[\\/]db\.json\.gz$/ },
      async ({ path }) => {
        const database = gunzipSync(await Bun.file(path).bytes());
        const contents = brotliCompressSync(database, {
          params: {
            [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
            [constants.BROTLI_PARAM_LGWIN]: constants.BROTLI_MAX_WINDOW_BITS,
            [constants.BROTLI_PARAM_SIZE_HINT]: database.length
          }
        });
        return { contents, loader: 'file' };
      }
    );
  }
});
