import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decode } from 'html-entities';
import ts from 'typescript';

const appRoot = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
if (args.length > 0 && (args.length !== 2 || args[0] !== '--out-dir' || !args[1])) {
  throw new Error('Usage: validate-built-examples.ts [--out-dir <built-site-directory>]');
}
const output = resolve(appRoot, args[1] ?? 'dist');
const walk = async (directory: string): Promise<string[]> => {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) =>
      entry.isDirectory() ? await walk(join(directory, entry.name)) : [join(directory, entry.name)]
    )
  );
  return files.flat().toSorted();
};

const samples = new Map<string, { code: string; label: string }>();
const checkedPages = new Set<string>();
// Sequential reads keep the built corpus bounded without retaining every page in memory.
/* eslint-disable no-await-in-loop */
for (const file of (await walk(output)).filter((path) => path.endsWith('.html'))) {
  const html = await readFile(file, 'utf8');
  let sample = 0;
  // Validate exactly the full source readers copy, including hidden lines and inactive tabs.
  for (const [panel] of html.matchAll(/<div\b[^>]*\bdata-language="[^"]+"[^>]*>/g)) {
    const exampleKind = panel.match(/\bdata-config-example="([^"]*)"/)?.[1];
    assert(
      exampleKind === undefined || exampleKind === 'complete' || exampleKind === 'fragment',
      `${file}: invalid configExample metadata`
    );
    if (!panel.includes('data-language="typescript"')) continue;
    if (exampleKind === 'fragment' || (exampleKind !== 'complete' && !panel.includes('data-intellisense="true"')))
      continue;
    const raw = panel.match(/\bdata-code="([^"]*)"/)?.[1];
    assert(raw, `${file}: missing complete config source`);
    const code = decode(raw);
    sample += 1;
    const page = relative(output, file).replace(/\\/g, '/');
    checkedPages.add(page);
    // TypeScript asks its host for files with `/` separators on every host; the virtual samples are keyed the same way.
    samples.set(join(appRoot, 'scripts', '__config_samples__', `sample${samples.size}.ts`).replace(/\\/g, '/'), {
      code,
      label: `${page} complete config ${sample}`
    });
  }
}
/* eslint-enable no-await-in-loop */
for (const page of ['index.html', 'resources/compute/lambda-function/index.html']) {
  assert(checkedPages.has(page), `${page}: the build must expose complete config examples`);
}
// Configs execute in Node. Compile all virtual samples against the actual declarations served by this build.
const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
  noEmit: true,
  types: ['node'],
  typeRoots: [join(appRoot, 'node_modules', '@types')],
  paths: { stacktape: [join(output, 'stacktape', 'index.d.ts')], 'stacktape/*': [join(output, 'stacktape', '*')] }
};
const host = ts.createCompilerHost(options);
const originalGetSourceFile = host.getSourceFile.bind(host);
const originalReadFile = host.readFile.bind(host);
const originalFileExists = host.fileExists.bind(host);
const sampleFor = (filename: string) => samples.get(filename.replace(/\\/g, '/'));
host.getSourceFile = (filename, languageVersion, onError, shouldCreateNewSourceFile) => {
  const sample = sampleFor(filename);
  return sample
    ? ts.createSourceFile(filename, sample.code, languageVersion, true)
    : originalGetSourceFile(filename, languageVersion, onError, shouldCreateNewSourceFile);
};
host.readFile = (filename) => sampleFor(filename)?.code ?? originalReadFile(filename);
host.fileExists = (filename) => sampleFor(filename) !== undefined || originalFileExists(filename);
const diagnostics = ts.getPreEmitDiagnostics(ts.createProgram([...samples.keys()], options, host));
const errors = diagnostics.map((diagnostic) => {
  const sample = diagnostic.file ? sampleFor(diagnostic.file.fileName) : undefined;
  return `${sample?.label ?? diagnostic.file?.fileName ?? 'compiler'}: TS${diagnostic.code} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`;
});
if (errors.length)
  throw new Error(
    `Invalid built config examples (${errors.length} errors in ${samples.size} configs):\n${errors.join('\n')}`
  );
console.info(
  `[example-validation] ${samples.size} complete configs on ${checkedPages.size} pages type-check against the served Stacktape declarations.`
);
