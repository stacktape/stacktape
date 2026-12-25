import { expect, test } from 'bun:test';
import { hasEssentialContainerHealthCheck } from './container-health';

test.each([
  { essential: undefined, checked: true },
  { essential: true, checked: true },
  { essential: false, checked: false }
])('effective task health with essential=$essential is $checked', ({ essential, checked }) => {
  expect(
    hasEssentialContainerHealthCheck([
      { name: 'api' },
      { name: 'telemetry', essential: essential, healthCheck: { command: ['CMD', 'true'] } }
    ])
  ).toBe(checked);
});
test('the essential supervisor is checked without an authored application health check', () => {
  expect(
    hasEssentialContainerHealthCheck([
      { essential: true, healthCheck: { command: ['CMD', '/stacktape-supervisor', 'readiness'] } },
      { essential: false }
    ])
  ).toBe(true);
  expect(
    hasEssentialContainerHealthCheck([
      { essential: true },
      { essential: false, healthCheck: { command: ['CMD', 'true'] } }
    ])
  ).toBe(false);
});
