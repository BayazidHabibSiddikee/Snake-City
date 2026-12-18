import test from 'node:test';
import assert from 'node:assert/strict';
import { CHECKSUM_ASSETS, RELEASE_ASSETS, validateChecksumManifest, validateReleaseAssetNames } from '../scripts/verify-release-assets.mjs';

test('release verifier requires every published platform and extension asset', () => {
  assert.deepEqual(validateReleaseAssetNames(RELEASE_ASSETS), []);
  assert.deepEqual(validateReleaseAssetNames(RELEASE_ASSETS.slice(0, -1)), [RELEASE_ASSETS.at(-1)]);
});

test('release verifier validates checksum entries for every asset', () => {
  const manifest = CHECKSUM_ASSETS.map((name, index) => `${String(index + 1).padStart(64, '0')}  ${name}`).join('\n');
  assert.deepEqual(validateChecksumManifest(manifest), []);
  const withoutAab = manifest.split('\n').filter((line) => !line.endsWith(CHECKSUM_ASSETS[1])).join('\n');
  assert.deepEqual(validateChecksumManifest(withoutAab), [CHECKSUM_ASSETS[1]]);
  assert.deepEqual(validateChecksumManifest('not a checksum line'), CHECKSUM_ASSETS);
});
