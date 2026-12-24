import type { DirectoryUpload, DirectoryUploadFilter } from '@stacktape/config/buckets';
import { pascalCase } from 'change-case';

export const isS3NativeUploadHeader = (headerName: string) =>
  ['CacheControl', 'ContentDisposition', 'ContentEncoding', 'ContentLanguage', 'Expires'].includes(
    pascalCase(headerName)
  );

const REVALIDATE = [{ key: 'cache-control', value: 'public, max-age=0, s-maxage=31536000, must-revalidate' }];
const IMMUTABLE = [{ key: 'cache-control', value: 'public, max-age=31536000, immutable' }];

/**
 * The two generic presets have no rule for framework folders such as `_astro/`, because a site can put files with a
 * fixed name there. A browser that stored one as immutable does not ask for the new one for a year. Hashed names can't
 * be recognized either: an ID (`tenant-3f2a1b9c.css`) looks exactly like a hash.
 */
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
  'static-website': [{ includePattern: '**/*', headers: REVALIDATE }],
  'single-page-app': [
    { includePattern: '**/*.html', headers: REVALIDATE },
    { includePattern: 'static/**/*', headers: IMMUTABLE }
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
