# Overrides and Escape Hatches

Stacktape compiles your configuration into an AWS CloudFormation template. When you need a CloudFormation property Stacktape doesn't expose, or an AWS resource type Stacktape doesn't include, overrides, transforms, raw CloudFormation resources, and AWS CDK constructs let you reach the template directly without leaving your project.

## Why this exists

Use a native property when one exists. If it doesn't, you can still deploy the change with the rest of the stack and inspect it with `stacktape synth`.

## When to use escape hatches

- **Overrides** set a CloudFormation property to a known value, such as an RDS engine parameter.
- **Transforms**: modify generated CloudFormation properties with a TypeScript function (append to an array, remove a key, or compute a value from existing properties).
- **Raw CloudFormation resources**: add a single AWS resource type Stacktape doesn't have a built-in type for (for example, a CloudWatch dashboard or an SES configuration set).
- **AWS CDK constructs**: add multiple interrelated AWS resources with complex wiring that would be verbose in raw CloudFormation.

## When NOT to use escape hatches

Check the resource's native properties first, such as `memory` on a [Lambda function](/resources/compute/lambda-function). Stacktape checks the override target but doesn't validate every CloudFormation value. Overrides and transforms can also break if the underlying resource layout changes.

## Understanding child resources

Each Stacktape resource generates one or more CloudFormation resources, called child resources. A Lambda function creates an `AWS::Lambda::Function`, an `AWS::IAM::Role`, and an `AWS::Logs::LogGroup`. A [web service](/resources/compute/web-service) creates an ECS task definition, an ECS service, IAM roles, and security groups. It uses HTTP API Gateway by default and creates a load balancer if you configure one.

Overrides and transforms target a child resource by its CloudFormation logical ID: the key under `Resources` in the generated template. That ID combines the Stacktape resource's PascalCase name with the child kind, so a Lambda function named `api` owns `ApiFunction`.

### Finding child resource names

Run [`stacktape synth`](/cli/synth) to generate the CloudFormation template locally and find the logical ID of the child resource you want to change:

```bash
stacktape synth --stage dev --region eu-west-1
```

This writes a `compiled-template.yaml` file. Use it to verify that your overrides produce the expected CloudFormation properties. For a deployed stack, [`stacktape status`](/cli/info-stack) lists the child resources too:

```bash
stacktape status --stage dev --region eu-west-1
```

### Common child resource names

The table below lists commonly overridden child resources of a resource named `api` (or `db`, `uploads`, `mainTable`). Replace the first part of the logical ID with the PascalCase name of your resource.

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


> **Warning:** The table above is not exhaustive, and the children of a resource depend on its configuration. An override whose target is not a child of the resource is rejected, and the error lists the valid logical IDs.


## Overrides

The `overrides` property sets CloudFormation properties on a resource's child resources. Each key is a child logical ID (such as `ApiFunction`), and its value is an object of CloudFormation properties to apply on top of what Stacktape generates.

Paths start inside the child's `Properties` object. Write `ReservedConcurrentExecutions` instead of `Properties.ReservedConcurrentExecutions`. Stacktape rejects the extra prefix except on custom resources and types with a property named `Properties`. For nested properties, use a nested object or a path such as `TimeToLiveSpecification.Enabled`. When setting a scalar under RDS `Parameters` or OpenSearch `AdvancedOptions`, Stacktape treats everything after the first dot as a single map key.

### Basic override example

This example sets reserved concurrency on `ApiFunction` to illustrate how to target a child resource. For this setting you can also use `reservedConcurrency: 100` directly on the Lambda function.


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

  return { resources: { api } };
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

Use dot notation or a nested object for nested CloudFormation properties. This enables DynamoDB TTL on `MainTableGlobalTable`:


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

  return { resources: { mainTable } };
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


A nested object works the same way. This example configures an RDS parameter group:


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

  return { resources: { db } };
});
```


`DbDbParameterGroup` is the database's `AWS::RDS::DBParameterGroup` child resource, and `Parameters` sets engine parameters for that PostgreSQL version and instance family. See the [AWS RDS parameter group documentation](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_WorkingWithDBInstanceParamGroups.html) for valid parameter names.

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

  return { resources: { uploads } };
});
```


## Transforms

Transforms are TypeScript functions that receive the generated CloudFormation `Properties` object of a child resource and return the replacement properties object. Use them when you need to append to an array, remove a key, or compute a value from what Stacktape already generated.

Resource transforms require a TypeScript config. In YAML, use `overrides` for static values.

### How transforms work

Each transform receives the child resource's `Properties` object and must return a `Properties` object:

```typescript
type CfResourceTransform = (props: Record<string, any>) => Partial<Record<string, any>>;
```

### Basic transform example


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

  return { resources: { api } };
});
```


This appends a Lambda layer ARN to whatever layers Stacktape already configured. A plain override would replace the entire `Layers` array instead.

### Transform for container workloads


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

  return { resources: { api } };
});
```


The `ApiTaskDefinition` transform adds file descriptor limits (`nofile`) to every container in the ECS task definition, which helps WebSocket servers and connection pools that hit Linux's default limit.

### When to use transforms over overrides

Use a transform when you need to append to an existing array (layers, environment variables, mount points), remove a generated key, or compute a value from existing properties. Use an override when you already know the exact value you want to set.

## Overrides vs transforms

| Aspect | Overrides | Transforms |
|---|---|---|
| Syntax | Static key-value pairs | TypeScript function |
| Config format | TypeScript and YAML | TypeScript only |
| Use case | Set known property values | Compute, append, remove, or conditionally modify |
| Merge behavior | Recursive merge for existing top-level objects; directly assigned arrays replace their target | Replaces `Properties` with the object you return |
| Validation | Target logical ID and `Properties.` prefix are checked; CloudFormation values are not | Returned value must be an object; CloudFormation values are not checked |

## Raw CloudFormation resources

The top-level `cloudformationResources` property adds any AWS CloudFormation resource directly to your stack. Use it for AWS services Stacktape doesn't have a built-in resource type for, such as a custom CloudWatch dashboard or a Secrets Manager resource.

Raw CloudFormation resources are merged into the template as-is. They don't get automatic IAM permissions or [`connectTo`](/configuration/connecting-resources) wiring.

### Adding a raw CloudFormation resource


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
    resources: { processor },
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


Each key in `cloudformationResources` (such as `AlertTopic`) becomes the CloudFormation logical ID, and its value uses standard CloudFormation `Type` and `Properties` fields from the [AWS CloudFormation Resource Reference](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/aws-template-resource-type-ref.html).

### Referencing CloudFormation resources from Stacktape

Use [`$CfResourceParam`](/configuration/directives) to read attributes from raw CloudFormation resources: `$CfResourceParam('AlertTopic', 'TopicArn')` returns the SNS topic ARN. Valid attribute names depend on the CloudFormation resource type (see the [AWS CloudFormation Resource Reference](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/aws-template-resource-type-ref.html)).

To get the value CloudFormation's `Ref` returns, pass that attribute's name rather than `Ref`: for example, `FunctionName` for `AWS::Lambda::Function` or `BucketName` for `AWS::S3::Bucket`. Passing an unknown attribute fails validation and prints the accepted names.

### Referencing Stacktape resources from CloudFormation

Inside `cloudformationResources`, use [`$ResourceParam`](/configuration/referenceable-parameters) to read attributes of Stacktape-managed resources (for example, `$ResourceParam('processor', 'arn')`) and `$CfResourceParam` to reference other raw CloudFormation resources. Both directives can be imported from `stacktape`.

### DependsOn for ordering

Add CloudFormation's `DependsOn` property (for example, `DependsOn: ['AlertTopic']`) on a raw resource when it must be created after another resource.

### Limitations of raw CloudFormation resources

- **No automatic IAM permissions**: you must define roles and policies yourself.
- **No `connectTo` support**: environment variables and security group rules aren't wired automatically.
- **No Stacktape-level validation**: invalid CloudFormation properties fail only when AWS deploys the template.
- **Replacement risk**: changing certain CloudFormation properties replaces the resource instead of updating it in place.

For more patterns, see [Raw CloudFormation resources](/resources/advanced/raw-cloudformation-resources).

## AWS CDK constructs

When raw CloudFormation gets too verbose, embed an [AWS CDK](https://aws.amazon.com/cdk/) construct using the `AwsCdkConstruct` resource type. Write a construct class in TypeScript or JavaScript, and Stacktape synthesizes and deploys it as part of your stack.

Reach for CDK constructs when you need several interrelated AWS resources with shared logic (a CloudWatch dashboard with dynamic widgets, VPC peering, or a complex Step Functions workflow). For a single AWS resource, `cloudformationResources` has less setup overhead.

### CDK construct example

First, write a construct class that extends `Construct` from the `constructs` package and uses AWS CDK modules from `aws-cdk-lib` as needed:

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

Then reference it in your Stacktape config:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  AwsCdkConstruct,
  $ResourceParam,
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
      functionName: $ResourceParam('api', 'name')
    }
  });

  return { resources: { api, monitoring } };
});
```


The `AwsCdkConstruct` class accepts three properties: `entryfilePath` (required, path to the file containing the construct class), `exportName` (optional, defaults to `"default"`, names the exported class), and `constructProperties` (optional, object passed as the third argument to the construct's constructor). Use `$ResourceParam` and `$CfResourceParam` inside `constructProperties` to pass dynamic values from other resources. For the full property reference and advanced patterns, see [AWS CDK constructs](/resources/advanced/aws-cdk-constructs).

## Inspecting the generated template

To verify that your overrides, transforms, and raw resources produce the expected CloudFormation output, use [`stacktape synth`](/cli/synth):

```bash
stacktape synth --stage dev --region eu-west-1
```

Inspect the resulting `compiled-template.yaml` before deploying. A successful `synth` doesn't guarantee that CloudFormation will accept every property value.

## Best practices

- **Check native properties first.** Use overrides only when the resource's API reference doesn't expose the setting you need.
- **Use transforms to edit arrays.** Appending with a transform preserves entries Stacktape generated; a plain override replaces the array.
- **Keep overrides minimal.** Each override depends on the shape of Stacktape's generated child resource, which can change across major versions.
- **Verify with `synth`.** CloudFormation property values inside overrides and transforms aren't validated until AWS deploys them, so inspect `compiled-template.yaml` first.
- **Use CDK constructs for multi-resource escape hatches.** Once you have more than two or three interrelated raw CloudFormation resources, CDK's typed APIs are easier to maintain.
- **Comment why the override is there.** The code shows what changed; future upgrades need to know why.

## FAQ

### Should I use overrides or transforms?

An object override for an existing top-level object recursively merges into it. A directly assigned array replaces that array, and a dot path sets its target. Nested arrays inside merged objects follow lodash merge semantics. Use transforms when you need to append to an array, remove generated keys, or compute values from existing properties.

### Can I use overrides and transforms in YAML configs?

Both YAML and TypeScript support `overrides`. Resource `transforms` require TypeScript and run during template synthesis.

### Will overrides break when Stacktape updates?

They can if a major Stacktape update changes how a child resource is structured. Pin your Stacktape version in production and run `stacktape synth` after upgrading to check that your overrides still match the generated template.

### What attributes can I reference with $CfResourceParam?

Pass the name of the value CloudFormation's `Ref` returns (such as `FunctionName` for `AWS::Lambda::Function` or `BucketName` for `AWS::S3::Bucket`), not the literal string `Ref`. Other valid attribute names depend on the resource type; unknown names fail with the list of accepted ones. See the [CloudFormation resource reference](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/aws-template-resource-type-ref.html).

### Do raw CloudFormation resources get automatic IAM permissions?

No. Add your own `AWS::IAM::Role` or `AWS::IAM::Policy` in `cloudformationResources`, or extend a Stacktape-managed role with an override or transform.

### When should I use a CDK construct instead of raw CloudFormation?

Use a CDK construct when you need multiple interrelated resources with cross-references or logic (a CloudWatch dashboard with dynamic widgets, VPC peering, or a complex Step Functions workflow). For a single resource such as an SNS topic or Secrets Manager secret, raw CloudFormation in `cloudformationResources` is simpler.

### Can I override resources conditionally based on the stage?

Yes. Destructure `stage` from the `defineConfig(({ stage }) => ...)` callback and include overrides conditionally. For example, add an RDS `MonitoringInterval` override only when `stage === 'production'`.
