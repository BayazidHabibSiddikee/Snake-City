import assert from 'node:assert/strict';
import test from 'node:test';
import { getStudyPageFrameDirective, isAllowedDuringStudyMode, isAllowedStudyVideoFrame } from '../src/browser/studyMode.ts';

test('Study Mode permits local study tools, AI assistants, and the approved learning site', () => {
  assert.equal(isAllowedDuringStudyMode('chrome://tools/pdf-reader'), true);
  assert.equal(isAllowedDuringStudyMode('chrome://pdf-reader'), true);
  assert.equal(isAllowedDuringStudyMode('chrome://newtab'), false);
  assert.equal(isAllowedDuringStudyMode('chrome://version'), false);
  assert.equal(isAllowedDuringStudyMode('https://chatgpt.com/'), true);
  assert.equal(isAllowedDuringStudyMode('https://gemini.google.com/app'), true);
  assert.equal(isAllowedDuringStudyMode('https://copilot.microsoft.com/'), true);
  assert.equal(isAllowedDuringStudyMode('https://www.khanacademy.org/'), true);
  assert.equal(isAllowedDuringStudyMode('https://khanacademy.org.attacker.example/'), false);
});

test('Study Mode denies arbitrary browsing, social feeds, and generic video hosts', () => {
  assert.equal(isAllowedDuringStudyMode('https://example.com/lesson'), false);
  assert.equal(isAllowedDuringStudyMode('https://ocw.mit.edu/courses/'), false);
  assert.equal(isAllowedDuringStudyMode('https://www.youtube.com/watch?v=education'), false);
  assert.equal(isAllowedDuringStudyMode('https://coursera.org/feed'), false);
  assert.equal(isAllowedDuringStudyMode('https://openstax.org/shorts/clip'), false);
  assert.equal(isAllowedDuringStudyMode('https://www.youtube.com/embed/abcdefghijk'), false);
  assert.equal(
    isAllowedStudyVideoFrame('https://www.youtube-nocookie.com/embed/abcdefghijk', 'https://www.khanacademy.org'),
    true,
  );
  assert.equal(
    isAllowedStudyVideoFrame('https://www.youtube-nocookie.com/embed/abcdefghijk', 'https://chatgpt.com'),
    false,
  );
  assert.equal(isAllowedStudyVideoFrame('https://www.youtube.com/shorts/abcdefghijk', 'https://www.khanacademy.org'), false);
  assert.equal(
    isAllowedStudyVideoFrame('https://www.youtube.com/embed/abcdefghijk?list=PL12345678', 'https://www.khanacademy.org'),
    false,
  );
  assert.equal(isAllowedDuringStudyMode('javascript:alert(1)'), false);
});

test('proxied Khan Academy pages restrict nested frames to single-video embeds', () => {
  assert.equal(
    getStudyPageFrameDirective('https://www.khanacademy.org/science'),
    'frame-src https://www.youtube.com/embed/ https://www.youtube-nocookie.com/embed/;',
  );
  assert.equal(getStudyPageFrameDirective('https://khanacademy.org.attacker.example/'), '');
  assert.equal(getStudyPageFrameDirective('http://www.khanacademy.org/'), '');
  assert.equal(getStudyPageFrameDirective('https://chatgpt.com/'), '');
});
