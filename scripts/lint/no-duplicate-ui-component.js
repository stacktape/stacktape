// A second component with the name of a shared one, such as another `Button` or `ButtonLink`, drifts from the shared
// component and from the design system. The names are the components that `@stacktape/ui-react` exports: the rule
// reports a .tsx or .jsx file named after one, and a component of that name declared at the top level of a file.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const uiReactRoot = fileURLToPath(new URL('../../packages/ui-react/', import.meta.url));

// PascalCase with a lower-case letter, so constants such as `COPY_FEEDBACK_MS` are not taken for components.
const componentName = /^[A-Z](?=[\dA-Za-z]*[a-z])[\dA-Za-z]*$/;

/** The names a module exports as values: `export const|function|class Name` and `export { a as Name }`. */
export const exportedValueNames = (source) => {
  const names = new Set();
  for (const match of source.matchAll(
    /^export\s+(?:default\s+)?(?:async\s+)?(?:const|let|var|function\*?|class)\s+([$\w]+)/gm
  ))
    names.add(match[1]);
  for (const match of source.matchAll(/^export\s*\{([^}]*)\}/gm))
    for (const part of match[1].split(',')) {
      const specifier = part.trim();
      if (specifier && !specifier.startsWith('type ')) names.add(specifier.split(/\s+as\s+/).at(-1));
    }
  return [...names];
};

const cache = new Map();

/** The component names `@stacktape/ui-react` exports, each with the module to import it from. */
export const sharedComponentNames = (root = uiReactRoot) => {
  if (cache.has(root)) return cache.get(root);
  const { exports } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const names = new Map();
  for (const [subpath, target] of Object.entries(exports)) {
    const types = typeof target === 'string' ? target : target.types;
    if (!types?.endsWith('.d.ts')) continue;
    // Each export is built into dist from the module of the same name in src.
    const base = path.join(root, types.replace(/^\.\/dist\//, 'src/').replace(/\.d\.ts$/, ''));
    const source = ['.tsx', '.ts'].map((extension) => base + extension).find((file) => existsSync(file));
    if (!source) continue;
    for (const name of exportedValueNames(readFileSync(source, 'utf8')))
      if (componentName.test(name)) names.set(name, `@stacktape/ui-react/${subpath.slice(2)}`);
  }
  cache.set(root, names);
  return names;
};

/** The identifiers a top-level statement declares, also when it is exported. */
const declaredIdentifiers = (statement) => {
  const declaration =
    statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration'
      ? statement.declaration
      : statement;
  if (!declaration) return [];
  if (declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration')
    return declaration.id ? [declaration.id] : [];
  if (declaration.type === 'VariableDeclaration')
    return declaration.declarations.flatMap(({ id }) => (id.type === 'Identifier' ? [id] : []));
  return [];
};

export const noDuplicateUiComponentRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow components named after a component that @stacktape/ui-react exports.' },
    messages: {
      duplicate: '{{name}} is a shared component. Import it from {{module}} instead of keeping a second one here.'
    },
    schema: []
  },
  create(context) {
    const file = context.physicalFilename ?? context.filename;
    if (!/\.[jt]sx$/.test(file)) return {};
    const shared = sharedComponentNames();
    const fileName = path.basename(file).replace(/\.[jt]sx$/, '');
    return {
      Program(node) {
        if (shared.has(fileName))
          context.report({
            node,
            loc: { line: 1, column: 0 },
            messageId: 'duplicate',
            data: { name: fileName, module: shared.get(fileName) }
          });
        // The component a file is named after is reported once, for the file.
        for (const statement of node.body)
          for (const id of declaredIdentifiers(statement))
            if (shared.has(id.name) && id.name !== fileName)
              context.report({
                node: id,
                messageId: 'duplicate',
                data: { name: id.name, module: shared.get(id.name) }
              });
      }
    };
  }
};
