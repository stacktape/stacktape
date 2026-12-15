# Buildpack for Containers

`buildpack` packaging (`BuildpackImagePackaging`) builds a container image from a project directory without a Dockerfile. Powered by [Railpack](https://railpack.com), Stacktape detects your language, framework, package manager, tool versions, and start command, builds the image, and uploads it to a managed ECR repository.

Applies to [web services](/resources/compute/web-service), [private services](/resources/compute/private-service), [worker services](/resources/compute/worker-service), [multi-container workloads](/resources/compute/multi-container-workload), [batch jobs](/resources/compute/batch-job), and [AgentCore runtimes](/resources/ai/agentcore-runtime).


## When to use

- **Use `buildpack`** for Python, Go, Rust, Java, PHP, Ruby, .NET, Elixir, or Node.js frameworks with their own build output (Next.js, Nuxt, Remix, Astro) that follow standard ecosystem conventions.
- **Use [`js-bundle`](/packaging/containers/js-bundle)** for a Node.js service with one entry file (smaller Alpine image).
- **Use [`dockerfile`](/packaging/containers/dockerfile)** when you need a specific base image, GPU drivers, multi-stage builds, or custom entrypoint control.
- **Use [`prebuilt-image`](/packaging/containers/prebuilt-image)** when the image already exists in a registry.

## Basic example

All properties are optional; `sourceDirectoryPath` defaults to the directory containing your Stacktape config file.


Example (TypeScript):

```typescript
import { defineConfig, WebService, BuildpackImagePackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new WebService({
    packaging: new BuildpackImagePackaging({
      sourceDirectoryPath: './api'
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


Example (YAML):

```yaml
resources:
  api:
    type: web-service
    properties:
      # stp-focus
      packaging:
        type: buildpack
        properties:
          sourceDirectoryPath: ./api
      # stp-end-focus
      resources:
        cpu: 0.5
        memory: 1024
```


Web services must listen on `$PORT`. Most detected start commands do; if yours does not, set `startCommand` (for example `uvicorn app.main:app --host 0.0.0.0 --port $PORT`).

## Supported languages and detection

Stacktape inspects `sourceDirectoryPath` for lockfiles and dependency manifests (`package.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `pyproject.toml`, `requirements.txt`, `Pipfile`, `Cargo.toml`, `go.mod`, `Gemfile`, `composer.json`, `mix.exs`, `*.csproj`, `deno.json`, `gleam.toml`), version files (`.nvmrc`, `.node-version`, `.python-version`, `.tool-versions`, `mise.toml`, `rust-toolchain.toml`), `Procfile`, `railpack.json`, and `.dockerignore`.

| Language | Package managers / build tools | Detected frameworks |
|---|---|---|
| Node.js | npm, pnpm, yarn, bun | Next.js, Astro, SvelteKit, Remix, Nuxt, TanStack, Nx, Angular; Vite and CRA SPAs served by Caddy |
| Python | pip, uv, poetry, pdm, pipenv | Django, FastAPI, Flask |
| PHP | Composer | Laravel (served by FrankenPHP) |
| Ruby | Bundler | Rails |
| Go | Go modules | |
| Rust | Cargo | |
| Java | Maven, Gradle | |
| .NET | dotnet | |
| Elixir | Mix | Phoenix |
| Deno, Gleam, Other | | C/C++, static sites, shell scripts |

Commit your lockfile: Ruby and Elixir builds fail without `Gemfile.lock` or `mix.lock`, and Bun fails if `bun.lock` does not match `package.json`.

## Properties

Every property overrides one part of the detected plan; conventional projects need none of them:

| Property | Purpose |
|---|---|
| `sourceDirectoryPath` | Directory to build, relative to your Stacktape config file (default `.`). |
| `startCommand` | Start command, run via `bash -c` in `/app`. |
| `buildCommand` | Build command run after dependencies install. |
| `installCommand` | Dependency install command (defaults to the package manager's locked install, such as `npm ci` or `uv sync --locked`). |
| `packages` | Tool versions installed via [mise](https://mise.jdx.dev) (for example `{ node: '22', pnpm: '10' }`). |
| `aptPackages` | Debian packages installed with `apt`, available at build and runtime. |
| `buildEnvironment` | Build-time variables passed as Docker build secrets (never stored in the image or build logs; changes trigger a rebuild). |
| `railpackConfig` | A [railpack.json](https://railpack.com/config/file) object merged over the detected plan (takes precedence over a `railpack.json` file). |

### Overriding commands


Example (TypeScript):

```typescript
import { defineConfig, WebService, BuildpackImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new BuildpackImagePackaging({
      sourceDirectoryPath: './api',
      installCommand: 'uv sync --locked --no-dev',
      buildCommand: 'python manage.py collectstatic --noinput',
      startCommand: 'gunicorn --bind 0.0.0.0:$PORT config.wsgi'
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


### Tool versions and system packages

Common system libraries (like `libpq` for PostgreSQL clients) are added automatically when a dependency requires them. Use `packages` and `aptPackages` for explicit versions or extra tools:


Example (TypeScript):

```typescript
import { defineConfig, WorkerService, BuildpackImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const renderer = new WorkerService({
    packaging: new BuildpackImagePackaging({
      sourceDirectoryPath: './renderer',
      packages: { node: '22', pnpm: '10' },
      aptPackages: ['ffmpeg']
    }),
    resources: {
      cpu: 1,
      memory: 2048
    }
  });

  return {
    resources: {
      renderer
    }
  };
});
```


### Build environment variables

Use `buildEnvironment` for private registry tokens or compile-time frontend URLs. For runtime variables, use the resource's `environment` property instead.


Example (TypeScript):

```typescript
import { defineConfig, WebService, BuildpackImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const web = new WebService({
    packaging: new BuildpackImagePackaging({
      sourceDirectoryPath: './web',
      buildEnvironment: [{ name: 'VITE_API_URL', value: 'https://api.example.com' }]
    }),
    resources: {
      cpu: 0.25,
      memory: 512
    }
  });

  return {
    resources: {
      web
    }
  };
});
```


### Railpack configuration

Use `railpackConfig` for custom steps, caches, or deploy settings. In a command list, `"..."` expands to the detected commands:


Example (TypeScript):

```typescript
import { defineConfig, WebService, BuildpackImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new BuildpackImagePackaging({
      sourceDirectoryPath: './api',
      railpackConfig: {
        steps: { build: { commands: ['...', 'npx prisma generate'] } }
      }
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


## How builds and caching work

1. Stacktape downloads a pinned, checksum-verified `railpack` binary on first use and runs `railpack prepare` locally (inside Docker on Windows) to generate the build plan.
2. Docker BuildKit builds the `linux/amd64` or `linux/arm64` image with a pinned Railpack frontend and pushes it to a managed ECR repository. Docker must be running.
3. On older Docker installs and GitHub-hosted runners without the [containerd image store](https://docs.docker.com/engine/storage/containerd/) (default on new Docker Engine 29 / Docker Desktop 4.34+ installs), Stacktape uses a managed Buildx container builder (`stacktape-builder`). Clear its cache with `docker buildx prune --builder stacktape-builder`.

If source files, the build plan, and `buildEnvironment` have not changed, Stacktape skips the rebuild (`.stacktape` is always ignored). On code-only edits, BuildKit reuses cached dependency layers, and CI builds share remote ECR caching just like [`dockerfile`](/packaging/containers/dockerfile).

## Image base and Python slim builds

By default, runtime images use Debian (trixie) with mise-installed runtimes.

For **Python projects using pip (`requirements.txt`) or uv (`uv.lock`)**, Stacktape builds on the official `python:<version>-slim` image instead (no mise; a FastAPI app is ~50 MB compressed):

- Installs into `/app/.venv` with [uv](https://docs.astral.sh/uv/) (keeping `pip` available; falls back to `pip` when `buildEnvironment` contains `PIP_*` variables like `PIP_INDEX_URL`).
- Automatically installs a C toolchain and headers (`libpq-dev`, etc.) and retries if a package lacks prebuilt wheels.
- Keeps `uv` in the runtime image only when `startCommand` invokes `uv` or `uvx`.
- Poetry, PDM, Pipenv, custom `packages`, `.tool-versions`/`mise.toml`, custom `installCommand`, or `railpackConfig` steps use the standard Railpack/mise build.

## Platform notes

- **Django migrations:** Stacktape strips `manage.py migrate` from Railpack's default Django start command so migrations run in a [deployment hook](/deployment-and-lifecycle/deployment-scripts-and-hooks) rather than on every container start. Override `startCommand` if you want it at startup.
- **Dev mode:** In `stacktape dev`, source changes rebuild the image (reusing cached dependency layers) and restart the container rather than bind-mounting.
- **Monorepos:** Only `sourceDirectoryPath` is sent to Docker. For JS/TS workspaces, point `sourceDirectoryPath` to the workspace root and target the service in `buildCommand`/`startCommand`. For multi-project .NET solutions, use [`dockerfile`](/packaging/containers/dockerfile) (detection expects a single `.csproj`).
- **Java toolchains:** Defaults to JDK 21. If Gradle pins a toolchain (such as `languageVersion = 17`), set `packages: { java: '17' }`.

## FAQ

### Do I need Railpack installed?

No. Stacktape downloads a pinned, checksum-verified `railpack` binary on first use. You only need Docker running.

### Why does my web service fail its health check?

Most often the app listens on a hardcoded port instead of `$PORT`. Set `startCommand` so your server binds to `0.0.0.0:$PORT`.

### How do I pass a secret to the build?

Use `buildEnvironment`. Values are passed as Docker build secrets and never appear in the image or build logs. For runtime secrets, use the resource's `secrets` or `environment` property ([Secrets](/configuration/secrets)).

## API reference


### Definition: `BuildpackCwImagePackagingProps`

Builds a container image from a project directory without a Dockerfile.

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/deployment-artifacts` with definition name `BuildpackCwImagePackagingProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `aptPackages` | no | `Array<string>` | - |
| `buildCommand` | no | `string` | - |
| `buildEnvironment` | no | `Array<EnvironmentVar>` | - |
| `installCommand` | no | `string` | - |
| `packages` | no | `unknown` | - |
| `railpackConfig` | no | `unknown` | - |
| `sourceDirectoryPath` | no | `string` | - |
| `startCommand` | no | `string` | - |
