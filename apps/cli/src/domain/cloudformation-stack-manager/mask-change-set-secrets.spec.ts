import { describe, expect, test } from 'bun:test';
import type { Change } from '@aws-sdk/client-cloudformation';
import { MASKED_CHANGE_SET_VALUE, maskChangeSetSecrets } from './mask-change-set-secrets';

const secret = 'Zm9vYmFyYmF6cXV4cXV1eGNvcmdlZ3JhdWx0Z2FycGx5';

const lambdaContext = (code: string) =>
  JSON.stringify({
    Code: { S3Key: code },
    Environment: {
      Variables: { STP_ORIGIN_VERIFY_SECRET: secret, DATABASE_PASSWORD: '{{changeSet:KNOWN_AFTER_APPLY}}' }
    }
  });

describe('maskChangeSetSecrets', () => {
  test('masks the origin secret in function contexts, distribution contexts and change details', () => {
    const changes: Change[] = [
      {
        Type: 'Resource',
        ResourceChange: {
          LogicalResourceId: 'WebServerFunction',
          ResourceType: 'AWS::Lambda::Function',
          BeforeContext: lambdaContext('old.zip'),
          AfterContext: lambdaContext('new.zip'),
          Details: [{ Target: { Attribute: 'Properties', Name: 'Code', BeforeValue: secret, AfterValue: secret } }]
        }
      },
      {
        Type: 'Resource',
        ResourceChange: {
          LogicalResourceId: 'WebCdn',
          ResourceType: 'AWS::CloudFront::Distribution',
          AfterContext: JSON.stringify({
            DistributionConfig: {
              Origins: [{ OriginCustomHeaders: [{ HeaderName: 'x-stacktape-origin-verify', HeaderValue: secret }] }]
            }
          })
        }
      }
    ];

    const masked = maskChangeSetSecrets(changes)!;

    expect(JSON.stringify(masked)).not.toContain(secret);
    const after = JSON.parse(masked[0]!.ResourceChange!.AfterContext!);
    expect(after.Environment.Variables.STP_ORIGIN_VERIFY_SECRET).toBe(MASKED_CHANGE_SET_VALUE);
    expect(after.Environment.Variables.DATABASE_PASSWORD).toBe('{{changeSet:KNOWN_AFTER_APPLY}}');
    expect(after.Code.S3Key).toBe('new.zip');
    expect(masked[0]!.ResourceChange!.Details![0]!.Target!.AfterValue).toBe(MASKED_CHANGE_SET_VALUE);
  });

  test('masks a secret found only in the distribution header', () => {
    const changes: Change[] = [
      {
        Type: 'Resource',
        ResourceChange: {
          ResourceType: 'AWS::CloudFront::Distribution',
          BeforeContext: JSON.stringify({
            DistributionConfig: {
              Origins: [{ OriginCustomHeaders: [{ HeaderName: 'x-stacktape-origin-verify', HeaderValue: secret }] }]
            }
          })
        }
      }
    ];

    expect(JSON.stringify(maskChangeSetSecrets(changes))).not.toContain(secret);
  });

  test('returns changes without an origin secret unchanged', () => {
    const changes: Change[] = [
      {
        Type: 'Resource',
        ResourceChange: {
          ResourceType: 'AWS::Lambda::Function',
          AfterContext: JSON.stringify({
            Environment: { Variables: { STP_ORIGIN_VERIFY_SECRET: '{{changeSet:KNOWN_AFTER_APPLY}}' } }
          })
        }
      }
    ];

    expect(maskChangeSetSecrets(changes)).toBe(changes);
    expect(maskChangeSetSecrets(undefined)).toBeUndefined();
  });
});
