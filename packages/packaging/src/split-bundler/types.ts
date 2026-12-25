/**
 * Type definitions for the split bundler module.
 */

import type { PackageAnalysisCache } from '../es/installed-packages';
import type { ResolvedPackageDependency } from '../runtime-contracts';

/** Bun.build metafile input entry */
export type MetafileInput = {
  bytes: number;
  imports: Array<{
    path: string;
    kind: string;
    external?: boolean | undefined;
    /** The specifier as the source wrote it. */
    original?: string | undefined;
  }>;
  format?: string | undefined;
};

/** Bun.build metafile output entry */
export type MetafileOutput = {
  bytes: number;
  inputs: Record<string, { bytesInOutput: number }>;
  imports: Array<{
    path: string;
    kind: string;
    external?: boolean | undefined;
  }>;
  exports: string[];
  entryPoint?: string | undefined;
  cssBundle?: string | null | undefined;
};

/** Bun.build metafile structure */
export type BuildMetafile = {
  inputs: Record<string, MetafileInput>;
  outputs: Record<string, MetafileOutput>;
};

/** Lambda entrypoint configuration for split bundling */
export type LambdaEntrypoint = {
  /** Lambda function name */
  name: string;
  /** Absolute path to the entry file */
  entryfilePath: string;
  /** Job name for packaging output */
  jobName: string;
  /** Target folder for this lambda's output */
  distFolderPath: string;
};

/** Output information for a single lambda after split bundling */
export type LambdaSplitOutput = {
  /** Lambda function name */
  name: string;
  /** Path to the entry index.js file in distFolderPath */
  entryFile: string;
  /** All files in the lambda's dist folder (entry + chunks) */
  files: string[];
  /** Source files that were bundled for this lambda */
  sourceFiles: { path: string }[];
  /** Packages the bundle leaves out, which the function's dependency layer provides. */
  externalDependencies: ResolvedPackageDependency[];
  /**
   * What a production install of the project contains for this function's code (`getProductionDependencies`). Empty
   * when no package can stay outside its bundle.
   */
  productionDependencies: string[];
  /** All resolved npm modules */
  resolvedModules: string[];
};

/**
 * Wall-clock milliseconds spent in each phase of one split build. The phases run one after another, so they add up
 * to `totalMs`.
 */
export type SplitBundleTimings = {
  /** The caller's `installDependencies` action. */
  installMs: number;
  /** tsconfig aliases, project-root discovery, plugin creation and clearing the shared output directory. */
  setupMs: number;
  /** `Bun.build` itself. */
  bunBuildMs: number;
  /** Asset reference rewriting, per-Lambda copies and import rewrites, Prisma engines and chunk analysis. */
  postprocessMs: number;
  totalMs: number;
};

/** Result of the split bundling process */
export type SplitBundleResult = {
  /** Map of lambda name -> output info */
  lambdaOutputs: Map<string, LambdaSplitOutput>;
  /** Total number of shared chunks created */
  sharedChunkCount: number;
  timings: SplitBundleTimings;
  /** Chunk usage analysis for layer optimization */
  chunkAnalysis: ChunkUsageAnalysis[];
  /** What `assignLayers` decided; every chunk is in the functions that use it when the option was omitted. */
  layerAssignment: LayerAssignmentResult;
  /** The finished chunks by file name. `createLayerArtifacts` writes the layered ones. */
  chunks: Map<string, PackagedChunk>;
};

/** A shared chunk as every function or layer that holds it ships it. */
export type PackagedChunk = {
  code: string;
  /** Its source map as compact JSON, without `sourcesContent`. */
  sourceMap?: string | undefined;
};

/** Analysis of a single chunk's usage across lambdas */
export type ChunkUsageAnalysis = {
  /** Chunk filename (e.g., "chunk-abc123.js") */
  chunkName: string;
  /** Size in bytes */
  sizeBytes: number;
  /** Lambda names that use this chunk */
  usedByLambdas: string[];
  /** Number of lambdas using this chunk */
  usageCount: number;
  /** Deduplication value: sizeBytes * (usageCount - 1) - bytes saved if put in layer */
  deduplicationValue: number;
  /** Other chunk names that this chunk imports (dependencies) */
  dependsOn: string[];
  /** Whose code the chunk holds: the project's own source, installed packages, or both. Packages when omitted. */
  code?: 'own' | 'packages' | 'mixed' | undefined;
};

/** Layer assignment for a single chunk */
export type ChunkLayerAssignment = {
  chunkName: string;
  /** Layer number (1-5) or 0 if chunk stays in lambda package */
  layerNumber: number;
};

/** Configuration for layer assignment algorithm */
export type LayerConfig = {
  /** Minimum number of lambdas that must use a chunk for it to go in a layer */
  minUsageCount: number;
  /** Minimum chunk size (bytes) to consider for layer */
  minChunkSize: number;
  /** Maximum number of layers to create (1-5) */
  maxLayers: number;
  /** Maximum size per layer in bytes (AWS limit is 250MB unzipped) */
  maxLayerSize: number;
  /**
   * The project's own shared code stays in each function's package while all of it together is at most this size,
   * so changing it updates function code without publishing a layer version. Larger own code is layered.
   */
  maxOwnCodeInFunctions?: number | undefined;
};

/** Result of layer assignment computation */
export type LayerAssignmentResult = {
  /** Chunks assigned to layers (layer 1-5) */
  layeredChunks: ChunkLayerAssignment[];
  /** Chunks that stay in lambda packages (layer 0) */
  unLayeredChunks: ChunkLayerAssignment[];
  /** Layer summaries */
  layers: Array<{
    layerNumber: number;
    chunks: string[];
    totalSizeBytes: number;
  }>;
  /** Total bytes saved by using layers */
  totalBytesSaved: number;
};

/** Layer artifact ready for deployment */
export type LayerArtifact = {
  layerNumber: number;
  layerPath: string;
  chunks: string[];
  sizeBytes: number;
  /** Content-based hash of the final publishable layer tree. */
  contentHash: string;
  /** The chunks' source maps, kept outside the layer (`takeSourceMapsOutOfPackage`). */
  sourceMapsPath?: string | undefined;
};

export type PackagingErrorDetails = {
  message: string;
  hint?: string | undefined;
  cause?: unknown;
};

/** Options for buildSplitBundle */
export type BuildSplitBundleOptions = {
  entrypoints: LambdaEntrypoint[];
  /** Shared output directory for the initial bundle */
  sharedOutdir: string;
  cwd: string;
  tsConfigPath?: string | undefined;
  minify?: boolean | undefined;
  /** Shorten local identifiers too; `es/minify` explains why this is off unless asked. */
  minifyIdentifiers?: boolean | undefined;
  sourceMaps?: 'inline' | 'external' | 'disabled' | undefined;
  sourceMapBannerType?: 'node_modules' | 'pre-compiled' | 'disabled' | undefined;
  /** Stable input-set names normally; content names isolate a mixed code/layer update when Bun changes entries. */
  chunkNaming?: 'input-set' | 'content' | undefined;
  excludeDependencies?: string[] | undefined;
  dependenciesToExcludeFromBundle?: string[] | undefined;
  /**
   * Bundle the AWS SDK from `node_modules`, or leave it to the Lambda runtime. Without a value the build bundles it only
   * when that is safe for all of its functions (`es/aws-sdk-copies`).
   */
  bundleAwsSdk?: boolean | undefined;
  /**
   * Whether the entrypoints are Lambda functions. Only a Lambda runtime provides modules the build
   * may then leave out of the artifact, so this defaults to `true` for a split bundle, which serves
   * Lambdas today.
   */
  isLambda?: boolean | undefined;
  /** Node major version the artifacts run on: `24`, `'24'` or `'nodejs24.x'`. */
  nodeTarget?: number | string | undefined;
  /** The CPU every function of the build runs on; it selects the Prisma query engine each one carries. */
  architecture?: 'x64' | 'arm64' | undefined;
  /** Application action run before Bun resolves the entrypoints. */
  installDependencies: () => Promise<void>;
  /**
   * Chooses the chunks that go to layers. It runs before any function package is written, so a layered chunk is never
   * copied into one. Without it, every function carries all its chunks.
   */
  assignLayers?:
    | ((build: {
        chunkAnalysis: ChunkUsageAnalysis[];
        /** Whether a function also needs a dependency layer, which takes one of its layer slots. */
        needsDependencyLayer: boolean;
      }) => LayerAssignmentResult)
    | undefined;
  /** Preserves the application's typed PACKAGING error contract without importing application code. */
  createPackagingError: (details: PackagingErrorDetails) => Error;
  /** The build's cache when other functions are packaged beside this split build; a new one otherwise. */
  packageAnalysisCache?: PackageAnalysisCache | undefined;
};
