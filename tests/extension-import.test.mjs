import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import extensionImport from '../desktop/extensionImport.cjs';

const inspect = (extensionPath) => {
  const manifest = JSON.parse(readFileSync(path.join(extensionPath, 'manifest.json'), 'utf8'));
  return manifest.manifest_version === 3 && manifest.name && manifest.version
    ? { ok: true, name: manifest.name, version: manifest.version }
    : { ok: false, error: 'invalid manifest' };
};

test('extension ZIP importer extracts a valid nested MV3 package', async () => {
  const archive = new JSZip();
  archive.file('snakecity-extension/manifest.json', JSON.stringify({ manifest_version: 3, name: 'Fixture', version: '1.0.0' }));
  archive.file('snakecity-extension/service-worker.js', 'chrome.runtime.onInstalled.addListener(() => {});');
  const archivePath = path.join(await mkdtemp(path.join(tmpdir(), 'snakecity-zip-')), 'fixture.zip');
  const installRoot = await mkdtemp(path.join(tmpdir(), 'snakecity-install-'));
  try {
    await writeFile(archivePath, await archive.generateAsync({ type: 'nodebuffer' }));
    const result = await extensionImport.importExtensionZip(archivePath, installRoot, inspect);
    assert.equal(result.ok, true);
    assert.ok(result.extensionPath);
    assert.deepEqual(JSON.parse(await readFile(path.join(result.extensionPath, 'manifest.json'), 'utf8')), { manifest_version: 3, name: 'Fixture', version: '1.0.0' });
  } finally {
    await rm(path.dirname(archivePath), { recursive: true, force: true });
    await rm(installRoot, { recursive: true, force: true });
  }
});

test('extension ZIP importer rejects traversal paths before extraction', async () => {
  const archive = new JSZip();
  archive.file('../escape.txt', 'nope');
  const archiveDir = await mkdtemp(path.join(tmpdir(), 'snakecity-zip-'));
  const installRoot = await mkdtemp(path.join(tmpdir(), 'snakecity-install-'));
  try {
    const archivePath = path.join(archiveDir, 'unsafe.zip');
    await writeFile(archivePath, await archive.generateAsync({ type: 'nodebuffer' }));
    const result = await extensionImport.importExtensionZip(archivePath, installRoot, inspect);
    assert.equal(result.ok, false);
    assert.match(result.error, /unsafe path/);
  } finally {
    await rm(archiveDir, { recursive: true, force: true });
    await rm(installRoot, { recursive: true, force: true });
  }
});
