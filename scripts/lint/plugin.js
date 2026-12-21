// Lint rules that `bun lint` does not ship, loaded from `[lint] plugins` in the root bunfig.toml as `stacktape/*`.
import { noChainedTypeAssertionsRule } from './no-chained-type-assertions.js';
import { noDuplicateUiComponentRule } from './no-duplicate-ui-component.js';
import { noReimplementedHelperRule } from './no-reimplemented-helper.js';
import { noWidenThenAssertRule } from './no-widen-then-assert.js';

export default {
  meta: { name: 'stacktape' },
  rules: {
    'no-chained-type-assertions': noChainedTypeAssertionsRule,
    'no-duplicate-ui-component': noDuplicateUiComponentRule,
    'no-reimplemented-helper': noReimplementedHelperRule,
    'no-widen-then-assert': noWidenThenAssertRule
  }
};
