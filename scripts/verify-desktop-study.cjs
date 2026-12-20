// Run with: xvfb-run -a node_modules/.bin/electron scripts/verify-desktop-study.cjs
const { app, BrowserWindow, session } = require('electron');
const https = require('node:https');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

app.commandLine.appendSwitch('host-resolver-rules', 'MAP chatgpt.com 127.0.0.1, MAP example.com 127.0.0.1');
app.commandLine.appendSwitch('no-proxy-server');
let window;
let server;
let certDir;
const deadline = setTimeout(() => { console.error('Desktop study check timed out'); app.exit(1); }, 25_000);

app.whenReady().then(async () => {
  const hits = [];
  certDir = mkdtempSync(join(tmpdir(), 'snakecity-study-'));
  const keyPath = join(certDir, 'key.pem');
  const certPath = join(certDir, 'cert.pem');
  const certResult = spawnSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath,
    '-out', certPath, '-subj', '/CN=chatgpt.com', '-days', '1',
    '-addext', 'subjectAltName=DNS:chatgpt.com,DNS:example.com',
  ]);
  assert.equal(certResult.status, 0, certResult.stderr.toString());
  server = https.createServer({ key: readFileSync(keyPath), cert: readFileSync(certPath) }, (request, response) => {
    hits.push(request.url);
    if (request.url === '/redirect') {
      response.writeHead(302, { location: `http://example.com:${server.address().port}/blocked-redirect` });
      response.end();
      return;
    }
    response.setHeader('content-type', 'text/html');
    response.end('<!doctype html><title>Study navigation fixture</title><p>Lesson</p>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const browserSession = session.fromPartition('persist:snakecity-test-study');
  const { createStudyNavigation } = await import('../desktop/studyNavigation.mjs');
  const policy = createStudyNavigation(browserSession);
  window = new BrowserWindow({ show: false, webPreferences: { partition: 'persist:snakecity-test-study', sandbox: true, contextIsolation: true, nodeIntegration: false } });
  app.on('certificate-error', (event, _webContents, _url, _error, _certificate, callback) => {
    event.preventDefault();
    callback(true);
  });
  policy.setEnabled(true);
  policy.attach(window.webContents);
  const approved = `https://chatgpt.com:${port}`;
  const blocked = `http://example.com:${port}`;
  await window.loadURL(`${approved}/lesson`);
  assert.ok(hits.includes('/lesson'), `Expected local lesson request; loaded ${window.webContents.getURL()}, received ${JSON.stringify(hits)}`);
  await assert.rejects(window.loadURL(`${blocked}/blocked-direct`));
  assert.ok(!hits.includes('/blocked-direct'));
  await assert.rejects(window.loadURL(`${approved}/redirect`));
  assert.ok(hits.includes('/redirect'));
  assert.ok(!hits.includes('/blocked-redirect'));
  await window.loadURL(`${approved}/lesson`);
  await window.webContents.executeJavaScript(`window.open(${JSON.stringify(`${blocked}/blocked-popup`)})`);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  assert.ok(!hits.includes('/blocked-popup'));
  const popupLoaded = new Promise((resolve) => window.webContents.once('did-finish-load', resolve));
  await window.webContents.executeJavaScript(`window.open(${JSON.stringify(`${approved}/approved-popup`)})`);
  await popupLoaded;
  assert.ok(hits.includes('/approved-popup'));
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  await window.webContents.executeJavaScript(`const frame = document.createElement('iframe'); frame.src = ${JSON.stringify(`${blocked}/blocked-embed`)}; document.body.append(frame);`);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.ok(!hits.includes('/blocked-embed'));
  policy.setEnabled(false);
  await window.loadURL(`https://example.com:${port}/browsing-restored`);
  assert.ok(hits.includes('/browsing-restored'));
  const blankLoaded = new Promise((resolve) => window.webContents.once('did-finish-load', resolve));
  policy.setEnabled(true);
  await blankLoaded;
  assert.equal(window.webContents.getURL(), 'about:blank');
  console.log('PASS: native approved navigation, blocked direct requests/redirects/popups, restored browsing, and clearing existing pages');
}).then(() => {
  clearTimeout(deadline);
  window?.destroy();
  server?.close();
  if (certDir) rmSync(certDir, { recursive: true, force: true });
  app.exit(0);
}).catch((error) => {
  console.error(error);
  clearTimeout(deadline);
  window?.destroy();
  server?.close();
  if (certDir) rmSync(certDir, { recursive: true, force: true });
  app.exit(1);
});
