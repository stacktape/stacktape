import { describe, expect, test } from 'bun:test';
import { hasContentHashInName, isS3NativeUploadHeader } from './s3-upload-options';

describe('S3 upload options', () => {
  test('separates native PutObject inputs from custom metadata', () => {
    for (const header of ['cache-control', 'ContentDisposition', 'ContentEncoding', 'ContentLanguage', 'Expires']) {
      expect(isS3NativeUploadHeader(header)).toBe(true);
    }
    expect(isS3NativeUploadHeader('authorization')).toBe(false);
    expect(isS3NativeUploadHeader('x-stacktape-origin')).toBe(false);
  });
});

describe('content hashes in file names', () => {
  test('recognizes the names real builds produced', () => {
    const built = [
      // Vite 6, Angular 22, esbuild, Astro 7, SvelteKit 3
      'assets/index-MH5WYKrg.js',
      'assets/body-NtXU39lX.woff2',
      'assets/settings40-B-KMwMvB.js',
      'chunk-5SLbQNxY.js',
      'browser/en/chunk-66KG5WKV.js',
      '_astro/background43.L6kvVs-w.js',
      '_app/immutable/assets/2.CbwD3nlm.css',
      // Vite 4, webpack
      'assets/index-516d5bc2.js',
      'js/app.8d1e0fae2b7c93d45a61.js',
      'js/chunk-2d0a3c1b.8d1e0f3a.js',
      'assets\\index-MH5WYKrg.js'
    ];
    expect(built.filter((file) => !hasContentHashInName(file))).toEqual([]);
  });

  test('never takes an ordinary name for a hash, whatever folder it is in', () => {
    const ordinary = [
      ...['background.js', 'my-component.css', 'my-settings.js', 'theme-overview.css', 'app-Settings.js'],
      ...['app-DarkMode.js', 'app-SETTINGS.js', 'app-chapter1.js', 'app-Chapter1.js', 'app-iPhone15.js'],
      ...['db-utf8mb4.js', 'inter-latin400.woff2', 'roboto-v30-400i.woff2', 'open-sans-v40-latin-700.woff2'],
      ...['app-Win32X64.wasm', 'app-x86Arm64.wasm', 'app-HubV2Arn.js', 'app-xMidYMid.js', 'app-isNotNaN.js'],
      ...['app-ZIP64HDR.js', 'argon2-ARGON2ID.wasm', 'app-S3CodeV2.js', 'app-v2Beta10.js', 'banner-1280x720.css'],
      ...['report-20241224.js', 'report-2024dec24.js', 'report-20241224120000.js', 'theme-ff8800aa.css'],
      ...['app-deadbeef.js', 'app-decade80.js', 'jquery-3.7.1.min.js', 'app.min.js', 'sw.js', 'registerSW.js'],
      // Vue CLI without content hashes, and a whole name that could be a hash
      ...['chunk-2d0a3c1b.js', 'MH5WYKrg.js'],
      // Not a file a browser may keep, or a name that ends in an ID
      ...['post-8d1e0f3a.html', 'item-8d1e0f3a.json', 'photo-1506744038136-46273834b3fb.jpg', 'logo-C49brna2.svg']
    ].flatMap((name) => [name, `assets/${name}`]);
    expect(ordinary.filter(hasContentHashInName)).toEqual([]);
  });
});
