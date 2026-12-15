# Overrides and Escape Hatches

Stacktape compiles your config into an AWS CloudFormation template. Check a resource's native properties first (such as `memory` on a [Lambda function](/resources/compute/lambda-function)). When you need a CloudFormation property Stacktape doesn't expose, or an AWS resource type it doesn't include, use one of four escape hatches without leaving your project:

- **Overrides**: set static CloudFormation properties on a resource's generated children (for example, RDS engine parameters).
- **Transforms**: run a TypeScript function on a child resource's generated `Properties` to append to an array, delete a key, or compute a value.
- **Raw CloudFormation resources**: add a single AWS resource Stacktape doesn't have a built-in type for (such as a CloudWatch dashboard or SES configuration set).
- **AWS CDK constructs**: add several interrelated AWS resources when raw CloudFormation gets verbose.


Stacktape validates override target names, but it doesn't validate every CloudFormation property value. Overrides and transforms also depend on the shape of Stacktape's generated child resources, which can change across major versions. Inspect the compiled template with `stacktape synth` before deploying.

## Understanding child resources

Each Stacktape resource generates one or more CloudFormation resources, called child resources. A Lambda function creates an `AWS::Lambda::Function`, an `AWS::IAM::Role`, and an `AWS::Logs::LogGroup`. A [web service](/resources/compute/web-service) creates an ECS task definition, an ECS service, IAM roles, security groups, and an HTTP API Gateway by default (or a load balancer if you configure one).

Overrides and transforms target a child resource by its CloudFormation logical ID: the key under `Resources` in the generated template. That ID combines your resource's PascalCase name with the child kind, so a Lambda function named `api` owns `ApiFunction`.

### Finding child resource names

For a deployed stage, open **Projects** in the Stacktape Console, select your project and stage, click the resource, and open its **AWS** tab. Every CloudFormation child resource is listed with its logical ID, AWS type, and physical ID; click any row to expand its deployed CloudFormation properties.


Before deploying (or from a terminal), run [`stacktape synth`](/cli/synth) to write `compiled-template.yaml` locally, or [`stacktape status`](/cli/info-stack) for a deployed stack:

```bash
stacktape synth --stage dev --region eu-west-1
```

```bash
stacktape status --stage dev --region eu-west-1
```

### Common child resource names

Replace the PascalCase prefix (`Api`, `Db`, `Uploads`, `MainTable`) with your resource's name.

| Stacktape resource type | Logical ID of the child resource | AWS resource type |
|---|---|---|
| Lambda function `api` | `ApiFunction` | `AWS::Lambda::Function` |
| Lambda function `api` | `ApiRole` | `AWS::IAM::Role` |
| Lambda function `api` | `ApiLogGroup` | `AWS::Logs::LogGroup` |
| Web service `api` | `ApiTaskDefinition` | `AWS::ECS::TaskDefinition` |
| Web service `api` | `ApiRole` | `AWS::IAM::Role` |
| Relational database `db` | `DbDbInstance` | `AWS::RDS::DBInstance` |
| Relational database `db` | `DbDbParameterGroup` | `AWS::RDS::DBParameterGroup` |
| Bucket `uploads` | `UploadsBucket` | `AWS::S3::Bucket` |
| DynamoDB table `mainTable` | `MainTableGlobalTable` | `AWS::DynamoDB::GlobalTable` |
| HTTP API Gateway `api` | `ApiApi` | `AWS::ApiGatewayV2::Api` |

The children a resource generates depend on its configuration. If an override targets a logical ID the resource doesn't own, Stacktape rejects it and prints the valid IDs.

## Overrides

`overrides` maps each child logical ID (such as `ApiFunction`) to an object of CloudFormation properties applied on top of what Stacktape generates.

Paths start inside the child's `Properties` object: write `ReservedConcurrentExecutions`, not `Properties.ReservedConcurrentExecutions`. Stacktape rejects the extra `Properties.` prefix except on custom resources and types with a property named `Properties`. Use either nested objects or dot notation (such as `TimeToLiveSpecification.Enabled`). Under RDS `Parameters` or OpenSearch `AdvancedOptions`, everything after the first dot is treated as a single map key.

### Basic override example

This sets reserved concurrency on `ApiFunction` to show how targeting works (for this specific setting, you can use `reservedConcurrency: 100` directly on the Lambda function):


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    overrides: {
      ApiFunction: {
        ReservedConcurrentExecutions: 100
      }
    }
  });

  return {
    resources: {
      api
    }
  };
});
```


Example (YAML):

```yaml
resources:
  api:
    type: function
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: ./src/handler.ts
    overrides:
      ApiFunction:
        ReservedConcurrentExecutions: 100
```


### Override with nested properties

Use dot notation or nested objects for nested CloudFormation properties. This enables DynamoDB TTL on `MainTableGlobalTable`:


Example (TypeScript):

```typescript
import { defineConfig, DynamoDbTable } from 'stacktape';
export default defineConfig(() => {
  const mainTable = new DynamoDbTable({
    primaryKey: { partitionKey: { name: 'id', type: 'string' } },
    overrides: {
      MainTableGlobalTable: {
        'TimeToLiveSpecification.Enabled': true,
        'TimeToLiveSpecification.AttributeName': 'expiresAt'
      }
    }
  });

  return {
    resources: {
      mainTable
    }
  };
});
```


Example (YAML):

```yaml
resources:
  mainTable:
    type: dynamo-db-table
    properties:
      primaryKey:
        partitionKey:
          name: id
          type: string
    overrides:
      MainTableGlobalTable:
        TimeToLiveSpecification.Enabled: true
        TimeToLiveSpecification.AttributeName: expiresAt
```


Nested objects work the same way. This configures PostgreSQL engine parameters on `DbDbParameterGroup` (see the [AWS RDS parameter group docs](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_WorkingWithDBInstanceParamGroups.html) for valid names):


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';
export default defineConfig(() => {
  const db = new RelationalDatabase({
    credentials: { masterUserPassword: $Secret('db-password') },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    }),
    overrides: {
      DbDbParameterGroup: {
        Parameters: {
          max_connections: '200',
          shared_buffers: '256MB'
        }
      }
    }
  });

  return {
    resources: {
      db
    }
  };
});
```


### S3 bucket override example


Example (TypeScript):

```typescript
import { defineConfig, Bucket } from 'stacktape';
export default defineConfig(() => {
  const uploads = new Bucket({
    overrides: {
      UploadsBucket: {
        PublicAccessBlockConfiguration: {
          BlockPublicAcls: true,
          BlockPublicPolicy: true,
          IgnorePublicAcls: true,
          RestrictPublicBuckets: true
        }
      }
    }
  });

  return {
    resources: {
      uploads
    }
  };
});
```


## Transforms

`transforms` is available in TypeScript configs. Each entry is a function that receives the child resource's generated `Properties` object and returns the replacement `Properties` object:

```typescript
type CfResourceTransform = (props: Record<string, any>) => Partial<Record<string, any>>;
```

Use a transform when you need to append to an existing array (layers, environment variables, mount points), remove a generated key, or compute a value from existing properties.

### Basic transform example

This appends a Lambda layer ARN without overwriting layers Stacktape already configured (a plain override would replace `Layers` completely):


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    transforms: {
      ApiFunction: (props: any) => ({
        ...props,
        Layers: [
          ...(props.Layers || []),
          'arn:aws:lambda:eu-west-1:123456789012:layer:my-shared-utils:3'
        ]
      })
    }
  });

  return {
    resources: {
      api
    }
  };
});
```


### Transform for container workloads

This adds file descriptor limits (`nofile`) to every container in `ApiTaskDefinition`, useful for WebSocket servers and connection pools that hit Linux's default limit:


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/server.ts'
    }),
    resources: { cpu: 0.5, memory: 1024 },
    transforms: {
      ApiTaskDefinition: (props: any) => ({
        ...props,
        ContainerDefinitions: props.ContainerDefinitions.map((container: any) => ({
          ...container,
          Ulimits: [{ Name: 'nofile', SoftLimit: 65536, HardLimit: 65536 }]
        }))
      })
    }
  });

  return {
    resources: {
      api
    }
  };
});
```


## Overrides vs transforms

| Aspect | Overrides | Transforms |
|---|---|---|
| Syntax | Static key-value pairs | TypeScript function |
| Config format | TypeScript and YAML | TypeScript only |
| Use case | Set known property values | Append to arrays, remove keys, or compute values |
| Merge behavior | Recursively merges existing top-level objects; directly assigned arrays replace their target | Replaces `Properties` with the object you return |
| Validation | Checks target logical ID and `Properties.` prefix; doesn't check CloudFormation values | Checks return value is an object; doesn't check CloudFormation values |

## Raw CloudFormation resources

Use the top-level `cloudformationResources` property to add any AWS CloudFormation resource directly to your stack. Each key becomes its CloudFormation logical ID, and its value uses standard `Type` and `Properties` fields from the [AWS CloudFormation Resource Reference](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/aws-template-resource-type-ref.html).


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  $CfResourceParam,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const processor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/processor.ts'
    }),
    environment: { TOPIC_ARN: $CfResourceParam('AlertTopic', 'TopicArn') }
  });

  return {
    resources: {
      processor
    },
    cloudformationResources: {
      AlertTopic: {
        Type: 'AWS::SNS::Topic',
        Properties: {
          TopicName: 'alert-notifications',
          DisplayName: 'Alert Notifications'
        }
      }
    }
  };
});
```


### Referencing resources in both directions

- **From Stacktape to raw CloudFormation**: use [`$CfResourceParam`](/configuration/directives) with the logical ID and attribute name, such as `$CfResourceParam('AlertTopic', 'TopicArn')`. For the value CloudFormation's `Ref` returns, pass the attribute name (like `FunctionName` or `BucketName`) rather than `Ref`. Passing an unknown attribute fails validation and prints the accepted names.
- **From raw CloudFormation to Stacktape**: use [`$ResourceParam`](/configuration/referenceable-parameters) (for example, `$ResourceParam('processor', 'arn')`) and `$CfResourceParam` inside `cloudformationResources`.
- **Ordering**: add CloudFormation's `DependsOn` (for example, `DependsOn: ['AlertTopic']`) when one raw resource must be created after another.

### Limitations

Raw CloudFormation resources merge into the template as-is:

- No automatic IAM permissions or [`connectTo`](/configuration/connecting-resources) wiring (environment variables and security group rules are up to you).
- Invalid CloudFormation properties fail only when AWS deploys the template.
- Changing replacement-sensitive properties replaces the AWS resource instead of updating it in place.

See [Raw CloudFormation resources](/resources/advanced/raw-cloudformation-resources) for more patterns.

## AWS CDK constructs

When you need several interrelated AWS resources with shared logic (a CloudWatch dashboard with dynamic widgets, VPC peering, or a complex Step Functions workflow), embed an [AWS CDK](https://aws.amazon.com/cdk/) construct using `AwsCdkConstruct`. For a single AWS resource, `cloudformationResources` has less setup overhead.

Write a construct class extending `Construct` from `constructs`:

```typescript
// cdk/monitoring.ts
import { Construct } from 'constructs';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';

export class MonitoringDashboard extends Construct {
  constructor(scope: Construct, id: string, props: { functionName: string }) {
    super(scope, id);

    new cloudwatch.Dashboard(this, 'Dashboard', {
      dashboardName: `${props.functionName}-metrics`,
      widgets: [
        [
          new cloudwatch.GraphWidget({
            title: 'Invocations',
            left: [
              new cloudwatch.Metric({
                namespace: 'AWS/Lambda',
                metricName: 'Invocations',
                dimensionsMap: { FunctionName: props.functionName }
              })
            ]
          })
        ]
      ]
    });
  }
}
```

Then wire it into your Stacktape config:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  AwsCdkConstruct,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    })
  });

  const monitoring = new AwsCdkConstruct({
    entryfilePath: './cdk/monitoring.ts',
    exportName: 'MonitoringDashboard',
    constructProperties: {
      functionName: api.name
    }
  });

  return {
    resources: {
      api,
      monitoring
    }
  };
});
```


`AwsCdkConstruct` takes `entryfilePath` (required), `exportName` (optional, defaults to `"default"`), and `constructProperties` (optional object passed as the third constructor argument; accepts `$ResourceParam` and `$CfResourceParam`). See [AWS CDK constructs](/resources/advanced/aws-cdk-constructs) for the full reference.

## Inspecting the generated template

Run [`stacktape synth`](/cli/synth) to inspect `compiled-template.yaml` before deploying:

```bash
stacktape synth --stage dev --region eu-west-1
```

A clean `synth` confirms your overrides and transforms applied to the right targets, but CloudFormation still validates AWS property values at deploy time. After deploying, you can also inspect each child resource's deployed properties on its **AWS** tab in the Console.

## FAQ

### Will overrides break when Stacktape updates?

They can if a major Stacktape version changes a child resource's structure. Pin your Stacktape version in production and run `stacktape synth` after upgrading to check that your overrides still match.

### What attributes can I reference with $CfResourceParam?

Pass the attribute name that CloudFormation's `Ref` returns (such as `FunctionName` for `AWS::Lambda::Function` or `BucketName` for `AWS::S3::Bucket`), not the literal string `Ref`. Unknown attribute names fail validation with the list of accepted names.

### Do raw CloudFormation resources get automatic IAM permissions?

No. Define your own `AWS::IAM::Role` or `AWS::IAM::Policy` in `cloudformationResources`, or extend a Stacktape-managed role with an override or transform.

### Can I override resources conditionally based on the stage?

Yes. Destructure `stage` in `defineConfig(({ stage }) => ...)` and include overrides only for matching stages (for example, adding RDS `MonitoringInterval` only when `stage === 'production'`).
