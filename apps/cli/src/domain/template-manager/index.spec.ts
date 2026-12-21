import { describe, expect, test } from 'bun:test';
import { TemplateManager } from './index';

describe('TemplateManager stack outputs', () => {
  test('still rejects conflicting user-defined outputs', () => {
    const manager = new TemplateManager();

    manager.addStackOutput({
      cfOutputName: 'MyOutput',
      value: 'first value'
    });

    expect(() => {
      manager.addStackOutput({
        cfOutputName: 'MyOutput',
        value: 'second value'
      });
    }).toThrow(/already exists with a different value/);
  });
});
