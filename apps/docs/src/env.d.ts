/// <reference types="astro/client" />

/**
 * The CLI's generated API reference, exposed to the client bundle by
 * `src/build/api-reference-data.ts`. There is no file on disk for TypeScript to infer this from, so
 * the DTOs in `src/utils/api-reference-dto.ts` describe the artifact's shape.
 */
declare module 'virtual:stacktape/api-reference-data' {
  import type { ApiReferenceData } from '@/utils/api-reference-dto';

  import type { RenderedTab } from '@/components/Mdx/DocsCodeBlock';

  export const apiReferenceExamples: RenderedTab[][];
  export const apiReferenceDefinitions: ApiReferenceData;
}

/** Current command metadata from the CLI-owned generator. */
declare module 'virtual:stacktape/cli-command-reference' {
  import type { CliCommandArg } from '@/components/Mdx/CliCommandsApiReference';

  export const cliCommandReference: Record<
    string,
    { publicName: string; positionals: string[]; args: CliCommandArg[] }
  >;
}
