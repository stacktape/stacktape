import { describe, expect, test } from 'bun:test';
import { validateConfigWithZod } from './zod-validator';

describe('a value that is not one of the allowed ones', () => {
  test('of a property that takes words and booleans, is named instead of failing the validation itself', () => {
    const config = {
      resources: {
        database: {
          type: 'relational-database',
          properties: {
            credentials: { masterUserPassword: 'secret' },
            engine: {
              type: 'postgres',
              properties: { version: '18', primaryInstance: { instanceSize: 'db.t4g.small' } }
            },
            deletionProtection: 'no'
          }
        }
      }
    };
    const result = validateConfigWithZod({ config, configPath: 'stacktape.ts' });
    expect(result).toMatchObject({ valid: false, errorMessage: expect.stringContaining('deletionProtection') });
  });
});
