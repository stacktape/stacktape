import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { knownLibFilesForCompilerOptions } from '@typescript/vfs';
import ts from 'typescript';
import { CLI_STACKTAPE_DECLARATIONS_DIR, generatorHint } from './cli-generated-inputs.ts';

export const TWOSLASH_COMPILER_OPTIONS: ts.CompilerOptions = {
  lib: ['esnext', 'dom'],
  // Stated rather than inherited from a TypeScript default: this is what makes `import ... from
  // 'stacktape'` search `/node_modules` and honour the package's `exports` subpaths.
  moduleResolution: ts.ModuleResolutionKind.Bundler
};

// One list for both the published assets and Twoslash. VFS roots the project at /index.ts.
const PACKAGE_ROOT = '/node_modules/stacktape';

export const twoslashFiles = () => {
  const declarations = ['index.d.ts', 'types.d.ts', 'plain.d.ts', 'cloudformation.d.ts'].map((name) => ({
    route: `/stacktape/${name}`,
    sourcePath: join(CLI_STACKTAPE_DECLARATIONS_DIR, name),
    virtualPath: `${PACKAGE_ROOT}/${name}`
  }));
  const libDir = dirname(createRequire(import.meta.url).resolve('typescript'));
  // @typescript/vfs includes candidates that aren't shipped by every TypeScript release.
  const libs = [...new Set(knownLibFilesForCompilerOptions(TWOSLASH_COMPILER_OPTIONS, ts))]
    .toSorted()
    .map((name) => ({ route: `/ts-lib/${name}`, sourcePath: join(libDir, name), virtualPath: `/${name}` }))
    .filter(({ sourcePath }) => existsSync(sourcePath));
  if (!libs.length) throw new Error(`No TypeScript standard library declarations found in ${libDir}.`);
  return [...declarations, ...libs];
};

export const loadTwoslashFsMap = async () => {
  const fsMap = new Map<string, string>();
  await Promise.all(
    twoslashFiles().map(async ({ sourcePath, virtualPath }) => {
      const source = await readFile(sourcePath, 'utf8').catch(() => '');
      if (!source)
        throw new Error(`Missing or empty generated input ${sourcePath}. ${generatorHint('generate:monaco')}`);
      fsMap.set(virtualPath, source);
    })
  );

  fsMap.set(
    `${PACKAGE_ROOT}/package.json`,
    JSON.stringify({
      name: 'stacktape',
      version: '0.0.0-docs',
      types: './index.d.ts',
      exports: {
        '.': './index.d.ts',
        './types': './types.d.ts',
        './plain': './plain.d.ts',
        './cloudformation': './cloudformation.d.ts'
      }
    })
  );

  return fsMap;
};
