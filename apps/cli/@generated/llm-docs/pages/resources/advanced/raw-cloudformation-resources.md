# Raw CloudFormation Resources

The top-level `cloudformationResources` property merges raw AWS CloudFormation resource definitions directly into your stack's template. Use it when you need an AWS resource that Stacktape doesn't provide as a built-in type, or when you want raw CloudFormation control over a single resource.

## When to use

Use `cloudformationResources` for AWS services Stacktape doesn't wrap natively, such as Cognito Identity Pools, CloudWatch Dashboards, AWS Glue jobs, or IoT Core rules:

- **You need an AWS service outside Stacktape's built-in types.** Stacktape has [over 50 built-in resource types](/configuration/resources), and `cloudformationResources` covers the rest of CloudFormation.
- **You want raw CloudFormation syntax for one or two simple resources.** No extra packages or separate files are needed.
- **You're migrating an existing CloudFormation stack.** Move resources into Stacktape's managed `resources` incrementally while keeping the rest as raw CloudFormation.

## When NOT to use

- **Stacktape already has a built-in resource type.** Depending on the resource, you can use [`connectTo`](/configuration/connecting-resources), [alarms](/observability/alarms), [dev mode](/local-development/dev-mode-overview), and the [Stacktape Console](/stacktape-console/console-overview). For example, use Stacktape's native [email sender](/resources/messaging/email-sender) for managed SES setup unless you want raw CloudFormation control. Check the [resource catalog](/configuration/resources) first.
- **You want to change a property on an existing Stacktape resource.** Use [overrides](/configuration/overrides-and-escape-hatches) instead.
- **You need a multi-resource AWS pattern.** [AWS CDK constructs](/resources/advanced/aws-cdk-constructs) give you L2/L3 defaults and cross-resource wiring without writing raw CloudFormation by hand.

## Basic example

`cloudformationResources` sits next to `resources` at the top level of your config. Each entry follows [AWS CloudFormation resource syntax](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/aws-template-resource-type-ref.html): a required `Type` string plus `Properties` and any standard CloudFormation attributes.

This example adds a raw `AWS::SES::EmailIdentity` resource alongside a Stacktape [Lambda function](/resources/compute/lambda-function):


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
    resources: { emailSender },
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


The map key (`sesEmailIdentity`) becomes the CloudFormation logical ID, so other template resources can reference it with `Ref` or `Fn::GetAtt`. In production, scope `iamRoleStatements.Resource` to the specific identity ARN instead of `'*'`.

## Resource attributes

Standard CloudFormation attributes (`DependsOn`, `DeletionPolicy`, `CreationPolicy`, `UpdatePolicy`, `UpdateReplacePolicy`, `Metadata`, and `Condition`) pass straight through to the generated template. For example, `DeletionPolicy: 'Retain'` keeps a resource when you delete the stack, and `DependsOn` enforces creation order.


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
    resources: { api },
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


`DeletionPolicy: 'Retain'` keeps `auditLogGroup` after stack deletion. `RetentionInDays: 365` controls how long CloudWatch keeps each log event.

## Using intrinsic functions

Because raw resources merge directly into the CloudFormation template, you can use any CloudFormation intrinsic function (`Ref`, `Fn::Sub`, `Fn::GetAtt`, `Fn::Join`, `Fn::If`, and others) written as plain objects in TypeScript:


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
    resources: { notificationHandler },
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

Raw CloudFormation resources don't support `connectTo`. To let a Stacktape workload access a raw resource, add IAM policy statements with `iamRoleStatements` using the AWS actions and target ARNs in the `Resource` array:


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
    resources: { processor },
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


`MessageRetentionPeriod: 1209600` keeps unprocessed messages for 14 days. The example's `arn:aws:sqs:*:*:custom-dlq` matches queues with that name across regions and accounts. Use a specific queue ARN to narrow access.

You can also use `iamRoleStatements` on [web services](/resources/compute/web-service), [worker services](/resources/compute/worker-service), [batch jobs](/resources/compute/batch-job), and [multi-container workloads](/resources/compute/multi-container-workload).

## Avoiding naming conflicts

If a key in `cloudformationResources` collides with a CloudFormation logical ID that Stacktape generated for a managed resource, deployment fails. Run [`stacktape synth`](/cli/synth) to inspect every generated logical ID in the template before deploying:

```bash
stacktape synth --stage production --region eu-west-1
```

Prefix your `cloudformationResources` keys (for example with `Custom`) to avoid collisions. Stacktape's generated logical IDs are internal naming conventions that can change across major versions, so re-check the synthesized template before hardcoding references to Stacktape-managed logical IDs.

## Choosing an escape hatch

Stacktape provides three escape hatches beyond built-in resources:


## Feature Comparison

| Feature | Raw CloudFormation | CDK Constructs | Overrides |
| --- | --- | --- | --- |
| Adds new AWS resources to the stack | yes | yes | no |
| Modifies existing Stacktape-managed resources | no | no | yes |
| Participates in connectTo resource graph | no | no | N/A |
| Counted by resource-count-limit guardrail | no | yes | N/A |
| Requires CDK knowledge | no | yes | no |
| Abstraction level | L1 (raw CF) | L1–L3 | Property path |


Try [overrides](/configuration/overrides-and-escape-hatches) first when the resource is already Stacktape-managed, `cloudformationResources` for one or two self-contained AWS resources with no extra dependencies, and [CDK constructs](/resources/advanced/aws-cdk-constructs) when L2/L3 abstractions save significant boilerplate.

## API reference

Each entry requires `Type` (for example `AWS::SES::EmailIdentity`) and accepts standard CloudFormation resource fields: `Properties`, `DependsOn`, `DeletionPolicy` (`Delete`, `Retain`, or `Snapshot`), `UpdateReplacePolicy`, `CreationPolicy`, `UpdatePolicy`, `Metadata`, and `Condition`. See the [AWS CloudFormation resource type reference](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/aws-template-resource-type-ref.html).

## FAQ

### Do raw CloudFormation resources count toward the Stacktape resource limit?

They do not count toward the optional [`resource-count-limit` guardrail](/guardrails/resource-limits). They **do** count toward AWS CloudFormation's 500-resource limit per stack template. Stacktape warns above 470 template resources and fails above 500.

### Are raw CloudFormation resources deleted when I delete the stack?

Yes. They live in the same CloudFormation template, so [`stacktape delete`](/deployment-and-lifecycle/destroying-stacks) deletes them alongside Stacktape-managed resources unless you set `DeletionPolicy: 'Retain'`.

### How do I reference a Stacktape-managed resource from a raw resource?

Run [`stacktape synth`](/cli/synth) to inspect the generated CloudFormation logical ID (or [`stacktape status --agent`](/cli/info-stack) on a deployed stack when connected to the Console), then reference it with `Ref`, `Fn::GetAtt`, or `DependsOn`. Verify generated logical IDs before major Stacktape upgrades, as internal names can change.

### Can I use connectTo with raw CloudFormation resources?

No. `connectTo` only supports Stacktape resources declared under `resources`. Grant access to raw resources with `iamRoleStatements` using the target actions and ARN. See [Granting workload access](#granting-workload-access-to-raw-resources).

### Raw CloudFormation vs. overrides vs. CDK constructs — which escape hatch should I use?

Use [overrides](/configuration/overrides-and-escape-hatches) to tweak a property on a resource Stacktape already manages. Use `cloudformationResources` for one or two standalone AWS resources without adding CDK dependencies. Use [CDK constructs](/resources/advanced/aws-cdk-constructs) for multi-resource patterns where L2/L3 constructs wire IAM and networking for you.

### How much do raw CloudFormation resources cost?

CloudFormation has no extra charge for standard AWS resource types such as `AWS::SQS::Queue`. You pay for the resources you provision. See [CloudFormation pricing](https://aws.amazon.com/cloudformation/pricing/) for other resource types.
