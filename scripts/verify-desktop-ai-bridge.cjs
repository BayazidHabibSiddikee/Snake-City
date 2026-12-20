// Local fixtures only: no real assistant or user account is contacted.
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'snakecity-bridge-'));
app.setPath('userData', profile);
let window;
const deadline = setTimeout(() => { console.error('AI bridge check timed out'); app.exit(1); }, 20000);
app.whenReady().then(async () => {
  const fixture = () => new Response('<!doctype html><title>Assistant fixture</title><textarea></textarea><script>window.submits=0;document.addEventListener("submit",()=>window.submits++)</script>', { headers: { 'content-type': 'text/html' } });
  session.defaultSession.protocol.handle('http', fixture);
  session.defaultSession.protocol.handle('https', fixture);
  await session.defaultSession.extensions.loadExtension(path.resolve(__dirname, '../extensions/studyfish-ai-bridge'));
  window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  await window.loadURL('http://localhost:3111/');
  const receipt = await window.webContents.executeJavaScript(`new Promise(resolve => {
    const payload = {source:'snake-city',type:'study-material-request',requestId:'fixture',assistant:'ChatGPT',documentName:'<img src=x onerror=alert(1)>.pdf',text:'Photosynthesis uses light energy.'};
    const timer = setInterval(() => window.postMessage(payload, location.origin), 100);
    window.addEventListener('message', event => {
      if(event.data?.source === 'snake-city-bridge' && event.data.requestId === 'fixture') {clearInterval(timer);resolve(event.data.ok);}
    });
  })`);
  assert.equal(receipt, true);
  await window.loadURL('https://gemini.google.com/');
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(await window.webContents.executeJavaScript('Boolean(document.querySelector("#snake-city-study-bridge"))'), false);
  await window.loadURL('https://chatgpt.com/');
  await window.webContents.executeJavaScript(`new Promise(resolve => {const timer=setInterval(()=>{if(document.querySelector('#snake-city-study-bridge')){clearInterval(timer);resolve(true)}},50)})`);
  const result = await window.webContents.executeJavaScript(`(() => {
    const panel=document.querySelector('#snake-city-study-bridge');
    const before=document.querySelector('textarea').value;
    panel.querySelector('button').click();
    return {name:panel.querySelector('span').textContent,images:panel.querySelectorAll('img').length,before,after:document.querySelector('textarea').value,submits:window.submits};
  })()`);
  assert.equal(result.images, 0);
  assert.equal(result.name, '<img src=x onerror=alert(1)>.pdf');
  assert.equal(result.before, '');
  assert.match(result.after, /Photosynthesis uses light energy/);
  assert.equal(result.submits, 0);
  console.log('PASS: material acknowledged, limited to selected assistant, filename rendered as text, inserted only on click, never submitted');
}).then(() => finish(0), error => { console.error(error); finish(1); });
function finish(code) {
  clearTimeout(deadline);
  window?.destroy();
  fs.rmSync(profile, { recursive: true, force: true });
  app.exit(code);
}
