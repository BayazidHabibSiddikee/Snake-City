const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
let window;
const timeout = setTimeout(() => { console.error('Extension session check timed out'); app.exit(1); }, 20_000);
app.whenReady().then(async () => {
  const partition = 'persist:snakecity-extension-test';
  const browserSession = session.fromPartition(partition);
  const { id } = await browserSession.extensions.loadExtension(path.resolve(__dirname, '../extensions/snakecity-shield'));
  window = new BrowserWindow({ show: false, webPreferences: { partition, sandbox: true, contextIsolation: true } });
  await window.loadURL('data:text/html,<title>extension session probe</title>');
  assert.equal((await window.webContents.executeJavaScript('location.href')).startsWith('data:text/html'), true);
  assert.ok(browserSession.extensions.getExtension(id));
  assert.equal(session.defaultSession.extensions.getExtension(id), null);
  console.log('PASS: extension and browser guest use one dedicated persistent Chromium session');
}).then(() => finish(0), (error) => { console.error(error); finish(1); });
function finish(code) { clearTimeout(timeout); window?.destroy(); app.exit(code); }
