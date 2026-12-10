import { describe, expect, test } from 'bun:test';
import { assertOwnedResource, NotOwnedResourceError } from './owned-resources';

describe('the ownership check for actions IAM cannot limit to a resource', () => {
  const owned = ['service/app-prod/api', 'service/app-prod/worker'];

  test('a resource the deploy listed passes', () => {
    expect(() => assertOwnedResource(owned, 'service/app-prod/api')).not.toThrow();
  });

  test('a resource of a stack whose name starts with this one is refused', () => {
    expect(() => assertOwnedResource(owned, 'service/app-prod-eu/api')).toThrow(NotOwnedResourceError);
    expect(() => assertOwnedResource(owned, 'service/app-prod/api-v2')).toThrow(NotOwnedResourceError);
    expect(() => assertOwnedResource(owned, 'service/app-prod')).toThrow(NotOwnedResourceError);
  });

  test('without a list nothing is owned', () => {
    expect(() => assertOwnedResource(undefined, 'service/app-prod/api')).toThrow(NotOwnedResourceError);
    expect(() => assertOwnedResource([], '')).toThrow(NotOwnedResourceError);
  });
});
