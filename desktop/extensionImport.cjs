const fs = require('node:fs');
const path = require('node:path');
const JSZip = require('jszip');

const MAX_EXTENSION_ARCHIVE_BYTES = 100 * 1024 * 1024;
const MAX_EXTENSION_UNCOMPRESSED_BYTES = 300 * 1024 * 1024;
const MAX_EXTENSION_FILES = 10_000;

function cleanManifestEntries(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value
    .filter((item) => typeof item === 'string')
    .map((item) => item.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 240))
    .filter(Boolean))].slice(0, 80);
}

function isHostPermission(value) {
  return value === '<all_urls>' || /^(?:\*|https?|file|ftp|chrome-extension):\/\//i.test(value);
}

function summarizeExtensionPermissions(manifest) {
  const permissions = cleanManifestEntries(manifest?.permissions);
  const requiredHosts = [
    ...permissions.filter(isHostPermission),
    ...cleanManifestEntries(manifest?.host_permissions),
    ...(Array.isArray(manifest?.content_scripts)
      ? manifest.content_scripts.flatMap((script) => cleanManifestEntries(script?.matches))
      : []),
  ];
  const optionalPermissions = cleanManifestEntries(manifest?.optional_permissions);
  const optionalHosts = [
    ...optionalPermissions.filter(isHostPermission),
    ...cleanManifestEntries(manifest?.optional_host_permissions),
  ];
  return {
    requiredApis: [...new Set(permissions.filter((item) => !isHostPermission(item)))],
    requiredHosts: [...new Set(requiredHosts)].slice(0, 80),
    optionalApis: [...new Set(optionalPermissions.filter((item) => !isHostPermission(item)))],
    optionalHosts: [...new Set(optionalHosts)].slice(0, 80),
  };
}

function safeArchivePath(name) {
  const normalized = String(name).replaceAll('\\', '/');
  if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)) return null;
  const parts = normalized.split('/').filter(Boolean);
  if (parts.some((part) => part === '..')) return null;
  return parts.join('/');
}

async function importExtensionBuffer(archiveBuffer, installRoot, inspectExtensionDirectory) {
  if (!Buffer.isBuffer(archiveBuffer) || archiveBuffer.length > MAX_EXTENSION_ARCHIVE_BYTES) {
    return { ok: false, error: 'Choose an extension package smaller than 100 MB.' };
  }
  let zip;
  try {
    zip = await JSZip.loadAsync(archiveBuffer, { createFolders: false, checkCRC32: true });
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

async function importExtensionZip(filePath, installRoot, inspectExtensionDirectory) {
  const archiveStat = fs.statSync(filePath);
  if (!archiveStat.isFile() || archiveStat.size > MAX_EXTENSION_ARCHIVE_BYTES) {
    return { ok: false, error: 'Choose a ZIP extension package smaller than 100 MB.' };
  }
  return importExtensionBuffer(fs.readFileSync(filePath), installRoot, inspectExtensionDirectory);
}

function extractCrxZipBuffer(crxBuffer) {
  if (!Buffer.isBuffer(crxBuffer) || crxBuffer.length < 16 || crxBuffer.toString('ascii', 0, 4) !== 'Cr24') {
    return { ok: false, error: 'The selected file is not a Chromium CRX package.' };
  }
  const version = crxBuffer.readUInt32LE(4);
  let zipOffset;
  if (version === 2) {
    zipOffset = 16 + crxBuffer.readUInt32LE(8) + crxBuffer.readUInt32LE(12);
  } else if (version === 3) {
    zipOffset = 12 + crxBuffer.readUInt32LE(8);
  } else {
    return { ok: false, error: 'Only CRX2 and CRX3 extension packages are supported.' };
  }
  if (!Number.isSafeInteger(zipOffset) || zipOffset < 0 || zipOffset >= crxBuffer.length) {
    return { ok: false, error: 'The CRX header is truncated or invalid.' };
  }
  const zip = crxBuffer.subarray(zipOffset);
  if (zip.length < 4 || zip.toString('binary', 0, 2) !== 'PK') {
    return { ok: false, error: 'The CRX package does not contain a ZIP payload.' };
  }
  return { ok: true, zip };
}

async function importExtensionCrx(filePath, installRoot, inspectExtensionDirectory) {
  const archiveStat = fs.statSync(filePath);
  if (!archiveStat.isFile() || archiveStat.size > MAX_EXTENSION_ARCHIVE_BYTES) {
    return { ok: false, error: 'Choose a CRX extension package smaller than 100 MB.' };
  }
  return importExtensionCrxBuffer(fs.readFileSync(filePath), installRoot, inspectExtensionDirectory);
}

async function importExtensionCrxBuffer(crxBuffer, installRoot, inspectExtensionDirectory) {
  const extracted = extractCrxZipBuffer(crxBuffer);
  if (!extracted.ok) return extracted;
  return importExtensionBuffer(extracted.zip, installRoot, inspectExtensionDirectory);
}

module.exports = {
  extractCrxZipBuffer,
  importExtensionCrx,
  importExtensionCrxBuffer,
  importExtensionZip,
  safeArchivePath,
  summarizeExtensionPermissions,
};
