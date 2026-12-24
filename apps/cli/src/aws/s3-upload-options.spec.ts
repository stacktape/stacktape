import { describe, expect, test } from 'bun:test';
import { stringMatchesGlob } from '../utils/misc';
import { automaticUploadFilterPresets, isS3NativeUploadHeader } from './s3-upload-options';

describe('S3 upload options', () => {
  test('separates native PutObject inputs from custom metadata', () => {
    for (const header of ['cache-control', 'ContentDisposition', 'ContentEncoding', 'ContentLanguage', 'Expires']) {
      expect(isS3NativeUploadHeader(header)).toBe(true);
    }
    expect(isS3NativeUploadHeader('authorization')).toBe(false);
    expect(isS3NativeUploadHeader('x-stacktape-origin')).toBe(false);
  });

  test('the generic presets freeze only framework files whose names change with their content', () => {
    const cacheControl = (preset: 'static-website' | 'single-page-app', path: string) =>
      automaticUploadFilterPresets[preset]
        .filter(
          ({ includePattern, excludePattern }) =>
            stringMatchesGlob(path, includePattern) && !(excludePattern && stringMatchesGlob(path, excludePattern))
        )
        .flatMap(({ headers }) => headers ?? [])
        .at(-1)?.value;
    const immutable = 'public, max-age=31536000, immutable';

    for (const preset of ['static-website', 'single-page-app'] as const) {
      for (const path of [
        '_astro/page.B2k9xQ1a.js',
        '_astro/index.C3f1a9d2.css',
        '_astro/fonts/1a2b3c4d5e6f.woff2',
        '_nuxt/DlAUqK2U.js',
        '_nuxt/entry.4f1Xc0aZ.css',
        '_app/immutable/chunks/BzQ81sVd.js',
        '_next/static/chunks/framework-f593a28cde54158e.js',
        '_next/static/media/inter.p.4c1b0a7e.woff2'
      ]) {
        expect([preset, path, cacheControl(preset, path)]).toEqual([preset, path, immutable]);
      }
      for (const path of [
        // Astro names an optimized remote image after its URL and size.
        '_astro/logo_Z1a2b3.webp',
        '_astro/offers/index.html',
        '_nuxt/builds/latest.json',
        '_nuxt/hero.4f1Xc0aZ.png',
        '_app/version.json',
        '_app/env.js',
        // Named after the build ID, which a project can fix.
        '_next/static/my-build/_buildManifest.js',
        '_next/static/my-build/_ssgManifest.js',
        'assets/tenant-3f2a1b9c.css'
      ]) {
        expect([preset, path, cacheControl(preset, path)]).not.toEqual([preset, path, immutable]);
      }
    }
  });
});
