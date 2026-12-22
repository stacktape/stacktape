import { describe, expect, it } from 'bun:test';
import { buildTree, fitTree, importanceOf, moreLabel, rowOf, type TreeRow } from './file-tree';

/** Rows as an indented outline: `▾ lib`, `▸ docs`, `  main.go`, `  +3 more`. */
const outline = (rows: readonly TreeRow[]): string[] =>
  rows.map((row) => {
    const pad = '  '.repeat(row.depth);
    if (row.kind === 'directory') return `${pad}${row.open ? '▾' : '▸'} ${row.label}`;
    if (row.kind === 'file') return `${pad}${row.name}`;
    return `${pad}${moreLabel(row)}`;
  });

const fit = (paths: string[], budget: number) => outline(fitTree(buildTree(paths), { budget }));

describe('importance', () => {
  const cases: Array<[path: string, importance: number]> = [
    ['package.json', 2],
    ['backend/pyproject.toml', 2],
    ['requirements-dev.txt', 2],
    ['go.mod', 2],
    ['Dockerfile', 2],
    ['other/Dockerfile.dev', 2],
    ['docker-compose.yml', 2],
    ['compose.override.yaml', 2],
    ['.env.example', 2],
    ['fly.toml', 2],
    ['prisma/schema.prisma', 2],
    ['next.config.ts', 1],
    ['drizzle.config.ts', 1],
    ['backend/app/main.py', 1],
    ['cmd/app/main.go', 1],
    ['server/index.ts', 1],
    ['src/index.ts', 1],
    ['src/components/button/index.ts', 0],
    ['README.md', 0],
    ['pnpm-lock.yaml', 0],
    ['tsconfig.json', 0],
    ['lib/db/schema.ts', 0]
  ];
  for (const [path, importance] of cases) {
    it(`${path} is ${importance}`, () => expect(importanceOf(path)).toBe(importance));
  }
});

describe('fitting the tree', () => {
  it('lists files first, at most two a folder, then the folders, and last how many it left out', () => {
    expect(
      fit(['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'README.md', 'LICENSE', 'notes.txt', 'z.ts'], 40)
    ).toEqual(['README.md', 'z.ts', '▾ src', '  a.ts', '  b.ts', '  +2 more', '+2 more']);
  });

  it('shows the files that matter, and opens the folders it has room for', () => {
    expect(
      fit(
        [
          'package.json',
          'next.config.ts',
          '.env.example',
          'pnpm-lock.yaml',
          'README.md',
          'lib/db/drizzle.ts',
          'lib/db/queries.ts',
          'lib/db/schema.ts',
          'lib/db/seed.ts'
        ],
        40
      )
    ).toEqual([
      '.env.example',
      'next.config.ts',
      'package.json',
      '▾ lib/db',
      '  drizzle.ts',
      '  queries.ts',
      '  +2 more',
      '+2 more'
    ]);
  });

  it('never says "+1 more" when the file itself fits on that row', () => {
    expect(fit(['a.ts', 'b.ts', 'c.ts'], 40)).toEqual(['a.ts', 'b.ts', 'c.ts']);
  });

  it('draws a folder with one file as that file, its folder in the name', () => {
    expect(fit(['app/api/user/route.ts', 'app/api/team/route.ts', 'app/layout.tsx'], 40)).toEqual([
      '▾ app',
      '  layout.tsx',
      '  ▾ api',
      '    team/route.ts',
      '    user/route.ts'
    ]);
  });

  it('opens folded folders from the top while they fit, and leaves the rest folded with a count', () => {
    const paths = ['package.json', ...['a', 'b', 'c', 'd'].map((name) => `docs/${name}.md`), 'src/x.ts', 'src/y.ts'];
    expect(fit(paths, 4)).toEqual(['package.json', '▸ src', '▸ docs']);
    expect(fit(paths, 5)).toEqual(['package.json', '▾ src', '  x.ts', '  y.ts', '▸ docs']);
    expect(fit(paths, 9)).toEqual([
      'package.json',
      '▾ src',
      '  x.ts',
      '  y.ts',
      '▾ docs',
      '  a.md',
      '  b.md',
      '  +2 more'
    ]);
  });

  it('folds, stops filling and then counts folders, until the tree fits', () => {
    const paths = [
      'package.json',
      'README.md',
      ...Array.from({ length: 6 }, (_, index) => `app/route-${index}/page.tsx`),
      ...Array.from({ length: 6 }, (_, index) => `app/route-${index}/layout.tsx`),
      'lib/auth/session.ts',
      'lib/auth/middleware.ts',
      'lib/auth/password.ts',
      'lib/db/drizzle.ts',
      'lib/db/schema.ts',
      'lib/db/seed.ts'
    ];
    expect(fit(paths, 8)).toEqual(['package.json', 'README.md', '▸ app', '▾ lib', '  ▸ auth', '  ▸ db']);
    expect(fit(paths, 4)).toEqual(['package.json', 'README.md', '▸ app', '▸ lib']);
    expect(fit(paths, 2)).toEqual(['package.json', '+2 folders, 1 file']);
  });

  it('spends its rows on the app: its folders first, editors and tools counted at the end', () => {
    const paths = [
      '.agents/skills/library/SKILL.md',
      '.github/workflows/test.yml',
      '.vscode/extensions.json',
      'compose.yml',
      'hooks/post_gen.py',
      'hooks/pre_gen.py',
      'img/a.png',
      'img/b.png',
      'web/package.json',
      'web/src/App.tsx',
      'web/src/Login.tsx',
      'web/src/main.tsx'
    ];
    expect(fit(paths, 12)).toEqual([
      'compose.yml',
      '▾ web',
      '  package.json',
      '  ▾ src',
      '    App.tsx',
      '    Login.tsx',
      '    main.tsx',
      '▾ hooks',
      '  post_gen.py',
      '  pre_gen.py',
      '▸ img',
      '+3 folders'
    ]);
  });

  it('knows the row that stands for a file, on its own or counted in a folder', () => {
    const rows = fitTree(
      buildTree([
        'package.json',
        'a.md',
        'b.md',
        'c.md',
        'lib/x.ts',
        'lib/y.ts',
        'lib/z.ts',
        'docs/a/1.md',
        'docs/2.md'
      ]),
      { budget: 8 }
    );
    const at = (path: string) => outline(rows.filter((row) => row === rowOf(rows, path)))[0]?.trim();
    expect(outline(rows)).toEqual(['a.md', 'package.json', '▾ lib', '  x.ts', '  y.ts', '  z.ts', '▸ docs', '+2 more']);
    expect(at('lib/y.ts')).toBe('y.ts');
    expect(at('docs/a/1.md')).toBe('▸ docs');
    expect(at('c.md')).toBe('+2 more');
  });

  it('counts files once', () => {
    expect(buildTree(['a.ts', 'a.ts', 'src/b.ts']).fileCount).toBe(2);
  });
});
