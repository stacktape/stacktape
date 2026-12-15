# Prebuilt Image

`prebuilt-image` packaging (`PrebuiltImagePackaging`) deploys an existing container image from Docker Hub, Amazon ECR, GitHub Container Registry, or a private registry without building anything. Use it when your CI already builds images, when running third-party software (Nginx, Redis, Envoy), or when sharing one image across multiple services with different `command` overrides.

Applies to [web services](/resources/compute/web-service), [private services](/resources/compute/private-service), [worker services](/resources/compute/worker-service), [multi-container workloads](/resources/compute/multi-container-workload), [batch jobs](/resources/compute/batch-job), and [AgentCore runtimes](/resources/ai/agentcore-runtime) (AgentCore uses only `image`; set its startup command inside the image).


If you want Stacktape to build from source on every deploy, use [`js-bundle`](/packaging/containers/js-bundle), [`buildpack`](/packaging/containers/buildpack), or [`dockerfile`](/packaging/containers/dockerfile). Pushing a new image to the same mutable tag will not trigger a rollout by itself; change the tag or digest in your config to roll out a new version.

## Basic example

Pass any valid image reference (Docker Hub short name, full ECR URL, or `ghcr.io/...`):


Example (TypeScript):

```typescript
import { defineConfig, WebService, PrebuiltImagePackaging } from 'stacktape';
export default defineConfig(() => {
  const webService = new WebService({
    packaging: new PrebuiltImagePackaging({
      image: 'httpd:latest'
    }),
    resources: {
      cpu: 0.25,
      memory: 512
    }
  });

  return {
    resources: {
      webService
    }
  };
});
```


## Private registry images

Amazon ECR in your AWS account needs no extra config: AWS ECS authenticates automatically via the task execution role.

For **non-ECR private registries on ECS**, store a JSON secret containing `username` and `password` in AWS Secrets Manager and pass its ARN in `repositoryCredentialsSecretArn`:

1. **In the Console:** Open **Configuration -> Secrets**, click **New secret**, save `{"username":"my-user","password":"my-token"}` as JSON, then open the secret and copy its **ARN**.
2. **Or via the CLI** with [`stacktape secret set`](/cli/secret-set):

```bash
stacktape secret set my-registry-creds --region eu-west-1 --value '{"username":"my-user","password":"my-token"}'
```

Reference the secret's full ARN (including account ID, region, and suffix) in your config:


Example (TypeScript):

```typescript
import { defineConfig, WebService, PrebuiltImagePackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new WebService({
    packaging: new PrebuiltImagePackaging({
      image: 'registry.example.com/my-org/my-app:v2.1.0',
      repositoryCredentialsSecretArn:
        'arn:aws:secretsmanager:us-east-1:123456789012:secret:my-registry-creds-AbCdEf'
    }),
    resources: {
      cpu: 0.5,
      memory: 1024
    }
  });

  return {
    resources: {
      api
    }
  };
});
```


## Overriding startup behavior

Container workloads (`PrebuiltImageCwPackagingProps`) support `command` (overrides Docker `CMD`) and `entryPoint` (overrides Docker `ENTRYPOINT`). [Batch jobs](/resources/compute/batch-job) (`PrebuiltImageBjPackagingProps`) support `image` and `command` only.

### Command override

Pass exec-form arguments as a string array:


Example (TypeScript):

```typescript
import { defineConfig, WorkerService, PrebuiltImagePackaging } from 'stacktape';
export default defineConfig(() => {
  const worker = new WorkerService({
    packaging: new PrebuiltImagePackaging({
      image: 'my-org/data-pipeline:v1.4.0',
      command: ['node', 'dist/worker.js', '--mode', 'batch']
    }),
    resources: {
      cpu: 1,
      memory: 2048
    }
  });

  return {
    resources: {
      worker
    }
  };
});
```


### Entrypoint override

When both `entryPoint` and `command` are set, `entryPoint` is the executable and `command` passes its arguments:


Example (TypeScript):

```typescript
import { defineConfig, PrivateService, PrebuiltImagePackaging } from 'stacktape';
export default defineConfig(() => {
  const internal = new PrivateService({
    packaging: new PrebuiltImagePackaging({
      image: 'my-org/api-server:v3.0.0',
      entryPoint: ['/app/entrypoint.sh'],
      command: ['--config', '/etc/app/config.yaml']
    }),
    resources: {
      cpu: 0.5,
      memory: 1024
    }
  });

  return {
    resources: {
      internal
    }
  };
});
```


## Multi-container workloads and batch jobs

In a [multi-container workload](/resources/compute/multi-container-workload), pair prebuilt sidecars (Envoy, Datadog agent, OpenTelemetry collector) with source-built application containers:


Example (TypeScript):

```typescript
import {
  defineConfig,
  MultiContainerWorkload,
  PrebuiltImagePackaging,
  JsBundleImagePackaging
} from 'stacktape';
export default defineConfig(() => {
  const app = new MultiContainerWorkload({
    containers: [
      {
        name: 'api',
        packaging: new JsBundleImagePackaging({
          entryfilePath: './src/server.ts'
        })
      },
      {
        name: 'envoy-proxy',
        packaging: new PrebuiltImagePackaging({
          image: 'envoyproxy/envoy:v1.28-latest',
          command: ['envoy', '-c', '/etc/envoy/envoy.yaml']
        })
      }
    ],
    resources: {
      cpu: 1,
      memory: 2048
    }
  });

  return {
    resources: {
      app
    }
  };
});
```


For private [batch job](/resources/compute/batch-job) images (since `repositoryCredentialsSecretArn` is not supported on batch jobs), push the image to Amazon ECR in your account or use [`dockerfile`](/packaging/containers/dockerfile).

## Image tagging strategy

In production, pin an image digest or enforce [tag immutability](https://docs.aws.amazon.com/AmazonECR/latest/userguide/image-tag-mutability.html) in your registry so a tag cannot silently move between builds:

| Strategy | Example | Tradeoff |
|---|---|---|
| Immutable tag or digest | `my-app:v1.2.3` or `my-app@sha256:...` | Reproducible rollouts; registry blocks overwrites when immutability is enabled. |
| `latest` / branch tag | `my-app:latest`, `my-app:main` | Convenient in dev, but mutable; pushing to the same tag does not trigger a Stacktape update. |

## FAQ

### How do I pull from a private registry?

For Amazon ECR in your account, ECS authenticates automatically. For other private registries on ECS, save a JSON secret (`username`, `password`) in **Configuration -> Secrets** (or `stacktape secret set`) and pass its ARN in `repositoryCredentialsSecretArn`. Batch jobs and AgentCore do not support `repositoryCredentialsSecretArn`.

### What's the difference between `command` and `entryPoint`?

`entryPoint` overrides Docker's `ENTRYPOINT` (the executable), while `command` overrides `CMD` (the arguments passed to it). Batch jobs support `command` only.

### How do I debug startup failures with a prebuilt image?

Open the service's **Logs** tab in the Console (or run [`stacktape logs`](/cli/logs), adding `--container` for multi-container workloads). Most startup crashes come from a mismatched port, a typo in `command`, missing environment variables, or a process that exits instead of staying in the foreground.

## API reference


### Definition: `PrebuiltImageCwPackagingProps`

Configures a pre-built container image.

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/deployment-artifacts` with definition name `PrebuiltImageCwPackagingProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `image` | yes | `string` | - |
| `command` | no | `Array<string>` | - |
| `entryPoint` | no | `Array<string>` | - |
| `repositoryCredentialsSecretArn` | no | `string` | - |
