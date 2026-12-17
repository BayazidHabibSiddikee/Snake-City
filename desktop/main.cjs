const { app, BrowserWindow, session } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const port = Number(process.env.SNAKECITY_PORT || 3111);
const serverUrl = process.env.SNAKECITY_URL || `http://127.0.0.1:${port}/?mode=browser`;
let serverProcess = null;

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
  const tsx = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  if (!fs.existsSync(tsx)) throw new Error('Missing tsx. Run npm install first.');
  serverProcess = spawn(process.env.NODE || process.execPath, [tsx, path.join(root, 'server.ts'), '--port', String(port)], {
    cwd: root,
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
  const bridgePath = path.resolve(__dirname, '..', 'extensions', 'studyfish-ai-bridge');
  if (fs.existsSync(bridgePath)) {
    await session.defaultSession.loadExtension(bridgePath, { allowFileAccess: true });
  }
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#071016',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  await window.loadURL(serverUrl);
}

app.whenReady().then(async () => {
  try {
    await startServer();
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
