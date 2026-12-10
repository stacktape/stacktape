# ContainerWorkloadResourcesConfig API Reference

Resource type: `multi-container-workload`

## TypeScript definition

```typescript
import type { ContainerWorkloadSpotInstances } from 'stacktape';

type ContainerWorkloadResourcesConfig = {
  /** CPU architecture for Fargate. `arm64` is ~20% cheaper. Ignored when using `instanceTypes`. */
  architecture?: "arm64" | "x86_64";
  /** vCPUs for the workload (Fargate). Ignored when using `instanceTypes`. */
  cpu?: 0.25 | 0.5 | 1 | 16 | 2 | 4 | 8;
  /** Keep pre-initialized EC2 instances ready for faster scaling. Only works with a single instance type. */
  enableWarmPool?: boolean;
  /** EC2 instance types for the workload (e.g., `t3.medium`, `c6g.large`). Use instead of `cpu`/`memory`. */
  instanceTypes?: Array<string>;
  /** Memory in MB. Must be compatible with the vCPU count on Fargate. */
  memory?: number;
  /** Run instances on Fargate Spot: spare AWS capacity at a lower price, which AWS can take back at any time. */
  useSpotInstances?: ContainerWorkloadResourcesConfigUseSpotInstances;
};

/** Union choices used by the properties above. */
type ContainerWorkloadResourcesConfigUseSpotInstances =
  | ContainerWorkloadSpotInstances
  | "option-2";
```

## Property: `architecture`

- Required: no
- Type: `string: "arm64" | "x86_64"`
- Default: `x86_64`

CPU architecture for Fargate. `arm64` is ~20% cheaper. Ignored when using `instanceTypes`.

### Example 1 (yaml)

```yaml
resources:
  app:
    type: multi-container-workload
    properties:
      containers:
        - name: api
          packaging:
            type: js-bundle
            properties:
              entryfilePath: src/server.ts
      resources:
        cpu: 0.5
        memory: 1024
        architecture: arm64
```

### Example 2 (typescript)

```typescript
import { MultiContainerWorkload, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const app = new MultiContainerWorkload({
    containers: [
      { name: 'api', packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }) }
    ],
    resources: {
      cpu: 0.5,
      memory: 1024,
      architecture: 'arm64'
    }
  });
  return { resources: { app } };
});
```

## Property: `cpu`

- Required: no
- Type: `number: 0.25 | 0.5 | 1 | 16 | 2 | 4 | 8`

vCPUs for the workload (Fargate). Ignored when using `instanceTypes`.

### Example 1 (yaml)

```yaml
resources:
  app:
    type: multi-container-workload
    properties:
      containers:
        - name: api
          packaging:
            type: js-bundle
            properties:
              entryfilePath: src/server.ts
      resources:
        cpu: 2
        memory: 4096
```

### Example 2 (typescript)

```typescript
import { MultiContainerWorkload, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const app = new MultiContainerWorkload({
    containers: [
      { name: 'api', packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }) }
    ],
    resources: {
      cpu: 2,
      memory: 4096
    }
  });
  return { resources: { app } };
});
```

## Property: `enableWarmPool`

- Required: no
- Type: `boolean`

Keep pre-initialized EC2 instances ready for faster scaling. Only works with a single instance type.

### Example 1 (yaml)

```yaml
resources:
  app:
    type: multi-container-workload
    properties:
      containers:
        - name: api
          packaging:
            type: js-bundle
            properties:
              entryfilePath: src/server.ts
      resources:
        instanceTypes:
          - t3.medium
        enableWarmPool: true
```

### Example 2 (typescript)

```typescript
import { MultiContainerWorkload, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const app = new MultiContainerWorkload({
    containers: [
      { name: 'api', packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }) }
    ],
    resources: {
      instanceTypes: ['t3.medium'],
      enableWarmPool: true
    }
  });
  return { resources: { app } };
});
```

## Property: `instanceTypes`

- Required: no
- Type: `Array<string>`

EC2 instance types for the workload (e.g., `t3.medium`, `c6g.large`). Use instead of `cpu`/`memory`.

First type in the list is preferred. Instances auto-scale and are refreshed weekly for patching.
Tip: specify a single type and omit `cpu`/`memory` for optimal sizing.

### Example 1 (yaml)

```yaml
resources:
  app:
    type: multi-container-workload
    properties:
      containers:
        - name: api
          packaging:
            type: js-bundle
            properties:
              entryfilePath: src/server.ts
      resources:
        instanceTypes:
          - c6g.large
```

### Example 2 (typescript)

```typescript
import { MultiContainerWorkload, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const app = new MultiContainerWorkload({
    containers: [
      { name: 'api', packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }) }
    ],
    resources: {
      instanceTypes: ['c6g.large']
    }
  });
  return { resources: { app } };
});
```

## Property: `memory`

- Required: no
- Type: `number`

Memory in MB. Must be compatible with the vCPU count on Fargate.

Fargate valid combos: 0.25 vCPU → 512-2048 MB, 0.5 → 1024-4096, 1 → 2048-8192, 2 → 4096-16384,
4 → 8192-30720, 8 → 16384-61440, 16 → 32768-122880.
For EC2: auto-detected from instance type if omitted.

### Example 1 (yaml)

```yaml
resources:
  app:
    type: multi-container-workload
    properties:
      containers:
        - name: api
          packaging:
            type: js-bundle
            properties:
              entryfilePath: src/server.ts
      resources:
        cpu: 1
        memory: 4096
```

### Example 2 (typescript)

```typescript
import { MultiContainerWorkload, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const app = new MultiContainerWorkload({
    containers: [
      { name: 'api', packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }) }
    ],
    resources: {
      cpu: 1,
      memory: 4096
    }
  });
  return { resources: { app } };
});
```

## Property: `useSpotInstances`

- Required: no
- Type: `ContainerWorkloadSpotInstances | option-2`
- Default: `false`

Run instances on Fargate Spot: spare AWS capacity at a lower price, which AWS can take back at any time.

AWS stops a Spot instance with a two-minute warning when it needs the capacity back, and ECS starts a replacement
on Spot. Nothing falls back to normal capacity: while no Spot capacity is free, the service runs with fewer
instances, and a deploy can stall or fail. Use it for development, staging and preview stages, or for services
that can wait.

`true`: every instance runs on Spot. Allowed only on a stage that is known to be non-production:
`stackConfig.stageType: non-production`, a stage name such as `dev`, `staging` or `preview`, or a non-production
type chosen for the stage in the Stacktape Console. The CLI sees the Console's type only when it deploys with a
Stacktape account; `stacktape validate` and deploys without an account go by the stage name. Set
`stackConfig.stageType` in the config to make the stage type certain everywhere.
`{ onDemandInstances: 1 }`: ECS places this many instances on normal capacity first and the rest on Spot.
Allowed on every stage. The number must be at least 1 and not more than `scaling.minInstances`.

Works with Fargate only: not with `instanceTypes`, and not with `deployment` (gradual traffic shifting). Turning
it on or off keeps the same service. ECS replaces the instances with a rolling deployment and tries to keep
healthy instances running, but a Spot instance can still be taken back during the switch.

A preview deploy (`stacktape deploy --preview`, and every pull-request deploy of the Stacktape Console) uses
`true` when the config does not set this option. Set `false` to keep a preview on normal capacity.

Choices:
- `ContainerWorkloadSpotInstances` (`ContainerWorkloadSpotInstances`). Properties: `onDemandInstances: number`.
- `option-2`

### Example 1 (yaml)

```yaml
resources:
  app:
    type: multi-container-workload
    properties:
      containers:
        - name: api
          packaging:
            type: js-bundle
            properties:
              entryfilePath: src/server.ts
      resources:
        cpu: 0.5
        memory: 1024
        useSpotInstances: true
```

### Example 2 (typescript)

```typescript
import { MultiContainerWorkload, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const app = new MultiContainerWorkload({
    containers: [
      { name: 'api', packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }) }
    ],
    resources: {
      cpu: 0.5,
      memory: 1024,
      useSpotInstances: { onDemandInstances: 1 }
    },
    scaling: { minInstances: 2, maxInstances: 4 }
  });
  return { resources: { app } };
});
```
