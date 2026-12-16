# In-place code swap

Set `codeSwap: true` on a web service so `stacktape deploy` updates eligible code inside its running containers instead of waiting for a full ECS task replacement. It is off by default and works in any stage (including production) within the 10-task cap. Stacktape still builds and pushes a container image for every code change, so image fallback and rollback always stay available.


Example (TypeScript):

```typescript
import { defineConfig, JsBundleImagePackaging, WebService } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    codeSwap: true,
    packaging: new JsBundleImagePackaging({
      entryfilePath: 'src/server.ts'
    }),
    resources: {
      cpu: 0.25,
      memory: 1024
    },
    scaling: {
      minInstances: 1,
      maxInstances: 2
    }
  });

  return {
    resources: {
      api
    }
  };
});
```


In Stacktape's public deploy benchmarks, a code change to a Node.js service answers requests after about 4 seconds:


Deploy as usual (`stacktape deploy --stage production --region eu-west-1`). The first deploy installs the task supervisor using a normal image rollout; later code-only changes can swap inside the same tasks. The CLI prints whether it swapped code or fell back to an image deploy and why.


## Supported services

Code swap supports multiple opted-in web services per stack on **x86 Fargate**, behind the default HTTP API Gateway or an application load balancer (`loadBalancing.type: application-load-balancer`). Behind HTTP API Gateway, WebSockets aren't supported and SSE responses are buffered; use an application load balancer for them.

### Runtime and build requirements

- **Node.js**: uses `js-bundle` packaging. Dependencies are bundled or kept in an independent generated install in the image; changing installed dependencies triggers an image deploy.
- **Python**: uses standard `buildpack` packaging with a complete transitive `requirements.txt` lock where every dependency uses `==` and SHA-256 hashes (generate with `uv pip compile requirements.in --generate-hashes --output-file requirements.txt`). Builds enforce `--require-hashes`; an incomplete lock falls back to an image deploy with a CLI explanation.
  - Swap identity includes a hash of the installed virtualenv, interpreter, and system libraries, so any change there triggers an image deploy.
  - Python source swaps require no local/URL dependencies, no custom build/install commands, no custom Railpack config, no self-installed or compiled source, and a startup command that directly runs `uvicorn`, `gunicorn`, or `python` (no shell command chains or absolute `/app` source paths).
  - Read application files relative to the working directory, because an absolute `/app/...` path still reads files from the base image. Other Python dependency managers and packaging paths use image deploys.
- **Docker cache**: Python and Node.js with installed dependencies require local Docker caching; a registry-cache builder uses image deploys.
- **App requirements**: listen on `PORT`, allow a writable working directory, and keep child processes under the main process tree. Keep persistent state outside the process and local release directory.

### Fleet and scaling limits

- Each service's autoscaling maximum, scheduled overrides, and deployment surge must stay within **10 simultaneous tasks** (unknown bounds use images).
- `minimumHealthyPercent` must be `100`, and surge must allow at least one replacement task. With the default `200%` maximum, set `maxInstances: 5` or fewer. A 10-task desired count with no replacement headroom uses images even before the first swap.
- A custom CloudFormation transform that invalidates the protected role or capacity checks is refused before deployment. Fix the transform or remove `codeSwap: true`.

### Unsupported combinations (always use image deploys)

Configured `internalHealthCheck`, Network Load Balancers, blue/green deployments, side containers, tracing sidecars, remote sessions, EC2, arm64, source-dependent dependency installs, custom Dockerfiles, prebuilt images, Bun, and Deno all use image deploys. Remove `codeSwap: true` if you only need image deploys.

### Multi-service deploys

Stacktape prepares every changed opted-in service before switching any of them. If one changed service can't swap (or fails while switching), all changed services converge through image deploys. Unchanged services keep their running tasks during ordinary code deploys (repairing an interrupted operation can replace every opted-in service). Because services switch independently after preparation, there is no atomic switch across public endpoints, so keep APIs backward-compatible across adjacent versions.

## Memory and request failures

During a swap, **old and new processes share the task's memory**. A sudden memory spike in the new code can OOM-kill a candidate after it starts serving and fail in-flight requests. Memory screening and OOM score preferences reduce this risk, but don't isolate the processes or guarantee survival under extreme pressure.

Before starting a candidate, each task reads its kernel lifetime memory peak and checks:

```text
2 × 1.25 × peak + 64 MiB ≤ 0.9 × memory limit
```

If the peak is unreadable, the memory layout is unsupported, or the check fails, Stacktape uses an image deploy instead. So the app's peak may be about a third of the task's memory:


Because the lifetime peak includes startup, workers, caches, and overlap from earlier swaps, a successful swap can raise the peak enough that the next edit uses an image deploy. Increase `resources.memory` (for example from 512 to 1024 MiB), cut memory use, or let it fall back to image deploys.

## Completion and fallback

A small supervisor owns the HTTP port, starts the candidate, verifies reachability, switches new requests to it, and waits for the old process to drain and exit.

- **Drain window**: the old process gets up to **65 seconds** to finish in-flight HTTP requests (matching a normal image deploy's 35 s HTTP API drain or 30 s ALB deregistration delay plus 30 s stop timeout). It receives `SIGTERM` as soon as its last request finishes, so an idle swap doesn't wait. Requests still open after 65 seconds are closed, and the process gets its `stopTimeout` (default `2` s) to exit before being killed.
- **Reachability without ALB**: without an authored health check, **any complete HTTP response, including 500, counts as reachable**. There is no default application health check or fixed observation window.
- **Health checks behind an ALB**: the supervisor runs `GET` against `loadBalancing.properties.healthcheckPath` (default `/`) expecting status `200` within `healthcheckTimeout` (default `4` s), with up to 30 seconds to pass before switching. It re-checks right after switching, every second while the old process drains, and once more before completing. If a check fails, the task reverts to the old process and the deploy falls back to an image rollout.
- **When image deploys run instead**: dependency, environment, runtime, supervisor, or base config changes, `--full`, candidate failure, OOM, task replacement, or fleet changes all trigger an image deploy. Scaling without a new task revision keeps the committed swapped code (new tasks load it before reporting ready).
- **Success criteria**: the CLI reports success only after every current task completes, the fleet stays healthy and routable, old process trees exit (except one holding only long-lived connections), and release history is saved. If candidate cleanup can't be confirmed, the command fails and the next deploy repairs the service.

### WebSocket and SSE connections

WebSocket upgrades (`Upgrade` header) and Server-Sent Events (`Content-Type: text/event-stream`, ignoring parameters like `charset`, classified once response headers arrive) don't block a swap. Every other request, including streamed `text/plain` or NDJSON (such as AI SDK text streams), long polling, downloads, gRPC, and requests without response headers yet, counts as an ordinary request and keeps the old process draining.

When only WebSocket or SSE connections remain:

1. The swap completes and the CLI exits, reporting how many connections still run on the previous code.
2. Those connections stay on the old process until they close or hit the 65-second deadline, when WebSockets receive close code `1001` (going away), event streams end, and the old process exits after `stopTimeout`. (`EventSource` reconnects automatically; WebSocket clients need their own reconnect logic.)
3. While holding only long-lived connections, the old process is first in line for the kernel OOM killer and the swap can no longer revert to it. Redeploying within 65 seconds closes those connections early before the next candidate starts.

## Rollback, disabling and interrupted deploys

- **Rollback**: in the Console, open the stage's **Activity** tab and click **Roll back to this** on an earlier deploy, or run [`stacktape rollback`](/deployment-and-lifecycle/rollbacks). Rollback deploys that release's exact container image as a new task revision rather than reversing a swap. Artifact retention follows `deploymentConfig.previousVersionsToKeep`, while the current committed bundle stays available for replacement tasks.
- **Disabling**: set `codeSwap: false` (or remove it) and deploy to return to image-only deploys. [`stacktape delete`](/cli/delete) removes the runtime table and code bundles too.
- **Interrupted deploys & locking**: an opted-in stack holds its lock from the start of a deploy, rollback, or delete (since preparing a swap starts new code inside running tasks). Interrupting the CLI (`Ctrl+C` or cancelled CI) before stack changes aborts the prepared swap and releases the lock; interrupting afterward (or killing the process) leaves the lock until it expires (within 2 minutes). The next command waits, names the lock holder, and repairs any interrupted swap via an image deploy.
- **Security note**: the application has permission to write its own supervisor status (a compromised app could forge completion for its own task, though not the release record or another task's status). Bundles, images, release records, and task status all stay in your AWS account.
