import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { createConfigEditSupport } from './config-options';

const resourcePath = (name: string, ...path: string[]) => ['resources', name, 'properties', ...path];

describe('createConfigEditSupport', () => {
  const supports = createConfigEditSupport();

  test('edits this CLI accepts, with their values, decided by its generated config schema', () => {
    expect(
      supports({ resourceType: 'web-service', path: resourcePath('api', 'resources', 'useSpotInstances'), value: true })
    ).toBe(true);
    expect(supports({ resourceType: 'web-service', path: resourcePath('api', 'resources', 'cpu'), value: 0.5 })).toBe(
      true
    );
    expect(
      supports({
        resourceType: 'relational-database',
        path: resourcePath('db', 'engine', 'properties', 'primaryInstance', 'multiAz'),
        value: false,
        alongside: [{ path: resourcePath('db', 'engine', 'type'), value: 'postgres' }]
      })
    ).toBe(true);
  });

  test('a value the option does not take is rejected, not only an unknown option', () => {
    // 0.3 vCPU is not a Fargate size; `multiAz` takes a boolean.
    expect(supports({ resourceType: 'web-service', path: resourcePath('api', 'resources', 'cpu'), value: 0.3 })).toBe(
      false
    );
    expect(
      supports({
        resourceType: 'relational-database',
        path: resourcePath('db', 'engine', 'properties', 'primaryInstance', 'multiAz'),
        value: 'no',
        alongside: [{ path: resourcePath('db', 'engine', 'type'), value: 'postgres' }]
      })
    ).toBe(false);
  });

  test('options a later release adds are not accepted yet, so their findings offer no edit', () => {
    expect(supports({ path: ['sleep'], value: { awakeHours: { timezone: 'UTC', from: '08:00', to: '18:00' } } })).toBe(
      false
    );
    expect(
      supports({ resourceType: 'web-service', path: resourcePath('api', 'resources', 'inventedOption'), value: true })
    ).toBe(false);
  });

  test('`autoResize` is accepted with its bounds, and refused with a value it does not take', () => {
    expect(
      supports({
        resourceType: 'relational-database',
        path: resourcePath('db', 'autoResize'),
        value: { smallest: 'db.t4g.micro', largest: 'db.t4g.large' }
      })
    ).toBe(true);
    expect(
      supports({
        resourceType: 'relational-database',
        path: resourcePath('db', 'autoResize'),
        value: { smallest: 'db.t4g.micro', largest: 'db.t4g.large', approval: 'sometimes' }
      })
    ).toBe(false);
  });

  test('accepting `sleep.whenIdle` does not accept an `awakeHours` edit (reviewer P1-3)', () => {
    const schema = z.strictObject({
      resources: z.record(z.string(), z.object({})),
      sleep: z.strictObject({ whenIdle: z.boolean() }).optional()
    });
    const check = createConfigEditSupport(schema);
    expect(check({ path: ['sleep'], value: { whenIdle: true } })).toBe(true);
    expect(check({ path: ['sleep'], value: { awakeHours: { timezone: 'UTC', from: '08:00', to: '18:00' } } })).toBe(
      false
    );
  });

  test('a union branch of another engine type does not count as rejecting the edit', () => {
    const schema = z.object({
      resources: z.record(
        z.string(),
        z.union([
          z.object({ type: z.literal('a'), properties: z.strictObject({ size: z.number() }) }),
          z.object({ type: z.literal('b'), properties: z.strictObject({ other: z.number() }) })
        ])
      )
    });
    const check = createConfigEditSupport(schema);
    expect(check({ resourceType: 'a', path: resourcePath('r', 'size'), value: 1 })).toBe(true);
    expect(check({ resourceType: 'b', path: resourcePath('r', 'size'), value: 1 })).toBe(false);
    expect(check({ resourceType: 'c', path: resourcePath('r', 'size'), value: 1 })).toBe(false);
  });

  test('a required option missing elsewhere in the probe is not about the edit', () => {
    const schema = z.object({
      resources: z.record(
        z.string(),
        z.object({ type: z.literal('a'), properties: z.strictObject({ size: z.number(), name: z.string() }) })
      )
    });
    expect(createConfigEditSupport(schema)({ resourceType: 'a', path: resourcePath('r', 'size'), value: 1 })).toBe(
      true
    );
  });
});
