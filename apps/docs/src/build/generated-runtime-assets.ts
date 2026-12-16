import { copyFile, mkdir, readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AstroIntegration } from 'astro';
import { twoslashFiles } from './twoslash-types.ts';
import { CLI_LLM_DOCS_DIR, generatorHint, LLM_DISCOVERY_FILES } from './cli-generated-inputs.ts';

// Serve the same declarations used to render hovers and the CLI's unmodified LLM corpus.
type Asset = { route: string; sourcePath: string };

const requireNonEmpty = async (sourcePath: string, turboTask: string) => {
  const info = await stat(sourcePath).catch(() => undefined);
  if (!info?.isFile() || info.size === 0) {
    throw new Error(`Missing or empty generated input ${sourcePath}. ${generatorHint(turboTask)}`);
  }
};

const collectAssets = async (): Promise<Asset[]> => {
  const declarations = twoslashFiles();
  const discovery = LLM_DISCOVERY_FILES.map((name) => ({
    route: `/${name}`,
    sourcePath: join(CLI_LLM_DOCS_DIR, name)
  }));

  await Promise.all([
    ...declarations.map((asset) => requireNonEmpty(asset.sourcePath, 'generate:monaco')),
    ...discovery.map((asset) => requireNonEmpty(asset.sourcePath, 'generate'))
  ]);

  return [...declarations, ...discovery];
};

export const generatedRuntimeAssets = (): AstroIntegration => ({
  name: 'stacktape-generated-runtime-assets',
  hooks: {
    'astro:config:setup': ({ updateConfig }) => {
      updateConfig({
        vite: {
          plugins: [
            {
              name: 'stacktape-generated-runtime-assets-dev',
              apply: 'serve',
              async configureServer(server) {
                const byRoute = new Map((await collectAssets()).map((asset) => [asset.route, asset.sourcePath]));
                server.middlewares.use((request, response, next) => {
                  const sourcePath = byRoute.get((request.url ?? '').split('?')[0]);
                  if (!sourcePath) {
                    next();
                    return;
                  }
                  void (async () => {
                    try {
                      const contents = await readFile(sourcePath);
                      response.setHeader('content-type', 'text/plain; charset=utf-8');
                      response.end(contents);
                    } catch (error) {
                      next(error);
                    }
                  })();
                });
              }
            }
          ]
        }
      });
    },
    'astro:build:done': async ({ dir, logger }) => {
      const assets = await collectAssets();
      const targets = assets.map((asset) => ({
        sourcePath: asset.sourcePath,
        targetPath: fileURLToPath(new URL(`.${asset.route}`, dir))
      }));

      await Promise.all(
        [...new Set(targets.map((target) => dirname(target.targetPath)))].map((directory) =>
          mkdir(directory, { recursive: true })
        )
      );
      await Promise.all(targets.map((target) => copyFile(target.sourcePath, target.targetPath)));

      logger.info(`Copied ${assets.length} generated runtime assets into the built output.`);
    }
  }
});
