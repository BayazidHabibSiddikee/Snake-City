import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrowserRelayBudget, browserRelayAllowed, readBrowserRelayMode } from '../server/browserRelay.ts';
import { readResponseBodyWithLimit, fetchWithSafeRedirects } from '../server/security.ts';

test('production default and invalid relay modes fail closed; dev defaults to local only', () => {
  assert.equal(readBrowserRelayMode(undefined, true), 'disabled');
  assert.equal(readBrowserRelayMode(undefined, false), 'loopback');
  assert.equal(readBrowserRelayMode('PUBLIC', false), 'disabled');
  assert.equal(browserRelayAllowed('disabled', '127.0.0.1', 'localhost:3000', false, 'same-origin'), false);
  assert.equal(browserRelayAllowed('loopback', '::ffff:127.0.0.1', '127.0.0.1:3000', false, 'same-origin'), true);
  assert.equal(browserRelayAllowed('loopback', '192.168.1.5', '192.168.1.1:3000', false, 'same-origin'), false);
});

test('private relay rejects public peers, proxy forwarding, rebinding hosts and cross-site browser requests', () => {
  for (const peer of ['192.168.1.5', '10.1.2.3', '172.31.1.4', 'fd12::1']) {
    assert.equal(browserRelayAllowed('private', peer, '192.168.1.1:3000', false, 'same-origin'), true);
  }
  for (const peer of ['8.8.8.8', '169.254.1.1', '100.64.0.1', '172.32.1.1', '2001:db8::1']) {
    assert.equal(browserRelayAllowed('private', peer, 'localhost:3000', false, 'same-origin'), false);
  }
  assert.equal(browserRelayAllowed('private', '127.0.0.1', 'localhost:3000', true, 'same-origin'), false);
  assert.equal(browserRelayAllowed('private', '127.0.0.1', 'unrelated.example:3000', false, 'same-origin'), false);
  assert.equal(browserRelayAllowed('private', '127.0.0.1', 'localhost:3000', false, 'cross-site'), false);
});

test('combined request leases enforce two per client and eight total, including idempotent release', () => {
  const budget = new BrowserRelayBudget();
  const leases = Array.from({length: 8}, (_,i) => budget.acquire('ip-' + Math.floor(i/2)));
  assert.ok(leases.every(Boolean));
  assert.equal(budget.acquire('new'), null);
  assert.equal(budget.acquire('ip-0'), null);
  leases[0]!(); leases[0]!();
  const replacement = budget.acquire('new');
  assert.ok(replacement);
  assert.equal(budget.acquire('newer'), null);
  for (const release of leases) release!();
  replacement!();
  assert.ok(budget.acquire('ip-0'));
});

test('byte limit accepts exact boundary but rejects an extra byte', async () => {
  assert.deepEqual(await readResponseBodyWithLimit(new Response('abcd'), 4), { text:'abcd', bytesRead:4, truncated:false });
  assert.deepEqual(await readResponseBodyWithLimit(new Response('abcde'), 4), { text:'abcd', bytesRead:4, truncated:true });
});

test('cancel during DNS prevents any outbound fetch', async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(fetchWithSafeRedirects('https://example.com', {
    headers:{}, signal:controller.signal,
    lookupFn:async () => { controller.abort(); return [{address:'93.184.216.34', family:4}]; },
    fetchFn:async () => { calls++; return new Response('unexpected'); },
  }), /abort/i);
  assert.equal(calls, 0);
});
