import type { ResourceOverrides } from './shared';
/**
 * #### Shared file storage that multiple containers can read/write simultaneously.
 *
 * ---
 *
 * Persistent, elastic (grows/shrinks automatically), and accessible from any container in your stack
 * via `volumeMounts`. Use for shared uploads, CMS media, ML model files, or anything that needs to
 * survive container restarts. Pay only for storage used (~$0.30/GB/month for standard access).
 *
 * **Example (YAML):**
 *
 * ```yaml
 * resources:
 *   # stp-focus
 *   sharedStorage:
 *     type: efs-filesystem
 *     properties:
 *       backupEnabled: true
 *       throughputMode: elastic
 *   # stp-end-focus
 *   apiWorkload:
 *     type: multi-container-workload
 *     properties:
 *       containers:
 *         - name: api-container
 *           packaging:
 *             type: prebuilt-image
 *             properties:
 *               image: my-repo/my-api
 *           volumeMounts:
 *             - type: efs
 *               properties:
 *                 efsFilesystemName: sharedStorage
 *                 mountPath: /data
 *       resources:
 *         cpu: 1
 *         memory: 2048
 * ```
 *
 * **Example (TypeScript):**
 *
 * ```ts
 * import { EfsFilesystem, MultiContainerWorkload, defineConfig } from 'stacktape';
 *
 * export default defineConfig(() => {
 *   // stp-focus
 *   const sharedStorage = new EfsFilesystem({
 *     backupEnabled: true,
 *     throughputMode: 'elastic'
 *   });
 *   // stp-end-focus
 *
 *   const apiWorkload = new MultiContainerWorkload({
 *     containers: [
 *       {
 *         name: 'api-container',
 *         packaging: { type: 'prebuilt-image', properties: { image: 'my-repo/my-api' } },
 *         volumeMounts: [
 *           { type: 'efs', properties: { efsFilesystemName: 'sharedStorage', mountPath: '/data' } }
 *         ]
 *       }
 *     ],
 *     resources: { cpu: 1, memory: 2048 }
 *   });
 *
 *   return { resources: { sharedStorage, apiWorkload } };
 * });
 * ```
 */
export interface EfsFilesystem {
  type: 'efs-filesystem';
  properties?: EfsFilesystemProps;
  overrides?: ResourceOverrides;
}


export interface EfsFilesystemProps {
  /**
   * #### Enable daily automatic backups with 35-day retention. Incremental (only changes are copied).
   */
  backupEnabled?: boolean;

  /**
   * #### How throughput scales with your workload.
   *
   * ---
   *
   * - **`elastic`** (recommended): Auto-scales throughput. Best for spiky workloads (web apps, CI/CD).
   * - **`provisioned`**: Fixed throughput you set via `provisionedThroughputInMibps`. Best for steady high-throughput workloads.
   * - **`bursting`**: Throughput scales with storage size (50 KiB/s per GiB). Can run out of burst credits.
   *
   * @default elastic
   */
  throughputMode?: 'elastic' | 'provisioned' | 'bursting';

  /**
   * #### Guaranteed throughput in MiB/s. Required when `throughputMode` is `provisioned`.
   *
   * ---
   *
   * E.g., `100` = 100 MiB/s. Additional fees apply based on the provisioned amount. Can be changed anytime.
   */
  provisionedThroughputInMibps?: number;
}
