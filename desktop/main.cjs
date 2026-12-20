const { app, BrowserWindow, dialog, ipcMain, session } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { isTrustedDesktopSender } = require('./ipcGuard.cjs');
const { importExtensionCrx, importExtensionCrxBuffer, importExtensionZip, summarizeExtensionPermissions } = require('./extensionImport.cjs');
const { buildChromeWebStoreDownloadUrl, extractChromeWebStoreExtensionId, trustedChromeExtensionDownloadUrl } = require('./chromeWebStore.cjs');

const port = Number(process.env.SNAKECITY_PORT || 3111);
const serverUrl = process.env.SNAKECITY_URL || `http://127.0.0.1:${port}/?mode=browser`;
let serverProcess = null;
let applicationContents = null;
let studyNavigation = null;
let browserSession = null;
let mainWindow = null;
const loadedExtensionPaths = new Map();

function extensionRegistryPath() {
  return path.join(app.getPath('userData'), 'installed-extensions.json');
}

function readExtensionRegistry() {
  try {
    const value = JSON.parse(fs.readFileSync(extensionRegistryPath(), 'utf8'));
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string').slice(0, 20) : [];
  } catch {
    return [];
  }
}

function writeExtensionRegistry(paths) {
  try {
    fs.mkdirSync(path.dirname(extensionRegistryPath()), { recursive: true });
    fs.writeFileSync(extensionRegistryPath(), `${JSON.stringify([...new Set(paths)].slice(0, 20), null, 2)}\n`, 'utf8');
  } catch (error) {
    console.error('Could not persist browser extension registry:', error);
  }
}

function inspectExtensionDirectory(extensionPath) {
  const manifestPath = path.join(extensionPath, 'manifest.json');
  try {
    const stat = fs.statSync(extensionPath);
    if (!stat.isDirectory()) return { ok: false, error: 'Choose an unpacked extension folder.' };
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (![2, 3].includes(manifest.manifest_version)) return { ok: false, error: 'Only Manifest V2 or V3 extensions are supported.' };
    if (typeof manifest.name !== 'string' || !manifest.name.trim() || typeof manifest.version !== 'string') {
      return { ok: false, error: 'The selected folder has an invalid Chrome extension manifest.' };
    }
    return {
      ok: true,
      name: manifest.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120),
      version: manifest.version.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80),
      permissions: summarizeExtensionPermissions(manifest),
    };
  } catch {
    return { ok: false, error: 'The selected folder does not contain a readable manifest.json.' };
  }
}

function extensionInstallRoot() {
  return path.join(app.getPath('userData'), 'installed-extensions');
}

function formatExtensionPermissionReview(name, version, sourceLabel, permissions) {
  const section = (label, values) => `${label}\n${values.length ? values.map((value) => `• ${value}`).join('\n') : '• None declared'}`;
  return [
    `Extension: ${name}`,
    `Version: ${version}`,
    `Source: ${sourceLabel}`,
    '',
    section('Pages it can access:', permissions.requiredHosts),
    '',
    section('Required browser permissions:', permissions.requiredApis),
    '',
    section('Optional permissions it may request later:', [...permissions.optionalHosts, ...permissions.optionalApis]),
    '',
    'Extensions run code in this Chromium profile. Install only if you trust the publisher and these access requests.',
  ].join('\n');
}

async function confirmExtensionPermissions(inspected, sourceLabel) {
  const response = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: 'Review extension access',
    message: `Install ${inspected.name}?`,
    detail: formatExtensionPermissionReview(inspected.name, inspected.version, sourceLabel, inspected.permissions),
    buttons: ['Cancel', 'Install extension'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return response.response === 1;
}

async function loadUnpackedExtension(extensionPath, persist = true, options = {}) {
  const absolutePath = path.resolve(extensionPath);
  const inspected = inspectExtensionDirectory(absolutePath);
  if (!inspected.ok) return inspected;
  const existing = [...loadedExtensionPaths.values()].find((item) => item.path === absolutePath);
  if (existing) return { ok: true, name: existing.name, id: existing.id, alreadyLoaded: true };
  if (persist && !await confirmExtensionPermissions(inspected, options.sourceLabel || 'Local extension package')) {
    return { ok: false, canceled: true, error: 'Extension installation canceled.' };
  }
  try {
    const extension = await browserSession.extensions.loadExtension(absolutePath, { allowFileAccess: false });
    if (options.expectedId && extension.id !== options.expectedId) {
      await browserSession.extensions.removeExtension(extension.id);
      return { ok: false, error: 'The downloaded extension ID did not match the Chrome Web Store listing.' };
    }
    loadedExtensionPaths.set(extension.id, { id: extension.id, name: inspected.name, version: inspected.version, path: absolutePath });
    if (persist) writeExtensionRegistry([...readExtensionRegistry(), absolutePath]);
    return { ok: true, name: inspected.name, id: extension.id };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message.slice(0, 240) : 'Electron could not load this extension.' };
  }
}

function listInstalledExtensions() {
  return [...loadedExtensionPaths.values()].map(({ id, name, version }) => ({ id, name, version }));
}

async function removeInstalledExtension(_event, extensionId) {
  if (typeof extensionId !== 'string' || !loadedExtensionPaths.has(extensionId)) {
    return { ok: false, error: 'That extension is not removable from this profile.' };
  }
  try {
    await browserSession.extensions.removeExtension(extensionId);
    const removedPath = loadedExtensionPaths.get(extensionId).path;
    loadedExtensionPaths.delete(extensionId);
    const remaining = [...loadedExtensionPaths.values()].map((item) => item.path);
    writeExtensionRegistry(remaining);
    const installRoot = path.resolve(extensionInstallRoot());
    const resolvedRemovedPath = path.resolve(removedPath);
    if (resolvedRemovedPath.startsWith(`${installRoot}${path.sep}`)) {
      fs.rmSync(resolvedRemovedPath, { recursive: true, force: true });
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Could not unload that extension.' };
  }
}

async function installExtensionFromDialog() {
  const result = await dialog.showOpenDialog({
    title: 'Install unpacked Chromium extension',
    properties: ['openDirectory'],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
  return loadUnpackedExtension(result.filePaths[0], true, { sourceLabel: 'Selected extension folder' });
}

async function installExtensionPackageFromDialog() {
  const result = await dialog.showOpenDialog({
    title: 'Install Chromium extension package (ZIP or CRX)',
    properties: ['openFile'],
    filters: [{ name: 'Extension package', extensions: ['zip', 'crx'] }],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
  const selectedPath = result.filePaths[0];
  const imported = path.extname(selectedPath).toLowerCase() === '.crx'
    ? await importExtensionCrx(selectedPath, extensionInstallRoot(), inspectExtensionDirectory)
    : await importExtensionZip(selectedPath, extensionInstallRoot(), inspectExtensionDirectory);
  if (!imported.ok || !imported.extensionPath) return imported;
  const loaded = await loadUnpackedExtension(imported.extensionPath, true, { sourceLabel: 'Local ZIP or CRX package' });
  if (!loaded.ok) fs.rmSync(imported.extensionPath, { recursive: true, force: true });
  return loaded;
}

const MAX_EXTENSION_DOWNLOAD_BYTES = 100 * 1024 * 1024;

async function readLimitedResponse(response) {
  const advertised = Number(response.headers.get('content-length') || 0);
  if (advertised > MAX_EXTENSION_DOWNLOAD_BYTES) throw new Error('The extension download is larger than 100 MB.');
  if (!response.body) throw new Error('The extension download had no response body.');
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_EXTENSION_DOWNLOAD_BYTES) {
      await reader.cancel();
      throw new Error('The extension download is larger than 100 MB.');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

async function downloadChromeWebStoreCrx(extensionId) {
  let current = trustedChromeExtensionDownloadUrl(buildChromeWebStoreDownloadUrl(extensionId));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    for (let redirect = 0; redirect <= 5; redirect += 1) {
      const response = await fetch(current, { redirect: 'manual', signal: controller.signal });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        current = location ? trustedChromeExtensionDownloadUrl(new URL(location, current).toString()) : null;
        if (!current) throw new Error('Chrome returned an untrusted extension download redirect.');
        continue;
      }
      if (!response.ok) throw new Error(`Chrome Web Store download failed with HTTP ${response.status}.`);
      return readLimitedResponse(response);
    }
    throw new Error('Chrome returned too many extension download redirects.');
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('Chrome Web Store download timed out.');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function installExtensionFromWebStore(_event, listingUrl) {
  const extensionId = extractChromeWebStoreExtensionId(listingUrl);
  if (!extensionId) return { ok: false, error: 'Paste a valid Chrome Web Store detail URL.' };
  try {
    const crx = await downloadChromeWebStoreCrx(extensionId);
    const imported = await importExtensionCrxBuffer(crx, extensionInstallRoot(), inspectExtensionDirectory);
    if (!imported.ok || !imported.extensionPath) return imported;
    const loaded = await loadUnpackedExtension(imported.extensionPath, true, {
      sourceLabel: `Chrome Web Store HTTPS download · listing ID ${extensionId}`,
      expectedId: extensionId,
    });
    if (!loaded.ok) fs.rmSync(imported.extensionPath, { recursive: true, force: true });
    return loaded;
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message.slice(0, 240) : 'Could not download that Chrome extension.' };
  }
}

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.nodeIntegrationInSubFrames = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;

    let allowed = false;
    try {
      const url = new URL(params.src);
      allowed = studyNavigation?.allowed(url.href) ?? false;
    } catch {
      allowed = false;
    }
    if (!allowed) event.preventDefault();
  });
  contents.on('did-attach-webview', (_event, guest) => {
    if (guest.session === browserSession) studyNavigation.attach(guest);
    else guest.destroy();
  });
});

function waitForServer(url, timeoutMs = 15_000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      const request = http.get(url, (response) => {
        response.resume();
        if (response.statusCode && response.statusCode < 500) return resolve();
        retry();
      });
      request.on('error', retry);
      request.setTimeout(1000, () => { request.destroy(); retry(); });
    };
    const retry = () => {
      if (Date.now() - started > timeoutMs) reject(new Error(`SnakeCity server did not start on port ${port}`));
      else setTimeout(poll, 150);
    };
    poll();
  });
}

function startServer() {
  if (process.env.SNAKECITY_URL) return Promise.resolve();
  const root = path.resolve(__dirname, '..');
  const unpackedRoot = app.isPackaged ? path.join(process.resourcesPath, 'app.asar.unpacked') : root;
  const tsx = path.join(unpackedRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  if (!fs.existsSync(tsx)) throw new Error('Missing tsx. Run npm install first.');
  serverProcess = spawn(process.env.NODE || process.execPath, [tsx, path.join(root, 'server.ts'), '--port', String(port)], {
    cwd: unpackedRoot,
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_ENV: process.env.NODE_ENV || 'production',
      ...(process.env.NODE ? {} : { ELECTRON_RUN_AS_NODE: '1' }),
    },
  });
  serverProcess.on('exit', (code) => { if (code && !app.isQuitting) console.error(`SnakeCity server exited with ${code}`); });
  return waitForServer(`http://127.0.0.1:${port}/`);
}

async function createWindow() {
  const root = path.resolve(__dirname, '..');
  const unpackedRoot = app.isPackaged ? path.join(process.resourcesPath, 'app.asar.unpacked') : root;
  const bundledExtensions = ['studyfish-ai-bridge', 'snakecity-shield'];
  for (const extensionName of bundledExtensions) {
    const extensionPath = path.join(unpackedRoot, 'extensions', extensionName);
    if (fs.existsSync(extensionPath)) {
      try {
        const extension = await browserSession.extensions.loadExtension(extensionPath, { allowFileAccess: true });
        const inspected = inspectExtensionDirectory(extensionPath);
        loadedExtensionPaths.set(extension.id, { id: extension.id, name: inspected.name || extensionName, version: inspected.version || '0', path: extensionPath });
      } catch (error) {
        console.warn(`Could not load bundled extension ${extensionName}:`, error);
      }
    }
  }
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#071016',
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });
  mainWindow = window;
  applicationContents = window.webContents;
  // Remote pages belong in the managed guest, never in the privileged app shell.
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const guardShellNavigation = (event, rawUrl) => {
    try {
      const target = new URL(event.url ?? rawUrl);
      const expected = new URL(serverUrl);
      if (target.origin === expected.origin && target.pathname === expected.pathname) return;
    } catch {}
    event.preventDefault();
  };
  window.webContents.on('will-navigate', guardShellNavigation);
  window.webContents.on('will-redirect', guardShellNavigation);
  await window.loadURL(serverUrl);
}

function handleDesktopCommand(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedDesktopSender(event, applicationContents, serverUrl)) {
      throw new Error('Desktop controls are available only from the SnakeCity application.');
    }
    return handler(event, ...args);
  });
}

app.whenReady().then(async () => {
  try {
    browserSession = session.fromPartition('persist:snakecity-browser');
    const { createStudyNavigation } = await import('./studyNavigation.mjs');
    studyNavigation = createStudyNavigation(browserSession);
    handleDesktopCommand('snakecity:set-study-mode', (_event, enabled) => studyNavigation.setEnabled(enabled));
    handleDesktopCommand('snakecity:install-extension', installExtensionFromDialog);
    handleDesktopCommand('snakecity:install-extension-package', installExtensionPackageFromDialog);
    handleDesktopCommand('snakecity:install-extension-webstore', installExtensionFromWebStore);
    handleDesktopCommand('snakecity:list-extensions', () => listInstalledExtensions());
    handleDesktopCommand('snakecity:remove-extension', removeInstalledExtension);
    await startServer();
    for (const extensionPath of readExtensionRegistry()) {
      const result = await loadUnpackedExtension(extensionPath, false);
      if (!result.ok) console.warn(`Skipping unavailable extension ${extensionPath}: ${result.error}`);
    }
    await createWindow();
  } catch (error) {
    console.error(error);
    app.quit();
  }
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  app.isQuitting = true;
  serverProcess?.kill();
});
