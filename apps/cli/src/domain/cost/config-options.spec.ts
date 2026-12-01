import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { createConfigOptionSupport } from './config-options';

describe('createConfigOptionSupport', () => {
  const supports = createConfigOptionSupport();

  test('options this CLI ships are supported, decided by its generated config schema', () => {
    expect(supports({ resourceType: 'web-service', example: { resources: { useSpotInstances: true } } })).toBe(true);
    expect(supports({ resourceType: 'web-service', example: { resources: { cpu: 1 } } })).toBe(true);
    expect(
      supports({
        resourceType: 'relational-database',
        example: { engine: { type: 'postgres', properties: { primaryInstance: { multiAz: false } } } }
      })
    ).toBe(true);
  });

  test('options a later release adds are not supported yet, so their findings offer no edit', () => {
    expect(supports({ example: { sleep: { whenIdle: true } } })).toBe(false);
    expect(
      supports({
        resourceType: 'relational-database',
        example: { autoResize: { smallest: 'db.t4g.micro', largest: 'db.t4g.large' } }
      })
    ).toBe(false);
    expect(supports({ resourceType: 'web-service', example: { resources: { inventedOption: true } } })).toBe(false);
  });

  test('a union branch of another engine type does not count as rejecting the option', () => {
    // Only the branch whose `type` matches is followed; the others reject `type`, not the option.
    const schema = z.object({
      resources: z.record(
        z.string(),
        z.union([
          z.object({ type: z.literal('a'), properties: z.strictObject({ size: z.number() }) }),
          z.object({ type: z.literal('b'), properties: z.strictObject({ other: z.number() }) })
        ])
      )
    });
    const check = createConfigOptionSupport(schema);
    expect(check({ resourceType: 'a', example: { size: 1 } })).toBe(true);
    expect(check({ resourceType: 'b', example: { size: 1 } })).toBe(false);
  });

  test('a new schema switches an option on without a code change', () => {
    const before = z.strictObject({ resources: z.object({}) });
    const after = z.strictObject({ resources: z.object({}), sleep: z.object({ whenIdle: z.boolean() }) });
    expect(createConfigOptionSupport(before)({ example: { sleep: { whenIdle: true } } })).toBe(false);
    expect(createConfigOptionSupport(after)({ example: { sleep: { whenIdle: true } } })).toBe(true);
  });
});
