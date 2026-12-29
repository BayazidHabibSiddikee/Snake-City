import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import http from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import fs from 'node:fs';

const version = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
async function freePort() {
  const listener = net.createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return port;
}
async function waitFor(predicate, label) {
  const deadline = Date.now() + 15000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Timeout: ' + label);
    await delay(25);
  }
}
async function run(mode, exercise) {
  const port = await freePort();
  const env = {...process.env, NODE_ENV:'production', PORT:String(port), TRUST_PROXY_HOPS:'0', GEMINI_API_KEY:''};
  delete env.BROWSER_RELAY_MODE;
  if (mode) env.BROWSER_RELAY_MODE = mode;
  const child = spawn(process.execPath, ['--import','./tests/fixtures/browser-relay-upstream.mjs','server/index.js'], {env, stdio:['ignore','pipe','pipe']});
  let logs = '';
  child.stdout.on('data', buf => logs += buf);
  child.stderr.on('data', buf => logs += buf);
  const root = 'http://127.0.0.1:' + port;
  try {
    await waitFor(() => logs.includes('server running'), 'server startup');
    const request = (route, path, signal, headers) => fetch(root + '/api/browser/' + route + '?url=' + encodeURIComponent('https://93.184.216.34' + path), {signal, headers});
    assert.equal((await (await fetch(root+'/api/healthz')).json()).version, version);
    assert.equal((await fetch(root+'/api/readyz')).status, 200);
    await exercise(request, () => logs, root);
  } catch (error) {
    console.error(logs);
    throw error;
  } finally {
    child.kill('SIGTERM');
    await Promise.race([once(child,'exit'),delay(1500)]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
}
await run(undefined, async (request, logs, root) => {
  for (const route of ['proxy','media-download']) {
    const res = await request(route, '/ok');
    assert.equal(res.status,403);
    assert.match(await res.text(), /native Chromium/);
    assert.equal(res.headers.get('cache-control'),'no-store');
  }
  assert.equal((await fetch(root+'/?mode=browser')).status,200);
  assert.doesNotMatch(logs(), /RELAY_FIXTURE/);
});
await run('private', async (request, logs, root) => {
  for (const headers of [{'x-forwarded-for':'127.0.0.1'}, {'sec-fetch-site':'cross-site'}, {host:'stranger.example'}]) {
    const status = await new Promise((resolve,reject) => {
      http.get(root + '/api/browser/proxy?url=https%3A%2F%2F93.184.216.34%2Fblocked', { headers }, res => { res.resume(); resolve(res.statusCode); }).on('error',reject);
    });
    assert.equal(status,403,JSON.stringify(headers));
  }
  assert.doesNotMatch(logs(), /RELAY_FIXTURE/);
  const a = new AbortController(), b = new AbortController();
  const holdA = request('proxy','/hold-a',a.signal).catch(error => error);
  const holdB = request('media-download','/hold-b',b.signal).catch(error => error);
  try {
    await waitFor(() => logs().includes('/hold-a') && logs().includes('/hold-b'), 'both upstream requests');
    const busy = await request('proxy','/third');
    assert.equal(busy.status,429);
    assert.ok(busy.headers.get('retry-after'));
    assert.doesNotMatch(logs(), /RELAY_FIXTURE \/third/);
  } finally {
    a.abort(); b.abort();
    await Promise.all([holdA,holdB]);
  }
  // A closed client releases capacity; no timed-out connection required.
  await delay(200);
  for (const path of ['/framed','/ancestors']) {
    const res = await request('proxy',path);
    assert.equal(res.status,403);
    assert.doesNotMatch(await res.text(), /not for embedding/);
  }
  assert.equal((await request('proxy','/oversize')).status,413);
  const page = await request('proxy','/ok');
  assert.equal(page.status,200);
  assert.match(page.headers.get('content-security-policy'), /sandbox/);
  assert.match(page.headers.get('content-security-policy'), /script-src 'none'/);
  assert.match(await page.text(), /http-equiv="Content-Security-Policy"/);
  assert.equal((await request('media-download','/ok')).status,415);
  const media = await request('media-download','/media');
  assert.equal(media.status,200);
  assert.deepEqual(new Uint8Array(await media.arrayBuffer()),new Uint8Array([1,2,3]));
});
console.log('Public relay disabled; private relay limits, cancellation recovery, page policies, media type, size, health/version and shell passed.');
