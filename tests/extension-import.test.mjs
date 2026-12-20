import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import extensionImport from '../desktop/extensionImport.cjs';
import chromeWebStore from '../desktop/chromeWebStore.cjs';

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

test('CRX2 and CRX3 importers unwrap Chromium headers before applying ZIP safety checks', async () => {
  const archive = new JSZip();
  archive.file('manifest.json', JSON.stringify({ manifest_version: 3, name: 'CRX Fixture', version: '1.0.0' }));
  archive.file('service-worker.js', 'chrome.runtime.onInstalled.addListener(() => {});');
  const zipBytes = await archive.generateAsync({ type: 'nodebuffer' });
  const crx2 = Buffer.alloc(16 + 3 + 5 + zipBytes.length);
  crx2.write('Cr24', 0, 'ascii');
  crx2.writeUInt32LE(2, 4);
  crx2.writeUInt32LE(3, 8);
  crx2.writeUInt32LE(5, 12);
  Buffer.from('key').copy(crx2, 16);
  Buffer.from('sign!').copy(crx2, 19);
  zipBytes.copy(crx2, 24);
  const crx3Header = Buffer.from([0xde, 0xad, 0xbe, 0xef]);
  const crx3 = Buffer.alloc(12 + crx3Header.length + zipBytes.length);
  crx3.write('Cr24', 0, 'ascii');
  crx3.writeUInt32LE(3, 4);
  crx3.writeUInt32LE(crx3Header.length, 8);
  crx3Header.copy(crx3, 12);
  zipBytes.copy(crx3, 16);
  assert.equal(extensionImport.extractCrxZipBuffer(crx2).ok, true);
  assert.equal(extensionImport.extractCrxZipBuffer(crx3).ok, true);
  assert.match(extensionImport.extractCrxZipBuffer(Buffer.from('not a crx')).error, /not a Chromium CRX/);

  const archiveDir = await mkdtemp(path.join(tmpdir(), 'snakecity-crx-'));
  const installRoot = await mkdtemp(path.join(tmpdir(), 'snakecity-install-'));
  try {
    const crx2Path = path.join(archiveDir, 'fixture.crx');
    await writeFile(crx2Path, crx2);
    const result = await extensionImport.importExtensionCrx(crx2Path, installRoot, inspect);
    assert.equal(result.ok, true);
    assert.ok(result.extensionPath);
    assert.equal(JSON.parse(await readFile(path.join(result.extensionPath, 'manifest.json'), 'utf8')).name, 'CRX Fixture');
  } finally {
    await rm(archiveDir, { recursive: true, force: true });
    await rm(installRoot, { recursive: true, force: true });
  }
});

test('Chrome Web Store installer accepts only HTTPS detail URLs with valid extension IDs', () => {
  const id = 'abcdefghijklmnopabcdefghijklmnop';
  assert.equal(chromeWebStore.extractChromeWebStoreExtensionId(`https://chromewebstore.google.com/detail/example/${id}`), id);
  assert.equal(chromeWebStore.extractChromeWebStoreExtensionId(`https://chrome.google.com/webstore/detail/example/${id}`), id);
  assert.equal(chromeWebStore.extractChromeWebStoreExtensionId(`http://chromewebstore.google.com/detail/example/${id}`), null);
  assert.equal(chromeWebStore.extractChromeWebStoreExtensionId('https://evil.example/detail/example/abcdefghijklmnopqrstuvwxyzabcdef'), null);
  assert.equal(chromeWebStore.trustedChromeExtensionDownloadUrl('https://clients2.google.com/service/update2/crx')?.hostname, 'clients2.google.com');
  assert.equal(chromeWebStore.trustedChromeExtensionDownloadUrl('https://evil.example/file.crx'), null);
  assert.match(chromeWebStore.buildChromeWebStoreDownloadUrl(id), /clients2\.google\.com\/service\/update2\/crx/);
  assert.throws(() => chromeWebStore.buildChromeWebStoreDownloadUrl('not-an-extension-id'), /Invalid Chrome extension id/);
});

test('extension permission review includes required and optional site access', () => {
  const summary = extensionImport.summarizeExtensionPermissions({
    permissions: ['storage', 'tabs', '<all_urls>', 'storage'],
    host_permissions: ['https://*.example.com/*'],
    optional_permissions: ['downloads', 'https://files.example/*'],
    optional_host_permissions: ['https://later.example/*'],
    content_scripts: [{ matches: ['https://reader.example/*', 'https://*.example.com/*'] }],
  });
  assert.deepEqual(summary, {
    requiredApis: ['storage', 'tabs'],
    requiredHosts: ['<all_urls>', 'https://*.example.com/*', 'https://reader.example/*'],
    optionalApis: ['downloads'],
    optionalHosts: ['https://files.example/*', 'https://later.example/*'],
  });
});

test('extension permission review strips control characters and ignores invalid entries', () => {
  const summary = extensionImport.summarizeExtensionPermissions({
    permissions: ['tabs\nSilent', 42, null],
    host_permissions: ['https://trusted.example/*\u0000suffix'],
  });
  assert.deepEqual(summary.requiredApis, ['tabsSilent']);
  assert.deepEqual(summary.requiredHosts, ['https://trusted.example/*suffix']);
});
