import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInThisContext } from 'node:vm';
import test from 'node:test';
import * as authoring from '@stacktape/config-authoring';
import { createProcessor } from '@mdx-js/mdx';
import ts from 'typescript';
import { visit } from 'unist-util-visit';
import { parse as parseYaml } from 'yaml';
import { configExampleToYaml, isConfigExample } from '../src/build/config-yaml.ts';
import { APP_ROOT, contentFiles } from './canonical-content.ts';

type Example = { page: string; line: number; code: string; lang: string; typescriptOnly: boolean; fragment: boolean };
type MdxNode = {
  name?: string;
  lang?: string | null;
  meta?: string | null;
  value?: string;
  position?: { start: { line: number } };
  attributes?: { name: string; value?: string | { value: string } | null }[];
};

// The upgrade guide shows v3 configs, which this version's classes cannot run.
const OLD_SYNTAX_PAGES = new Set(['deployment-and-lifecycle/upgrading-from-v3.mdx']);

const examples: Example[] = contentFiles()
  .filter((page) => !OLD_SYNTAX_PAGES.has(page))
  .flatMap((page) => {
    const found: Example[] = [];
    const source = readFileSync(join(APP_ROOT, 'content', page), 'utf8').replace(/^---\n[\s\S]*?\n---/, (frontmatter) =>
      frontmatter.replace(/[^\n]/g, '')
    );
    const tree = createProcessor().parse(source);
    visit(tree as never, (node: MdxNode) => {
      const line = node.position?.start.line ?? 0;
      if (node.lang && node.value !== undefined) {
        const fragment = /configExample=["']?fragment/.test(node.meta ?? '');
        found.push({ page, line, code: node.value, lang: node.lang, typescriptOnly: false, fragment });
      }
      if (node.name !== 'CodeBlock') return;
      const attribute = (name: string) => node.attributes?.find((each) => each.name === name);
      const tabs = attribute('tabs')?.value;
      if (!tabs || typeof tabs !== 'object') return;
      // The tabs are literals in our own pages.
      for (const tab of runInThisContext(`(${tabs.value})`) as { code: string; lang: string }[]) {
        found.push({
          page,
          line,
          code: tab.code,
          lang: tab.lang,
          typescriptOnly: attribute('typescriptOnly') !== undefined,
          fragment: attribute('configExample')?.value === 'fragment'
        });
      }
    });
    return found;
  });

const configs = examples.filter(({ code, lang }) => /^(ts|typescript)$/.test(lang) && isConfigExample(code));

const report = (problems: string[]) =>
  assert.equal(problems.length, 0, `${problems.length} problems:\n${problems.join('\n')}`);

const nameOf = (node: ts.PropertyAssignment) => (ts.isIdentifier(node.name) ? node.name.text : '');

/** Runs `check` on every node of every TypeScript config and collects what it returns, with the example's place. */
const checkConfigs = (check: (node: ts.Node, file: ts.SourceFile, resources: Set<string>) => string | undefined) => {
  const problems: string[] = [];
  for (const { page, line, code } of configs) {
    const file = ts.createSourceFile('stacktape.ts', code, ts.ScriptTarget.ESNext, true);
    const resources = new Set<string>();
    const collect = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        if (ts.isNewExpression(node.initializer)) resources.add(node.name.text);
      }
      ts.forEachChild(node, collect);
    };
    collect(file);
    const walk = (node: ts.Node) => {
      const problem = check(node, file, resources);
      if (problem)
        problems.push(`${page}:${line + file.getLineAndCharacterOfPosition(node.getStart()).line}: ${problem}`);
      ts.forEachChild(node, walk);
    };
    walk(file);
  }
  return problems;
};

test('every config example has a YAML version, or says it is TypeScript only', () => {
  assert.ok(configs.length > 400, `found only ${configs.length} config examples`);
  const problems: string[] = [];
  for (const { page, line, code, typescriptOnly } of configs) {
    try {
      configExampleToYaml(code);
      if (typescriptOnly) problems.push(`${page}:${line}: YAML can express this example; remove \`typescriptOnly\``);
    } catch (error) {
      if (!typescriptOnly) problems.push(`${page}:${line}: no YAML version: ${(error as Error).message}`);
    }
  }
  report(problems);
});

test('config examples are written in TypeScript; their YAML is generated', () => {
  report(
    examples
      .filter(({ code, lang, fragment }) => {
        if (fragment || !/^ya?ml$/.test(lang)) return false;
        const config = parseYaml(code, { logLevel: 'silent' });
        return (
          config &&
          typeof config === 'object' &&
          ['resources', 'stackConfig', 'scripts', 'hooks'].some((key) => key in config)
        );
      })
      .map(({ page, line }) => `${page}:${line}: write this config in TypeScript`)
  );
});

test('config examples are complete, so they can run and have a YAML version', () => {
  const className = new RegExp(
    String.raw`\bnew (?:${Object.keys(authoring)
      .filter((name) => /^[A-Z]/.test(name))
      .join('|')})\(`
  );
  report(
    examples
      .filter(
        ({ code, lang, fragment }) =>
          !fragment &&
          /^(ts|typescript)$/.test(lang) &&
          !isConfigExample(code) &&
          (className.test(code) || /\bdefineConfig\(/.test(code))
      )
      .map(({ page, line }) => `${page}:${line}: make this a complete config and focus the lines that matter`)
  );
});

test('config examples use classes instead of `type` and `properties` objects', () => {
  report(
    checkConfigs((node) => {
      if (!ts.isObjectLiteralExpression(node)) return undefined;
      const keys = node.properties.filter(ts.isPropertyAssignment);
      const type = keys.find((property) => nameOf(property) === 'type')?.initializer;
      if (!type || !ts.isStringLiteral(type)) return undefined;
      if (keys.some((property) => !['type', 'properties'].includes(nameOf(property)))) return undefined;
      return `use the class for \`type: '${type.text}'\``;
    })
  );
});

test('config examples reference a resource by its variable, not by its name', () => {
  report(
    checkConfigs((node, _file, resources) => {
      if (ts.isCallExpression(node) && node.expression.getText() === '$ResourceParam') {
        const [name, param] = node.arguments;
        return ts.isStringLiteral(name) && resources.has(name.text) && ts.isStringLiteral(param)
          ? `use \`${name.text}.${param.text}\``
          : undefined;
      }
      if (!ts.isStringLiteral(node) || !resources.has(node.text)) return undefined;
      const property = ts.isArrayLiteralExpression(node.parent) ? node.parent.parent : node.parent;
      if (!ts.isPropertyAssignment(property) || ['name', 'containerName', 'handlerFunction'].includes(nameOf(property)))
        return undefined;
      return `\`${nameOf(property)}\`: use the variable \`${node.text}\``;
    })
  );
});

test('config examples list one resource per line', () => {
  report(
    checkConfigs((node, file) => {
      if (!ts.isPropertyAssignment(node) || nameOf(node) !== 'resources') return undefined;
      const returned = node.parent;
      const isReturned =
        ts.isReturnStatement(returned.parent) ||
        (ts.isParenthesizedExpression(returned.parent) && ts.isArrowFunction(returned.parent.parent));
      if (!isReturned || !ts.isObjectLiteralExpression(node.initializer)) return undefined;
      const lineOf = (each: ts.Node) => file.getLineAndCharacterOfPosition(each.getStart()).line;
      const lines = [returned, node, ...node.initializer.properties].map(lineOf);
      return new Set(lines).size === lines.length
        ? undefined
        : 'put `resources` and every resource in it on its own line';
    })
  );
});
