# AWS CDK Constructs

An `AwsCdkConstruct` resource synthesizes an AWS CDK construct and merges its CloudFormation resources and outputs into your Stacktape stack. Write a class extending `Construct` in TypeScript or JavaScript, point `entryfilePath` to the file, and optionally pass `exportName` and `constructProperties`.

## When to use

Use a CDK construct when you need an AWS service or multi-resource pattern that Stacktape does not have a built-in resource type for:

- **AWS services without a native Stacktape resource:** Cognito identity pools, IoT Core rules, AWS Glue jobs, and other AWS services that CDK covers.
- **Multi-resource patterns:** CDK L2 and L3 constructs wire up multiple related CloudFormation resources and IAM policies with defaults (for example, a KMS-encrypted service pipeline with its own roles and event rules).
- **Existing team constructs:** embed CDK constructs your team already maintains instead of running a separate CDK app alongside Stacktape.

## When NOT to use

Skip CDK constructs when a simpler option fits:

- **Stacktape has a native resource type.** Depending on the resource, you can use [`connectTo`](/configuration/connecting-resources), [referenceable parameters](/configuration/referenceable-parameters), [alarms](/observability/alarms), and [overrides](/configuration/overrides-and-escape-hatches). `AwsCdkConstruct` does not support any of those.
- **You only need one or two CloudFormation resources.** Use [`cloudformationResources`](/resources/advanced/raw-cloudformation-resources) instead. It needs no extra npm dependencies or separate files, which makes it simpler for a CloudWatch dashboard or an IAM role.
- **You want to change a property on a Stacktape-managed resource.** Use [overrides](/configuration/overrides-and-escape-hatches) to modify the generated CloudFormation properties directly.

| Need | Best option |
|------|-------------|
| AWS service with a native Stacktape type | Use the native resource |
| Single CloudFormation resource (e.g., CloudWatch dashboard) | `cloudformationResources` |
| Modify an existing Stacktape resource's CF properties | `overrides` |
| Multi-resource AWS pattern or CDK L2/L3 construct | `AwsCdkConstruct` |

## Prerequisites

Stacktape resolves `aws-cdk-lib` and `constructs` from your project's `node_modules` (starting from the directory of `entryfilePath`). Install both packages before deploying:

```bash
npm install aws-cdk-lib constructs
```

If you use pnpm, Yarn, or Bun, install them with your package manager instead.

## Basic example

Point `entryfilePath` to a `.ts` or `.js` file that exports a class extending `Construct`. Stacktape uses the default export when `exportName` is omitted.


Example (TypeScript):

```typescript
import { defineConfig, AwsCdkConstruct } from 'stacktape';
export default defineConfig(() => {
  const notifications = new AwsCdkConstruct({
    entryfilePath: './cdk/notification-topic.ts'
  });

  return {
    resources: { notifications }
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

Stacktape adds each `CfnOutput` to the stack's CloudFormation outputs. If you set `exportName` on the `CfnOutput`, Stacktape generates the export name from the stack name and the output's logical ID.

## Construct entry file

`entryfilePath` points to a `.ts` or `.js` file with your construct class. Two rules apply:

1. The exported class must extend `Construct` (from `constructs`), not `Stack`. Stacktape wraps your construct in its own internal CDK `Stack` during synthesis and rejects `Stack` subclasses. If you have existing CDK `Stack` code, move its resources into a `Construct` subclass.
2. When using a named export instead of a default export, set `exportName` to the exact exported class name (`exportName` defaults to `"default"`).


Example (TypeScript):

```typescript
import { defineConfig, AwsCdkConstruct } from 'stacktape';
export default defineConfig(() => {
  const search = new AwsCdkConstruct({
    entryfilePath: './cdk/infrastructure.ts',
    exportName: 'SearchConstruct'
  });

  return {
    resources: { search }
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

Use `constructProperties` to pass values to your construct's constructor as the third argument (`props`). You can use [`$ResourceParam()`](/configuration/directives) and [`$Secret()`](/configuration/directives) directives to pass values from other Stacktape resources.


Example (TypeScript):

```typescript
import { defineConfig, Bucket, AwsCdkConstruct } from 'stacktape';
export default defineConfig(() => {
  const dataBucket = new Bucket({});

  const pipeline = new AwsCdkConstruct({
    entryfilePath: './cdk/data-pipeline.ts',
    constructProperties: {
      sourceBucketArn: "$ResourceParam('dataBucket', 'arn')",
      processingApiKey: "$Secret('processing-api-key')"
    }
  });

  return {
    resources: { dataBucket, pipeline }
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

Because Stacktape synthesizes a CDK construct as raw CloudFormation, it doesn't integrate with Stacktape's higher-level resource features:

- **No `connectTo` support.** Pass Stacktape values into the construct through `constructProperties`. To grant a Stacktape workload access to a CDK-created resource, configure that workload's `environment` and `iamRoleStatements` manually.
- **No referenceable parameters.** [`$ResourceParam()`](/configuration/directives) cannot read outputs from an `AwsCdkConstruct`. If multiple resources need to share values from the construct, keep them inside the same CDK construct where CDK wires references directly.
- **No overrides.** `AwsCdkConstruct` does not support `overrides`. Edit the CDK construct code directly instead.
- **No local emulation.** During `stacktape dev`, Stacktape synthesizes the construct locally and deploys its resources through CloudFormation.

## Comparison with raw CloudFormation

Stacktape has two escape hatches for AWS resources it doesn't natively support.

| Feature | CDK construct | cloudformationResources |
|---------|--------------|------------------------|
| Best for | Multi-resource patterns, L2/L3 constructs | Single AWS resources |
| Dependencies | `aws-cdk-lib` + `constructs` | None |
| Abstraction level | High (CDK L2/L3 with defaults) | Low (raw CF properties) |
| Code reuse | Full CDK construct ecosystem | Copy-paste CF JSON |
| Setup effort | Separate file + dependency install | Inline in config |

For a CloudWatch dashboard or a single IAM role, [`cloudformationResources`](/resources/advanced/raw-cloudformation-resources) is simpler because it needs no extra dependencies or files. For a multi-resource setup like an AWS Glue ETL pipeline or IoT Core rule set with IAM roles wired together, a CDK construct saves work because L2/L3 constructs handle the wiring and defaults.

## FAQ

### Can I use existing CDK constructs from npm?

Yes. Install the construct library in your project so it's importable from `entryfilePath`, then import it (for example `@aws-solutions-constructs/*` or your own internal packages) the same way you would in a standalone CDK app.

### Can my CDK construct reference Stacktape-managed resources?

Yes, through `constructProperties`. Pass ARNs, names, or connection strings from Stacktape resources with `$ResourceParam()`, then import them inside your construct with CDK's `fromXxxArn()` or `fromXxxName()` methods. See [Passing props to constructs](#passing-props-to-constructs) above.

### Why doesn't connectTo work with a CDK construct?

`AwsCdkConstruct` doesn't support `connectTo`, so Stacktape doesn't generate IAM policies or environment variables for it. Configure `environment` and `iamRoleStatements` manually on workloads that need access to CDK-created resources, and pass Stacktape resource details into the construct through `constructProperties`.

### How do I pass values from a CDK construct to other Stacktape resources?

`$ResourceParam()` doesn't support `AwsCdkConstruct`. Keep consuming resources inside the same CDK construct so CDK can wire cross-resource references natively. Any `CfnOutput` defined in the construct appears in the stack's CloudFormation outputs.

### What is the difference between CDK constructs and custom resources?

CDK constructs synthesize standard AWS CloudFormation resources at deploy time. [Custom resources](/resources/advanced/custom-resources) run a Lambda function during stack create, update, and delete to execute arbitrary provisioning logic (such as calling third-party APIs). Use CDK constructs for AWS infrastructure and custom resources for deployment-lifecycle code.

### When should I use a CDK construct vs a native Stacktape resource?

Use a native Stacktape resource whenever one exists. Depending on the resource, you can use [`connectTo`](/configuration/connecting-resources), [`$ResourceParam()`](/configuration/referenceable-parameters), [alarms](/observability/alarms), and [overrides](/configuration/overrides-and-escape-hatches). Reserve CDK constructs for AWS services that Stacktape doesn't provide natively.

## API Reference


### Definition: `AwsCdkConstructProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/aws-cdk-construct` with definition name `AwsCdkConstructProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `entryfilePath` | yes | `string` | - |
| `constructProperties` | no | `unknown` | - |
| `exportName` | no | `string` | `default` |
