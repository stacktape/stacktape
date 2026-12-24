import { describe, expect, test } from 'bun:test';
import { automaticUploadFilterPresets, isS3NativeUploadHeader } from './s3-upload-options';

describe('S3 upload options', () => {
  test('separates native PutObject inputs from custom metadata', () => {
    for (const header of ['cache-control', 'ContentDisposition', 'ContentEncoding', 'ContentLanguage', 'Expires']) {
      expect(isS3NativeUploadHeader(header)).toBe(true);
    }
    expect(isS3NativeUploadHeader('authorization')).toBe(false);
    expect(isS3NativeUploadHeader('x-stacktape-origin')).toBe(false);
  });

  test('the generic presets have the rules of 4.3.0, and none for framework folders', () => {
    const revalidate = [{ key: 'cache-control', value: 'public, max-age=0, s-maxage=31536000, must-revalidate' }];
    const immutable = [{ key: 'cache-control', value: 'public, max-age=31536000, immutable' }];

    expect(automaticUploadFilterPresets['static-website']).toEqual([{ includePattern: '**/*', headers: revalidate }]);
    expect(automaticUploadFilterPresets['single-page-app']).toEqual([
      { includePattern: '**/*.html', headers: revalidate },
      { includePattern: 'static/**/*', headers: immutable }
    ]);
  });
});
