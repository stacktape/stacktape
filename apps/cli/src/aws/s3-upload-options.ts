import type { DirectoryUpload, DirectoryUploadFilter } from '@stacktape/config/buckets';
import { pascalCase } from 'change-case';

export const isS3NativeUploadHeader = (headerName: string) =>
  ['CacheControl', 'ContentDisposition', 'ContentEncoding', 'ContentLanguage', 'Expires'].includes(
    pascalCase(headerName)
  );

const REVALIDATE = [{ key: 'cache-control', value: 'public, max-age=0, s-maxage=31536000, must-revalidate' }];
const IMMUTABLE = [{ key: 'cache-control', value: 'public, max-age=31536000, immutable' }];

const HASHED_FILE_EXTENSIONS = '{js,mjs,css,woff,woff2,ttf,otf,eot}';

/**
 * The scripts, styles and fonts in the folders that hold what a framework built. Their names change with their content.
 *
 * Other files there may keep their name: Astro names an optimized remote image after its URL and size, and a page can
 * have its HTML in the folder. A browser that stored such a file as immutable does not ask for the new one for a year.
 * The same goes for names outside these folders: an ID (`tenant-3f2a1b9c.css`) looks exactly like a hash.
 */
const hashedFrameworkFiles: DirectoryUploadFilter[] = [
  { includePattern: `_astro/**/*.${HASHED_FILE_EXTENSIONS}`, headers: IMMUTABLE },
  {
    includePattern: `_next/static/**/*.${HASHED_FILE_EXTENSIONS}`,
    // `_next/static/<build ID>/_buildManifest.js` and the like: a project can give every build the same ID.
    excludePattern: '_next/static/*/_*Manifest.js',
    headers: IMMUTABLE
  },
  { includePattern: `_app/immutable/**/*.${HASHED_FILE_EXTENSIONS}`, headers: IMMUTABLE },
  { includePattern: `_nuxt/**/*.${HASHED_FILE_EXTENSIONS}`, headers: IMMUTABLE }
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
  'static-website': [{ includePattern: '**/*', headers: REVALIDATE }, ...hashedFrameworkFiles],
  'single-page-app': [
    { includePattern: '**/*.html', headers: REVALIDATE },
    { includePattern: 'static/**/*', headers: IMMUTABLE },
    ...hashedFrameworkFiles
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
