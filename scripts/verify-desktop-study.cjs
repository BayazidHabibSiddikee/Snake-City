// Run with: xvfb-run -a node_modules/.bin/electron scripts/verify-desktop-study.cjs
const { app, BrowserWindow, session } = require('electron');
const http = require('node:http');
const assert = require('node:assert/strict');

app.commandLine.appendSwitch('host-resolver-rules', 'MAP khanacademy.org 127.0.0.1, MAP example.com 127.0.0.1');
app.commandLine.appendSwitch('no-proxy-server');
let window;
let server;
const deadline = setTimeout(() => { console.error('Desktop study check timed out'); app.exit(1); }, 25_000);

app.whenReady().then(async () => {
  const hits = [];
  server = http.createServer((request, response) => {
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
  policy.setEnabled(true);
  policy.attach(window.webContents);
  const approved = `http://khanacademy.org:${port}`;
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
  await window.loadURL(`${blocked}/browsing-restored`);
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
  app.exit(0);
}).catch((error) => {
  console.error(error);
  clearTimeout(deadline);
  window?.destroy();
  server?.close();
  app.exit(1);
});
