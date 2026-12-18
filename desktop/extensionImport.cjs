const fs = require('node:fs');
const path = require('node:path');
const JSZip = require('jszip');

const MAX_EXTENSION_ARCHIVE_BYTES = 100 * 1024 * 1024;
const MAX_EXTENSION_UNCOMPRESSED_BYTES = 300 * 1024 * 1024;
const MAX_EXTENSION_FILES = 10_000;

function safeArchivePath(name) {
  const normalized = String(name).replaceAll('\\', '/');
  if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)) return null;
  const parts = normalized.split('/').filter(Boolean);
  if (parts.some((part) => part === '..')) return null;
  return parts.join('/');
}

async function importExtensionZip(filePath, installRoot, inspectExtensionDirectory) {
  const archiveStat = fs.statSync(filePath);
  if (!archiveStat.isFile() || archiveStat.size > MAX_EXTENSION_ARCHIVE_BYTES) {
    return { ok: false, error: 'Choose a ZIP extension package smaller than 100 MB.' };
  }
  let zip;
  try {
    zip = await JSZip.loadAsync(fs.readFileSync(filePath), { createFolders: false, checkCRC32: true });
  } catch {
    return { ok: false, error: 'The selected file is not a readable ZIP extension package.' };
  }
  const entries = Object.values(zip.files);
  if (entries.length === 0 || entries.length > MAX_EXTENSION_FILES) {
    return { ok: false, error: 'The extension package contains an invalid number of files.' };
  }
  let uncompressedBytes = 0;
  const safeEntries = [];
  for (const entry of entries) {
    const safePath = safeArchivePath(entry.name);
    if (!safePath) return { ok: false, error: 'The extension package contains an unsafe path.' };
    if (entry.unsafeOriginalName && entry.unsafeOriginalName !== entry.name) {
      return { ok: false, error: 'The extension package contains an unsafe filename.' };
    }
    if (entry.unixPermissions && ((entry.unixPermissions >> 12) & 0xf) === 0xa) {
      return { ok: false, error: 'Symlinks are not allowed in extension packages.' };
    }
    uncompressedBytes += Number(entry._data?.uncompressedSize ?? 0);
    if (uncompressedBytes > MAX_EXTENSION_UNCOMPRESSED_BYTES) {
      return { ok: false, error: 'The extension package expands beyond the 300 MB safety limit.' };
    }
    safeEntries.push({ entry, safePath });
  }
  const manifestEntries = safeEntries.filter(({ safePath }) => safePath === 'manifest.json' || safePath.endsWith('/manifest.json'));
  if (manifestEntries.length !== 1) return { ok: false, error: 'The extension package must contain exactly one manifest.json.' };

  fs.mkdirSync(installRoot, { recursive: true });
  const staging = fs.mkdtempSync(path.join(installRoot, '.import-'));
  try {
    for (const { entry, safePath } of safeEntries) {
      if (entry.dir) {
        fs.mkdirSync(path.join(staging, safePath), { recursive: true });
        continue;
      }
      const destination = path.join(staging, safePath);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, await entry.async('nodebuffer'));
    }
    const extensionPath = path.dirname(path.join(staging, manifestEntries[0].safePath));
    const inspected = inspectExtensionDirectory(extensionPath);
    if (!inspected.ok) return inspected;
    const finalDir = path.join(installRoot, `${Date.now()}-${Math.random().toString(16).slice(2)}`);
    fs.renameSync(extensionPath, finalDir);
    fs.rmSync(staging, { recursive: true, force: true });
    return { ok: true, extensionPath: finalDir };
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    return { ok: false, error: error instanceof Error ? error.message.slice(0, 240) : 'Could not import the extension package.' };
  }
}

module.exports = { importExtensionZip, safeArchivePath };
