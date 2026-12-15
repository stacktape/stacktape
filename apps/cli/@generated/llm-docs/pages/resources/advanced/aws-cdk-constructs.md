# AWS CDK Constructs

An `AwsCdkConstruct` synthesizes an AWS CDK v2 construct and merges its CloudFormation resources and outputs into your Stacktape stack. Point `entryfilePath` to a TypeScript or JavaScript class extending `Construct`, and pass values via `constructProperties`.


## When to use

Use `AwsCdkConstruct` for AWS services without a native Stacktape type (Cognito identity pools, IoT Core rules, AWS Glue jobs), multi-resource L2/L3 patterns, or existing CDK constructs your team maintains.

| Need | Best option |
|------|-------------|
| AWS service with a native Stacktape type | Native resource (gives you [`connectTo`](/configuration/connecting-resources), [referenceable parameters](/configuration/referenceable-parameters), [alarms](/observability/alarms), [overrides](/configuration/overrides-and-escape-hatches)) |
| One or two standalone CloudFormation resources | [`cloudformationResources`](/resources/advanced/raw-cloudformation-resources) (no extra dependencies or files) |
| Change a property on a Stacktape-managed resource | [Overrides](/configuration/overrides-and-escape-hatches) |
| Multi-resource AWS pattern or CDK L2/L3 construct | `AwsCdkConstruct` |

## Prerequisites

Install `aws-cdk-lib` and `constructs` in your project (Stacktape resolves them from `node_modules` starting at `entryfilePath`):

```bash
npm install aws-cdk-lib constructs
```

Use pnpm, Yarn, or Bun if your project uses those instead.

## Basic example

Point `entryfilePath` to a `.ts` or `.js` file exporting a `Construct` subclass. Without `exportName`, Stacktape imports the default export.


Example (TypeScript):

```typescript
import { defineConfig, AwsCdkConstruct } from 'stacktape';
export default defineConfig(() => {
  const notifications = new AwsCdkConstruct({
    entryfilePath: './cdk/notification-topic.ts'
  });

  return {
    resources: {
      notifications
    }
  };
});
```


The construct file is a standard CDK v2 class extending `Construct` from `constructs`:

```typescript
import { Construct } from 'constructs';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';

export default class NotificationTopic extends Construct {
  constructor(scope: Construct, id: string) {
    super(scope, id);

    const topic = new sns.Topic(this, 'AlertTopic', {
      displayName: 'Application alerts'
    });

    topic.addSubscription(
      new subscriptions.EmailSubscription('ops@example.com')
    );
  }
}
```

Stacktape copies each `CfnOutput` into the stack's CloudFormation outputs. If you set `exportName` on a `CfnOutput`, Stacktape derives the export name from the stack name and output logical ID.

## Construct entry file

Two rules apply to `entryfilePath`:

1. **Extend `Construct`, not `Stack`.** Stacktape wraps your construct in its own internal CDK `Stack` during synthesis and rejects `Stack` subclasses. Move resources from an existing CDK `Stack` into a `Construct` subclass.
2. **Named exports require `exportName`.** Set it to the exact class name (`exportName` defaults to `"default"`).


Example (TypeScript):

```typescript
import { defineConfig, AwsCdkConstruct } from 'stacktape';
export default defineConfig(() => {
  const search = new AwsCdkConstruct({
    entryfilePath: './cdk/infrastructure.ts',
    exportName: 'SearchConstruct'
  });

  return {
    resources: {
      search
    }
  };
});
```


The corresponding construct file with a named export:

```typescript
import { Construct } from 'constructs';
import * as opensearch from 'aws-cdk-lib/aws-opensearchservice';

export class SearchConstruct extends Construct {
  constructor(scope: Construct, id: string) {
    super(scope, id);

    new opensearch.Domain(this, 'SearchDomain', {
      version: opensearch.EngineVersion.OPENSEARCH_2_11,
      capacity: {
        dataNodeInstanceType: 't3.small.search',
        dataNodes: 1
      }
    });
  }
}
```

## Passing props to constructs

Stacktape passes `constructProperties` to your construct's constructor as its third argument, `props`. You can include [resource parameters](/configuration/referenceable-parameters) such as `dataBucket.arn` directly. Use [`$Secret()`](/configuration/directives) for secrets.


Example (TypeScript):

```typescript
import { defineConfig, Bucket, AwsCdkConstruct, $Secret } from 'stacktape';
export default defineConfig(() => {
  const dataBucket = new Bucket({});

  const pipeline = new AwsCdkConstruct({
    entryfilePath: './cdk/data-pipeline.ts',
    constructProperties: {
      sourceBucketArn: dataBucket.arn,
      processingApiKey: $Secret('processing-api-key')
    }
  });

  return {
    resources: {
      dataBucket,
      pipeline
    }
  };
});
```


The construct receives these values through `props`:

```typescript
import { Construct } from 'constructs';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3n from 'aws-cdk-lib/aws-s3-notifications';
import { Duration } from 'aws-cdk-lib';

type DataPipelineProps = {
  sourceBucketArn: string;
  processingApiKey: string;
};

export default class DataPipeline extends Construct {
  constructor(scope: Construct, id: string, props: DataPipelineProps) {
    super(scope, id);

    const bucket = s3.Bucket.fromBucketArn(this, 'SourceBucket', props.sourceBucketArn);

    const processor = new lambda.Function(this, 'Processor', {
      runtime: lambda.Runtime.NODEJS_20_X,
      handler: 'index.handler',
      code: lambda.Code.fromInline('exports.handler = async () => {}'),
      timeout: Duration.minutes(5),
      environment: {
        API_KEY: props.processingApiKey
      }
    });

    bucket.addEventNotification(
      s3.EventType.OBJECT_CREATED,
      new s3n.LambdaDestination(processor)
    );
  }
}
```

## Limitations

Because Stacktape merges the construct as raw CloudFormation, it skips Stacktape's higher-level resource features:

- **No `connectTo`:** pass Stacktape resource values in via `constructProperties`. For Stacktape workloads calling CDK resources, set `environment` and `iamRoleStatements` manually.
- **No `$ResourceParam()`:** other Stacktape resources can't read outputs from an `AwsCdkConstruct`. Keep tightly coupled resources inside the same construct so CDK wires them directly.
- **No `overrides`:** edit the construct TypeScript/JavaScript code directly.
- **No local emulation:** `stacktape dev` synthesizes the construct and deploys its resources to AWS via CloudFormation.

## Comparison with raw CloudFormation

| Feature | CDK construct | `cloudformationResources` |
|---------|--------------|------------------------|
| Best for | Multi-resource patterns, L2/L3 constructs | One or two standalone AWS resources |
| Dependencies | `aws-cdk-lib` + `constructs` | None |
| Abstraction level | High (CDK L2/L3 with defaults) | Low (raw CF properties) |
| Setup | Separate file + package install | Inline in `stacktape.ts` |

## FAQ

### Can I use third-party CDK constructs from npm?

Yes. Install the package (such as `@aws-solutions-constructs/*` or an internal library) so it resolves from `entryfilePath`, and import it inside your construct file.

### How do I share values between Stacktape resources and a CDK construct?

Pass Stacktape resource ARNs or names into the construct through `constructProperties` (for example, `sourceBucketArn: dataBucket.arn`), then import them with `fromXxxArn()` or `fromXxxName()`. Going the other way isn't supported by `$ResourceParam()` or `connectTo`, so keep consuming resources in the same construct or configure `iamRoleStatements` manually.

### What is the difference between CDK constructs and custom resources?

CDK constructs synthesize standard AWS CloudFormation resources at deploy time. [Custom resources](/resources/advanced/custom-resources) run a Lambda function during stack create, update, and delete to call third-party APIs or run arbitrary provisioning code.

## API Reference


### Definition: `AwsCdkConstructProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/aws-cdk-construct` with definition name `AwsCdkConstructProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `entryfilePath` | yes | `string` | - |
| `constructProperties` | no | `unknown` | - |
| `exportName` | no | `string` | `default` |
