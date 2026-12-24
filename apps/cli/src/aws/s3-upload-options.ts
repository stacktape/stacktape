import type { DirectoryUpload, DirectoryUploadFilter } from '@stacktape/config/buckets';
import { pascalCase } from 'change-case';

export const isS3NativeUploadHeader = (headerName: string) =>
  ['CacheControl', 'ContentDisposition', 'ContentEncoding', 'ContentLanguage', 'Expires'].includes(
    pascalCase(headerName)
  );

const REVALIDATE = [{ key: 'cache-control', value: 'public, max-age=0, s-maxage=31536000, must-revalidate' }];
const IMMUTABLE = [{ key: 'cache-control', value: 'public, max-age=31536000, immutable' }];

/**
 * Folders that only hold what the framework built. The frameworks' own servers mark all of them immutable too.
 *
 * Nearly every name in them changes with the content. One exception: Astro names an optimized remote image after its URL
 * and size, so a picture replaced under the same URL stays old for returning visitors.
 *
 * There is no rule for hashed names outside these folders. An ID (`tenant-3f2a1b9c.css`) looks exactly like a hash, and
 * a browser that stored such a file as immutable does not ask for the new one for a year.
 */
const frameworkBuildFolders: DirectoryUploadFilter[] = [
  { includePattern: '_astro/**/*', headers: IMMUTABLE },
  { includePattern: '_next/static/**/*', headers: IMMUTABLE },
  { includePattern: '_app/immutable/**/*', headers: IMMUTABLE },
  // `_nuxt/builds/latest.json` names the current build and changes with every one.
  { includePattern: '_nuxt/**/*', excludePattern: '_nuxt/builds/**/*', headers: IMMUTABLE }
];

export const automaticUploadFilterPresets: {
  [presetName in NonNullable<DirectoryUpload['headersPreset']>]: DirectoryUploadFilter[];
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
  'static-website': [{ includePattern: '**/*', headers: REVALIDATE }, ...frameworkBuildFolders],
  'single-page-app': [
    { includePattern: '**/*.html', headers: REVALIDATE },
    { includePattern: 'static/**/*', headers: IMMUTABLE },
    ...frameworkBuildFolders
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
