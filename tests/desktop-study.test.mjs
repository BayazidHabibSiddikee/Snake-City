import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createStudyNavigation } from '../desktop/studyNavigation.mjs';

test('desktop study policy guards requests, redirects, popups, and existing pages', () => {
  let beforeRequest;
  const policy = createStudyNavigation({ webRequest: { onBeforeRequest(fn) { beforeRequest = fn; } } });
  const guest = new EventEmitter();
  let url = 'https://example.com/';
  let stopped = false;
  let openWindow;
  guest.id = 12;
  guest.getURL = () => url;
  guest.stop = () => { stopped = true; };
  guest.loadURL = async (target) => { url = target; };
  guest.setWindowOpenHandler = (handler) => { openWindow = handler; };
  policy.attach(guest);
  policy.setEnabled(true);
  assert.equal(stopped, true);
  assert.equal(url, 'about:blank');
  const canceled = (target, resourceType = 'mainFrame', webContentsId = 12, initiatorOrigin) => {
    let result;
    beforeRequest({ url: target, resourceType, webContentsId, initiatorOrigin }, (response) => { result = response.cancel; });
    return result;
  };
  assert.equal(canceled('https://example.com'), true);
  assert.equal(canceled('https://youtube.com/shorts/a', 'subFrame'), true);
  assert.equal(
    canceled('https://www.youtube-nocookie.com/embed/abcdefghijk', 'subFrame', 12, 'https://www.khanacademy.org'),
    false,
  );
  assert.equal(
    canceled('https://www.youtube-nocookie.com/embed/abcdefghijk', 'subFrame', 12, 'https://chatgpt.com'),
    true,
  );
  assert.equal(canceled('https://gemini.google.com/app'), false);
  assert.equal(canceled('https://cdn.example.com/app.js', 'script'), false);
  assert.equal(canceled('http://127.0.0.1:3111/', 'mainFrame', 99), false);
  for (const type of ['will-navigate', 'will-redirect']) {
    let prevented = false;
    guest.emit(type, { url: 'https://example.com', preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
  }
  assert.deepEqual(openWindow({ url: 'https://example.com' }), { action: 'deny' });
  assert.equal(url, 'about:blank');
  assert.deepEqual(openWindow({ url: 'https://chatgpt.com/' }), { action: 'deny' });
  assert.equal(url, 'https://chatgpt.com/');
  assert.throws(() => policy.setEnabled('false'), TypeError);
  policy.setEnabled(false);
  assert.equal(canceled('https://example.com'), false);
  assert.equal(policy.allowed('file:///etc/passwd'), false);
  assert.equal(policy.allowed('javascript:alert(1)'), false);
  policy.setEnabled(true);
  guest.emit('destroyed');
  assert.equal(canceled('https://example.com'), false);
});
