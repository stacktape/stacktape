// A second component with the name of a shared one, such as another `Button.tsx`, drifts from the shared component
// and from the design system. The names come from the components that `@stacktape/ui-react` exports.
import { readFileSync } from 'node:fs';
import path from 'node:path';

const uiReactManifest = new URL('../../packages/ui-react/package.json', import.meta.url);

/** The component names `@stacktape/ui-react` exports: each export whose module file name starts with a capital. */
export const sharedComponentNames = () => {
  const { exports } = JSON.parse(readFileSync(uiReactManifest, 'utf8'));
  const names = new Map();
  for (const [subpath, target] of Object.entries(exports)) {
    const file = typeof target === 'string' ? target : target.types;
    const name = path.basename(file).replace(/\.d\.ts$|\.tsx?$/, '');
    if (/^[A-Z]/.test(name)) names.set(name, `@stacktape/ui-react/${subpath.slice(2)}`);
  }
  return names;
};

export const noDuplicateUiComponentRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow component files named after a component that @stacktape/ui-react exports.' },
    messages: {
      duplicate: '{{name}} is a shared component. Import it from {{module}} instead of keeping a second one here.'
    },
    schema: []
  },
  create(context) {
    const file = context.physicalFilename ?? context.filename;
    const name = path.basename(file).replace(/\.[jt]sx$/, '');
    if (name === path.basename(file)) return {};
    const module = sharedComponentNames().get(name);
    if (!module) return {};
    return {
      Program(node) {
        context.report({ node, loc: { line: 1, column: 0 }, messageId: 'duplicate', data: { name, module } });
      }
    };
  }
};
