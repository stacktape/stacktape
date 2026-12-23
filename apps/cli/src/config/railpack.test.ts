import { describe, expect, test } from 'bun:test';
import { RAILPACK_FRONTEND_IMAGE, RAILPACK_PLAN_IMAGES, RAILPACK_VERSION } from './railpack';

describe('the pinned Railpack images', () => {
  test('the frontend is the pinned release, pinned by digest', () => {
    // A digest lets BuildKit use the image from the local store without asking the registry what the tag names.
    expect(RAILPACK_FRONTEND_IMAGE).toMatch(
      new RegExp(
        `^ghcr\\.io/railwayapp/railpack-frontend:v${RAILPACK_VERSION.replaceAll('.', '\\.')}@sha256:[0-9a-f]{64}$`
      )
    );
  });

  test('the builder and the runtime its plans name are pinned by digest', () => {
    expect(RAILPACK_PLAN_IMAGES).toEqual([
      expect.stringMatching(/^ghcr\.io\/railwayapp\/railpack-builder:mise-[\d.]+@sha256:[0-9a-f]{64}$/),
      expect.stringMatching(/^ghcr\.io\/railwayapp\/railpack-runtime:mise-[\d.]+@sha256:[0-9a-f]{64}$/)
    ]);
  });
});
