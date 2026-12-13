# Prebuilt Image

Prebuilt image packaging deploys an existing container image from Docker Hub, Amazon ECR, GitHub Container Registry, or a private registry without building anything. Use it when your CI pipeline already builds and pushes images, or when running third-party software like Nginx, Redis, or Prometheus.

It applies to [web services](/resources/compute/web-service), [private services](/resources/compute/private-service), [worker services](/resources/compute/worker-service), [multi-container workloads](/resources/compute/multi-container-workload), and [batch jobs](/resources/compute/batch-job). [AgentCore runtimes](/resources/ai/agentcore-runtime) use only the `image` reference. Set their startup command in the image itself.

## Container packaging types

| Type | When to use |
|------|------------|
| [`js-bundle`](/packaging/containers/js-bundle) | JavaScript or TypeScript service with one entry file. Stacktape bundles it into a small image. |
| [`buildpack`](/packaging/containers/buildpack) | Any other language or framework. Stacktape detects the project and builds without a Dockerfile. |
| [`dockerfile`](/packaging/containers/dockerfile) | Full control over the build using your own Dockerfile and build context. |
| **`prebuilt-image`** (this page) | The image already exists in a registry; Stacktape skips the build. |

## When to use

Use `prebuilt-image` when:

- **Your CI/CD pipeline already builds images:** reference tagged images pushed by GitHub Actions, GitLab CI, or another pipeline instead of rebuilding in Stacktape.
- **You run third-party software:** pull images like `nginx`, `redis`, `postgres`, or `grafana/grafana` directly from a public registry.
- **Multiple services share one image:** reference the same image across resources with different `command` overrides.
- **You build with external tooling:** build with Bazel, Nix, or Kaniko and hand the pushed image to Stacktape.

## When NOT to use

- **You want Stacktape to build from source:** use [`js-bundle`](/packaging/containers/js-bundle), [`buildpack`](/packaging/containers/buildpack), or [`dockerfile`](/packaging/containers/dockerfile), which build and upload to a managed ECR repository.
- **You do not have an external registry or build pipeline yet:** letting Stacktape build from source avoids maintaining separate build infrastructure.
- **You want every deploy to track source changes automatically.** Stacktape uses the `image` reference you configure. Pushing a new build to the same tag leaves that reference unchanged. To roll out a new version, change the tag or digest in your config and deploy.

## Basic example

The smallest valid configuration references a public image by name and tag:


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
    resources: { webService }
  };
});
```


The `image` property accepts any valid container image reference: a Docker Hub short name (`httpd:latest`), a full registry URL (`123456789012.dkr.ecr.us-east-1.amazonaws.com/my-repo:v1.2.3`), or a GitHub Container Registry path (`ghcr.io/my-org/my-app:main`).

## Private registry images

For ECS services that pull from a private registry outside ECR, store your credentials in AWS Secrets Manager and reference the secret ARN via `repositoryCredentialsSecretArn`. The secret must be a JSON object with `username` and `password` keys.

Create the secret with [`stacktape secret set`](/cli/secret-set), passing the secret name and `--value` (or `--file`):

```bash
stacktape secret set my-registry-creds --region eu-west-1 --value '{"username":"my-user","password":"my-token"}'
```

Use the ARN of the secret you created, including its region, account ID and suffix. Replace the sample ARN below with yours.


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
    resources: { api }
  };
});
```


AWS ECS uses that secret's `username` and `password` when pulling the image.

Amazon ECR does not need `repositoryCredentialsSecretArn`: AWS ECS authenticates to ECR in your account through the task execution role. Use `repositoryCredentialsSecretArn` only for non-ECR private registries.

## Overriding startup behavior

You can override the image's default startup instructions without rebuilding it. The `command` and `entryPoint` properties map directly to Docker's `CMD` and `ENTRYPOINT` concepts.

### Command override

The `command` property overrides the image's `CMD` instruction. Use this to pass different arguments or run an alternative script:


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
    resources: { worker }
  };
});
```


`command` takes a string array where each element is a separate argument, matching Docker's exec-form `CMD ["arg1", "arg2"]`.

### Entrypoint override

The `entryPoint` property overrides the image's `ENTRYPOINT` instruction. This is useful when you need to wrap the default process with an init script or switch the executable entirely:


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
    resources: { internal }
  };
});
```


When both `entryPoint` and `command` are set, `entryPoint` is the executable and `command` passes its arguments, matching Docker's `ENTRYPOINT` and `CMD` model.

Container workloads (`PrebuiltImageCwPackagingProps`) support `image`, `command`, `entryPoint`, and `repositoryCredentialsSecretArn`. Batch jobs (`PrebuiltImageBjPackagingProps`) support `image` and `command` only.

## Multi-container workloads

When using prebuilt images in a [multi-container workload](/resources/compute/multi-container-workload), each container specifies its own packaging independently. This lets you combine prebuilt third-party images (like a sidecar proxy) with application containers built from source:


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
    resources: { app }
  };
});
```


This pattern is common for adding observability sidecars (Datadog agent, OpenTelemetry collector), reverse proxies (Envoy, Nginx), or log forwarders alongside your application container.

## Batch jobs

[Batch jobs](/resources/compute/batch-job) support only `image` and `command` on `prebuilt-image`. Because `entryPoint` and `repositoryCredentialsSecretArn` are not supported on batch jobs, you cannot pull from non-ECR private registries that require username/password credentials.

For a private batch-job image, push it to Amazon ECR in your account (the task execution role authenticates automatically) or use [`dockerfile`](/packaging/containers/dockerfile) packaging.

## Image tagging strategy

In production, use an image digest or a tag your registry prevents anyone from overwriting. A version number or commit SHA in a tag makes changes easy to review, but the tag can still move unless you enforce [tag immutability](https://docs.aws.amazon.com/AmazonECR/latest/userguide/image-tag-mutability.html).

| Strategy | Example | Tradeoff |
|----------|---------|----------|
| Immutable tags | `my-app:v1.2.3` or `my-app:abc1234` | The registry rejects attempts to overwrite the tag. |
| `latest` tag | `my-app:latest` | Convenient in dev, but mutable: the same tag can point to different builds over time. |
| Branch-based tags | `my-app:main` | Useful for staging branches, still mutable. |

For rollout behavior when the image tag changes, see the target resource page ([web service](/resources/compute/web-service), [worker service](/resources/compute/worker-service)).

## FAQ

### When should I use prebuilt image vs letting Stacktape build the image?

Use `prebuilt-image` when the image already exists in a registry (built by external CI, pulled from a public registry, or shared across services). Use [`js-bundle`](/packaging/containers/js-bundle), [`buildpack`](/packaging/containers/buildpack), or [`dockerfile`](/packaging/containers/dockerfile) when you want Stacktape to build and push from source during deployment.

### How do I pull from a private registry?

For an ECS service, store a JSON object with `username` and `password` keys in AWS Secrets Manager and pass its ARN in `repositoryCredentialsSecretArn`. Public images need no credentials, and ECS authenticates to Amazon ECR in your account through the task execution role. Batch jobs and AgentCore runtimes do not use `repositoryCredentialsSecretArn`. For private batch-job images, push to ECR or use [`dockerfile`](/packaging/containers/dockerfile).

### What's the difference between command and entryPoint?

`command` overrides the image's Docker `CMD` (typically the arguments passed to the main process). `entryPoint` overrides `ENTRYPOINT` (the executable itself). When both are set, `entryPoint` is the executable and `command` supplies its arguments.

### How do I debug startup failures with a prebuilt image?

Run [`stacktape logs`](/cli/logs) with the resource name (plus `--container` for multi-container workloads). Common causes are a mismatched port, a typo in `command`, missing environment variables, or a process that exits immediately instead of staying alive (always-on services need a long-running foreground process).

### Can I use the same prebuilt image across multiple Stacktape resources?

Yes. Multiple resources can reference the same image tag and override `command` to run different roles (API server, worker, migration runner) from one build.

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
