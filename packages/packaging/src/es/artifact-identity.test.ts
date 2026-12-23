import { describe, expect, test } from 'bun:test';
import { normalizeSplitBuildIdentity, projectRelativeSource, resolveBunOutputPath } from './artifact-identity';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

describe('artifact identity', () => {
  test('ambiguous input sets do not rename unrelated shared modules after a source edit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'stp-partial-stable-chunks-'));
    try {
      const build = async (label: string, value: string) => {
        const directory = join(root, label);
        await mkdir(directory);
        const sources = {
          'chunk-aaaaaaaa.js': `export const revision = "${value}";`,
          'chunk-bbbbbbbb.js': 'export const left = 1;',
          'chunk-cccccccc.js': 'export const right = 2;'
        };
        await Promise.all(Object.entries(sources).map(([name, code]) => writeFile(join(directory, name), code)));
        const { renames } = await normalizeSplitBuildIdentity({
          javascriptFiles: Object.keys(sources).map((name) => join(directory, name)),
          projectRoot: root,
          sourcesResolveFrom: directory,
          chunkNaming: 'input-set',
          chunkKeys: new Map([
            ['chunk-aaaaaaaa', 'src/service.ts'],
            ['chunk-bbbbbbbb', 'node_modules/dual/index.js'],
            ['chunk-cccccccc', 'node_modules/dual/index.js']
          ])
        });
        return renames;
      };
      const old = await build('old', 'old');
      const next = await build('next', 'new');
      expect(next.get('chunk-aaaaaaaa')).toBe(old.get('chunk-aaaaaaaa'));
      expect(new Set(next.values()).size).toBe(3);
      expect(await build('elsewhere', 'new')).toEqual(next);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a dependency edit gives its importer a new filename, and both generations coexist without conflicts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'stp-chunk-generations-'));
    try {
      const build = async (directory: string, revision: string) => {
        await mkdir(directory);
        const sources = {
          'chunk-aaaaaaaa.js': 'import { value } from "./chunk-bbbbbbbb.js"; export const result = () => value;',
          'chunk-bbbbbbbb.js': `export const value = "${revision}";`
        };
        await Promise.all(Object.entries(sources).map(([name, code]) => writeFile(join(directory, name), code)));
        const { files } = await normalizeSplitBuildIdentity({
          javascriptFiles: (directory.endsWith('elsewhere')
            ? Object.keys(sources).toReversed()
            : Object.keys(sources)
          ).map((name) => join(directory, name)),
          projectRoot: root,
          sourcesResolveFrom: directory,
          chunkKeys: new Map([
            ['chunk-aaaaaaaa', 'src/importer.ts'],
            ['chunk-bbbbbbbb', 'src/value.ts']
          ])
        });
        return [...files]
          .map(([path, { code }]) => [basename(path), code] as const)
          .toSorted(([left], [right]) => (left < right ? -1 : 1));
      };
      const first = await build(join(root, 'one'), 'old');
      const second = await build(join(root, 'two'), 'new');
      expect(second.filter(([name]) => first.some(([old]) => old === name))).toEqual([]);
      expect(await build(join(root, 'elsewhere'), 'new')).toEqual(second);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  test('unrelated content edits keep disjoint chunks stable, including graphs with cycles', async () => {
    const root = await mkdtemp(join(tmpdir(), 'stp-chunk-closures-'));
    try {
      const build = async (label: string, revision: string) => {
        const directory = join(root, label);
        await mkdir(directory);
        const sources = {
          'chunk-aaaaaaaa.js': 'import "./chunk-bbbbbbbb.js"; export const a = 1;',
          'chunk-bbbbbbbb.js': `import "./chunk-aaaaaaaa.js"; export const b = "${revision}";`,
          'chunk-cccccccc.js': 'export const independent = 3;'
        };
        await Promise.all(Object.entries(sources).map(([name, code]) => writeFile(join(directory, name), code)));
        const { renames } = await normalizeSplitBuildIdentity({
          javascriptFiles: Object.keys(sources).map((name) => join(directory, name)),
          projectRoot: root,
          sourcesResolveFrom: directory
        });
        return renames;
      };
      const old = await build('old', 'one');
      const next = await build('next', 'two');
      expect(next.get('chunk-aaaaaaaa')).not.toBe(old.get('chunk-aaaaaaaa'));
      expect(next.get('chunk-bbbbbbbb')).not.toBe(old.get('chunk-bbbbbbbb'));
      expect(next.get('chunk-cccccccc')).toBe(old.get('chunk-cccccccc'));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  test("a normalized name can replace another chunk's original name without mixing up their source maps", async () => {
    const root = await mkdtemp(join(tmpdir(), 'stacktape-chunk-rename-'));
    try {
      const first = 'chunk-aaaaaaaa';
      const normalize = (keys: Map<string, string>) =>
        normalizeSplitBuildIdentity({
          javascriptFiles: [...keys.keys()].map((name) => join(root, `${name}.js`)),
          projectRoot: root,
          sourcesResolveFrom: root,
          chunkNaming: 'input-set',
          chunkKeys: keys
        });
      await writeFile(join(root, `${first}.js`), 'export const value = 1;');
      const second = (await normalize(new Map([[first, 'one']]))).renames.get(first)!;
      const keys = new Map([
        [first, 'one'],
        [second, 'two']
      ]);
      await Promise.all(
        [...keys].map(async ([name, key]) => {
          await writeFile(join(root, `${name}.js`), `export const value = "${key}";\n//# debugId=aaaa`);
          await writeFile(
            join(root, `${name}.js.map`),
            JSON.stringify({
              file: `${name}.js`,
              sources: [`${key}.ts`],
              sourceRoot: 'src',
              debugId: 'aaaa'
            })
          );
        })
      );
      const { files, renames } = await normalize(keys);
      for (const [name, key] of keys) {
        const file = `${renames.get(name)}.js`;
        const { code, sourceMap } = files.get(join(root, file))!;
        expect(code).toContain(`value = "${key}"`);
        expect(sourceMap).toEqual({
          file,
          sources: [`src/${key}.ts`],
          debugId: expect.stringMatching(/^[0-9A-F]{32}$/)
        });
        expect(code).toContain(`//# debugId=${sourceMap!.debugId}`);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a source outside the project keeps its dependency tail or only its name', () => {
    expect(projectRelativeSource('/home/dev/app/src/x.ts', '/home/dev/app')).toBe('src/x.ts');
    expect(projectRelativeSource('/home/dev/app/node_modules/zod/index.js', '/home/dev/app')).toBe(
      'node_modules/zod/index.js'
    );
    expect(
      projectRelativeSource('/home/dev/.cache/pnpm/node_modules/.pnpm/zod/node_modules/zod/index.js', '/home/dev/app')
    ).toBe('node_modules/zod/index.js');
    expect(projectRelativeSource('/home/dev/elsewhere/helper.ts', '/home/dev/app')).toBe('external/helper.ts');
    expect(projectRelativeSource('C:\\Users\\dev\\app\\src\\x.ts', 'C:\\Users\\dev\\app')).toBe('src/x.ts');
  });

  test("Bun's output-relative paths resolve on both hosts, including Windows' other-drive climb", () => {
    expect(resolveBunOutputPath('/home/dev/app/out', '../src/a.ts')).toBe('/home/dev/app/src/a.ts');
    expect(resolveBunOutputPath('/home/dev/app/out', '../../../../home/dev/app/src/a.ts')).toBe(
      '/home/dev/app/src/a.ts'
    );
    // Bun on Windows, working directory on D: and the project on C: (the CI runner's layout), as Bun 1.5 and 1.4 write it.
    expect(resolveBunOutputPath('D:\\work\\out', 'C:/Users/dev/app/src/a.ts')).toBe('C:\\Users\\dev\\app\\src\\a.ts');
    expect(resolveBunOutputPath('D:\\work\\out', '../../C:/Users/dev/app/src/a.ts')).toBe(
      'C:\\Users\\dev\\app\\src\\a.ts'
    );
    expect(resolveBunOutputPath('C:\\Users\\dev\\app\\out', '../src/a.ts')).toBe('C:\\Users\\dev\\app\\src\\a.ts');
    expect(
      projectRelativeSource(
        resolveBunOutputPath('D:\\work\\out', '../../C:/Users/dev/app/src/a.ts'),
        'C:\\Users\\dev\\app'
      )
    ).toBe('src/a.ts');
  });
});
