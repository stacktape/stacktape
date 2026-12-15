# Raw CloudFormation Resources

The top-level `cloudformationResources` property merges raw AWS CloudFormation resource definitions directly into your stack's template. Use it for AWS services Stacktape doesn't wrap natively, or when migrating an existing CloudFormation stack incrementally.


## When to use

- **Use `cloudformationResources`** for one or two standalone AWS resources outside Stacktape's [built-in catalog](/configuration/resources) (CloudWatch Dashboards, Cognito Identity Pools, AWS Glue jobs, IoT Core rules) or during an incremental CloudFormation migration.
- **Use a native Stacktape resource** whenever one exists (for example [email sender](/resources/messaging/email-sender) instead of raw SES) to get [`connectTo`](/configuration/connecting-resources), [alarms](/observability/alarms), [dev mode](/local-development/dev-mode-overview), and Console integration.
- **Use [overrides](/configuration/overrides-and-escape-hatches)** to tweak a property on an existing Stacktape-managed resource.
- **Use [AWS CDK constructs](/resources/advanced/aws-cdk-constructs)** for multi-resource patterns where L2/L3 defaults save boilerplate.

## Basic example

`cloudformationResources` sits next to `resources` at the top level. Each entry follows [AWS CloudFormation resource syntax](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/aws-template-resource-type-ref.html) (`Type`, `Properties`, and standard attributes). This example adds an `AWS::SES::EmailIdentity` alongside a [Lambda function](/resources/compute/lambda-function):


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const emailSender = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/send-email.ts'
    }),
    environment: { SENDER_DOMAIN: 'notifications.example.com' },
    iamRoleStatements: [
      {
        Effect: 'Allow',
        Action: ['ses:SendEmail', 'ses:SendRawEmail'],
        Resource: ['*']
      }
    ]
  });

  return {
    resources: {
      emailSender
    },
    cloudformationResources: {
      sesEmailIdentity: {
        Type: 'AWS::SES::EmailIdentity',
        Properties: {
          EmailIdentity: 'notifications.example.com'
        }
      }
    }
  };
});
```


The map key (`sesEmailIdentity`) becomes the CloudFormation logical ID. In production, scope `iamRoleStatements.Resource` to the identity ARN instead of `'*'`.

## Resource attributes

Standard CloudFormation attributes (`DependsOn`, `DeletionPolicy`, `CreationPolicy`, `UpdatePolicy`, `UpdateReplacePolicy`, `Metadata`, `Condition`) pass straight through to the template:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    })
  });

  return {
    resources: {
      api
    },
    cloudformationResources: {
      appConfig: {
        Type: 'AWS::SSM::Parameter',
        Properties: {
          Type: 'String',
          Value: 'v2.1.0',
          Description: 'Current application version'
        }
      },
      auditLogGroup: {
        Type: 'AWS::Logs::LogGroup',
        DeletionPolicy: 'Retain',
        Properties: {
          LogGroupName: '/custom/audit-trail',
          RetentionInDays: 365
        }
      }
    }
  };
});
```


`DeletionPolicy: 'Retain'` keeps `auditLogGroup` after stack deletion, and `RetentionInDays: 365` sets its log retention.

## Using intrinsic functions

Write CloudFormation intrinsic functions (`Ref`, `Fn::Sub`, `Fn::GetAtt`, `Fn::Join`, `Fn::If`) as plain objects in TypeScript:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const notificationHandler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handle-notification.ts'
    })
  });

  return {
    resources: {
      notificationHandler
    },
    cloudformationResources: {
      alertTopic: {
        Type: 'AWS::SNS::Topic',
        Properties: {
          TopicName: 'deployment-alerts',
          DisplayName: 'Deployment Alerts'
        }
      },
      alertSubscription: {
        Type: 'AWS::SNS::Subscription',
        DependsOn: 'alertTopic',
        Properties: {
          Protocol: 'email',
          Endpoint: 'ops-team@example.com',
          TopicArn: { Ref: 'alertTopic' }
        }
      }
    }
  };
});
```


Common intrinsic function patterns in TypeScript config:

| CloudFormation syntax | TypeScript object form |
|---|---|
| `!Ref LogicalId` | `{ Ref: 'LogicalId' }` |
| `!GetAtt LogicalId.Attr` | `{ 'Fn::GetAtt': ['LogicalId', 'Attr'] }` |
| `!Sub "string"` | `{ 'Fn::Sub': 'string' }` |
| `!Join [",", [...]]` | `{ 'Fn::Join': [',', [...]] }` |

## Granting workload access to raw resources

Raw CloudFormation resources don't support `connectTo`. Grant access from Lambda functions, [web services](/resources/compute/web-service), [worker services](/resources/compute/worker-service), [batch jobs](/resources/compute/batch-job), or [multi-container workloads](/resources/compute/multi-container-workload) using `iamRoleStatements`:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const processor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/processor.ts'
    }),
    iamRoleStatements: [
      {
        Effect: 'Allow',
        Action: ['sqs:SendMessage', 'sqs:GetQueueAttributes'],
        Resource: ['arn:aws:sqs:*:*:custom-dlq']
      }
    ]
  });

  return {
    resources: {
      processor
    },
    cloudformationResources: {
      customDeadLetterQueue: {
        Type: 'AWS::SQS::Queue',
        Properties: {
          QueueName: 'custom-dlq',
          MessageRetentionPeriod: 1209600
        }
      }
    }
  };
});
```


`MessageRetentionPeriod: 1209600` retains messages for 14 days. Narrow `Resource` to the exact queue ARN in production.

## Avoiding naming conflicts

Deploy fails if a `cloudformationResources` key collides with a CloudFormation logical ID generated by Stacktape. Prefix your keys (for example with `Custom`), and run [`stacktape synth`](/cli/synth) to check generated logical IDs before deploying:

```bash
stacktape synth --stage production --region eu-west-1
```

Stacktape's generated logical IDs are internal and can change across major versions, so re-check the synthesized template before hardcoding references to them.

## Choosing an escape hatch


## Feature Comparison

| Feature | Raw CloudFormation | CDK Constructs | Overrides |
| --- | --- | --- | --- |
| Adds new AWS resources to the stack | yes | yes | no |
| Modifies existing Stacktape-managed resources | no | no | yes |
| Participates in connectTo resource graph | no | no | N/A |
| Counted by resource-count-limit guardrail | no | yes | N/A |
| Requires CDK knowledge | no | yes | no |
| Abstraction level | L1 (raw CF) | L1–L3 | Property path |


## API reference

Each entry requires `Type` (such as `AWS::SES::EmailIdentity`) and accepts standard CloudFormation fields: `Properties`, `DependsOn`, `DeletionPolicy` (`Delete`, `Retain`, or `Snapshot`), `UpdateReplacePolicy`, `CreationPolicy`, `UpdatePolicy`, `Metadata`, and `Condition`. See the [AWS CloudFormation resource type reference](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/aws-template-resource-type-ref.html).

## FAQ

### Do raw CloudFormation resources count toward resource limits?

They do not count toward the [`resource-count-limit` guardrail](/guardrails/resource-limits), but they do count toward AWS CloudFormation's 500-resource limit per template. Stacktape warns above 470 resources and fails above 500.

### Are raw CloudFormation resources deleted when I delete the stack?

Yes. Because they live in the same template, deleting the stage removes them unless you set `DeletionPolicy: 'Retain'`.

### How do I reference a Stacktape-managed resource from a raw resource?

Inspect the resource's logical ID in the Console (**Projects → `<project>` → `<stage>` → `<resource>` → AWS**), with [`stacktape synth`](/cli/synth), or with [`stacktape status --agent`](/cli/info-stack), then reference it via `Ref`, `Fn::GetAtt`, or `DependsOn`. Re-check generated logical IDs before major upgrades, as internal names can change.
