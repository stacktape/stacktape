import type { DirectoryUpload, DirectoryUploadFilter } from '@stacktape/config/buckets';
import { pascalCase } from 'change-case';

export const isS3NativeUploadHeader = (headerName: string) =>
  ['CacheControl', 'ContentDisposition', 'ContentEncoding', 'ContentLanguage', 'Expires'].includes(
    pascalCase(headerName)
  );

const REVALIDATE = [{ key: 'cache-control', value: 'public, max-age=0, s-maxage=31536000, must-revalidate' }];
const IMMUTABLE = [{ key: 'cache-control', value: 'public, max-age=31536000, immutable' }];

/** Splits a name where it switches between words, acronyms and numbers: `chapter1` has 2 parts, `BkX9Zs1d` has 5. */
const splitNameParts = (name: string) => name.match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])|\d+/g) ?? [];

/** `Win32X64`, `HubV2Arn` and `ZIP64HDR` switch as often as a hash does, but hold a word. */
const looksRandom = (name: string, minimumParts: number) => {
  const parts = splitNameParts(name);
  return parts.length >= minimumParts && !parts.some((part) => part.length >= 3 && /[aeiou]/i.test(part));
};

/**
 * Whether a build tool put a hash of the file's content into its name, so that the name changes with the content.
 *
 * A browser keeps such a file for a year without asking, so a wrong "yes" leaves visitors with an old file, and a wrong
 * "no" only costs a revalidation. Bundlers copy a `public/` folder unchanged next to their own output, so the folder
 * proves nothing, and `my-settings.js` has the shape of a Vite name. Only a last segment that looks random counts.
 * That recognizes roughly half of all 8-character hashes and nearly every longer hexadecimal one.
 *
 * Images and data files never count: their names often end in the ID of a record whose content can change.
 */
export const hasContentHashInName = (filePath: string) => {
  const name = /([^/\\]+)\.(?:js|mjs|css|woff2?|ttf|otf|eot|wasm)$/.exec(filePath)?.[1];
  if (!name) return false;

  // webpack: `app.3e7b9c21d04f5a68.js`.
  const longHash = /[-.]([\da-f]{16,64})$/.exec(name)?.[1];
  if (longHash) return splitNameParts(longHash).length >= 4;

  const shortHash = /[-.]([\w-]{8})$/.exec(name)?.[1];
  if (!shortHash) return false;
  // Parcel and Vite 4: `index-4f3b2a1c.js`. With content hashes turned off, Vue CLI still names a chunk
  // `chunk-2d0a3c1b.js`, after its modules.
  if (/^[\da-f]+$/.test(shortHash)) return looksRandom(shortHash, 4) && name !== `chunk-${shortHash}`;
  // esbuild and Angular: `main-66KG5WKV.js`.
  if (/^[A-Z2-7]+$/.test(shortHash)) return looksRandom(shortHash, 3);
  // Vite, Rollup and Rolldown: `index-MH5WYKrg.js`.
  return /[a-z]/.test(shortHash) && /[A-Z]/.test(shortHash) && looksRandom(shortHash, 4);
};

/** A preset's rule can also ask for a content hash in the name, which a glob pattern can't express. */
export type UploadFilter = DirectoryUploadFilter & { onlyContentHashedNames?: true };

/** Folders that only hold what the framework built. The frameworks' own servers mark them immutable too. */
const contentHashedFiles: UploadFilter[] = [
  { includePattern: '**/*', onlyContentHashedNames: true, headers: IMMUTABLE },
  { includePattern: '_astro/**/*', headers: IMMUTABLE },
  { includePattern: '_next/static/**/*', headers: IMMUTABLE },
  { includePattern: '_app/immutable/**/*', headers: IMMUTABLE },
  // `_nuxt/builds/latest.json` names the current build and changes with every one.
  { includePattern: '_nuxt/**/*', excludePattern: '_nuxt/builds/**/*', headers: IMMUTABLE }
];

export const automaticUploadFilterPresets: {
  [presetName in NonNullable<DirectoryUpload['headersPreset']>]: UploadFilter[];
} = {
  'gatsby-static-website': [
    { includePattern: '**/*.html', headers: REVALIDATE },
    { includePattern: 'page-data/**/*', headers: REVALIDATE },
    { includePattern: 'app-data.json', headers: REVALIDATE },
    { includePattern: 'static/**/*', headers: IMMUTABLE },
    { includePattern: '**/*.js', headers: IMMUTABLE },
    { includePattern: '**/*.css', headers: IMMUTABLE },
    { includePattern: 'sw.js', headers: REVALIDATE }
  ],
  'static-website': [{ includePattern: '**/*', headers: REVALIDATE }, ...contentHashedFiles],
  'single-page-app': [
    { includePattern: '**/*.html', headers: REVALIDATE },
    { includePattern: 'static/**/*', headers: IMMUTABLE },
    ...contentHashedFiles
  ],
  'astro-static-website': [
    { includePattern: '**/*.html', headers: REVALIDATE },
    { includePattern: '_astro/**/*', headers: IMMUTABLE }
  ],
  'sveltekit-static-website': [
    { includePattern: '**/*.html', headers: REVALIDATE },
    // `_app/version.json` and `_app/env.js` keep their names and change with a build.
    { includePattern: '_app/**/*', headers: REVALIDATE },
    { includePattern: '_app/immutable/**/*', headers: IMMUTABLE }
  ],
  'nuxt-static-website': [
    { includePattern: '**/*.html', headers: REVALIDATE },
    { includePattern: '_nuxt/**/*', headers: IMMUTABLE },
    { includePattern: '_nuxt/builds/**/*', headers: REVALIDATE }
  ]
};
