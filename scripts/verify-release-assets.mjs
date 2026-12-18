#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const RELEASE_ASSETS = [
  'RELEASE_NOTES.md',
  'SHA256SUMS.txt',
  'SnakeCity-android-debug.apk',
  'SnakeCity-android-unsigned.aab',
  'SnakeCity-linux-x64.AppImage',
  'SnakeCity-linux-x64.tar.gz',
  'SnakeCity-macos-x64.dmg',
  'SnakeCity-macos-x64.zip',
  'SnakeCity-shield.zip',
  'SnakeCity-studyfish-ai-bridge.zip',
  'SnakeCity-windows-x64-portable.exe',
  'SnakeCity-windows-x64-setup.exe',
];
export const CHECKSUM_ASSETS = RELEASE_ASSETS.filter((name) => !['RELEASE_NOTES.md', 'SHA256SUMS.txt'].includes(name));

export function validateReleaseAssetNames(assetNames, expected = RELEASE_ASSETS) {
  const names = new Set(assetNames);
  return expected.filter((name) => !names.has(name));
}

export function validateChecksumManifest(manifest, expected = CHECKSUM_ASSETS) {
  const names = new Set();
  for (const line of manifest.split(/\r?\n/)) {
    const match = line.match(/^[a-f0-9]{64}\s+\*?(.+)$/i);
    if (match) names.add(match[1].trim());
  }
  return expected.filter((name) => !names.has(name));
}

function readOption(name, fallback = '') {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] ?? fallback : fallback;
}

function fail(message) {
  console.error(`Release verification failed: ${message}`);
  process.exitCode = 1;
}

function main() {
  const tag = readOption('--tag');
  const repo = readOption('--repo', process.env.GITHUB_REPOSITORY ?? '');
  if (!tag || !repo) {
    fail('usage: npm run verify:release -- --tag vX.Y.Z --repo owner/name');
    return;
  }

  let release;
  try {
    release = JSON.parse(execFileSync('gh', [
      'release', 'view', tag, '--repo', repo,
      '--json', 'tagName,isDraft,assets,url',
    ], { encoding: 'utf8' }));
  } catch (error) {
    fail(`could not read ${repo}@${tag} through the GitHub CLI: ${error.message}`);
    return;
  }

  if (release.tagName !== tag) fail(`GitHub returned ${release.tagName ?? 'no tag'} instead of ${tag}`);
  if (release.isDraft) fail(`${tag} is still a draft`);

  const missingAssets = validateReleaseAssetNames((release.assets ?? []).map((asset) => asset.name));
  if (missingAssets.length) fail(`missing assets: ${missingAssets.join(', ')}`);

  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'snakecity-release-'));
  try {
    execFileSync('gh', [
      'release', 'download', tag, '--repo', repo,
      '--pattern', 'SHA256SUMS.txt', '--dir', tempDir, '--clobber',
    ], { stdio: 'ignore' });
    const manifest = readFileSync(path.join(tempDir, 'SHA256SUMS.txt'), 'utf8');
    const missingChecksums = validateChecksumManifest(manifest);
    if (missingChecksums.length) fail(`checksum manifest omits: ${missingChecksums.join(', ')}`);
  } catch (error) {
    fail(`could not verify SHA256SUMS.txt: ${error.message}`);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  if (!process.exitCode) console.log(`Release verified: ${release.url ?? `${repo}@${tag}`}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
