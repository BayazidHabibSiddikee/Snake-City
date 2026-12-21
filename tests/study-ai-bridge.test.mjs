import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

describe('Study material bridge', () => {
  it('notifies an already-open provider and only releases material to the chosen host', async () => {
    const source = await readFile(new URL('../extensions/studyfish-ai-bridge/background.js', import.meta.url), 'utf8');
    let listener;
    const notifications = [];
    const chrome = {
      runtime: { onMessage: { addListener(fn) { listener = fn; } } },
      storage: { session: { async set() {}, async get() { return {}; } } },
      tabs: {
        async query(query) { assert.deepEqual(Array.from(query.url), ['https://chatgpt.com/*', 'https://chat.openai.com/*']); return [{ id: 7 }]; },
        async sendMessage(id, message) { notifications.push({ id, type: message.type }); },
      },
    };
    vm.runInNewContext(source, { chrome, URL, Date, Promise });
    const send = (message, url) => new Promise((resolve) => listener(message, { url }, resolve));
    const stored = await send({ type: 'store-study-material', material: { assistant: 'ChatGPT', documentName: 'notes.pdf · page 2', text: 'Page two' } }, 'http://localhost/');
    assert.equal(stored.ok, true);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(notifications, [{ id: 7, type: 'study-material-updated' }]);
    const allowed = await send({ type: 'get-study-material' }, 'https://chatgpt.com/');
    assert.equal(allowed.material.text, 'Page two');
    const otherProvider = await send({ type: 'get-study-material' }, 'https://gemini.google.com/');
    assert.equal(otherProvider.material, null);
  });
});
