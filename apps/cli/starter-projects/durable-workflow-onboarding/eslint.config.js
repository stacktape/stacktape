import durableExecution from '@aws/durable-execution-sdk-js-eslint-plugin';
import typescriptParser from '@typescript-eslint/parser';

export default [
  {
    files: ['**/*.ts'],
    languageOptions: { parser: typescriptParser }
  },
  // Reports workflow code that breaks replay: time or random values outside a step, a step that changes a variable
  // declared outside it, and durable operations nested inside a step.
  {
    ...durableExecution.configs['flat/recommended'],
    files: ['src/workflows/**/*.ts']
  }
];
