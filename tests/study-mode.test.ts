import assert from 'node:assert/strict';
import test from 'node:test';
import { isAllowedDuringStudyMode } from '../src/browser/studyMode.ts';

test('Study Mode permits local reader routes and configured AI assistants', () => {
  assert.equal(isAllowedDuringStudyMode('chrome://tools/pdf-reader'), true);
  assert.equal(isAllowedDuringStudyMode('https://chatgpt.com/'), true);
  assert.equal(isAllowedDuringStudyMode('https://gemini.google.com/app'), true);
  assert.equal(isAllowedDuringStudyMode('https://ocw.mit.edu/courses/'), true);
  assert.equal(isAllowedDuringStudyMode('https://subdomain.khanacademy.org/math'), true);
});

test('Study Mode denies arbitrary browsing, social feeds, and generic video hosts', () => {
  assert.equal(isAllowedDuringStudyMode('https://example.com/lesson'), false);
  assert.equal(isAllowedDuringStudyMode('https://www.youtube.com/watch?v=education'), false);
  assert.equal(isAllowedDuringStudyMode('https://coursera.org/feed'), false);
  assert.equal(isAllowedDuringStudyMode('https://openstax.org/shorts/clip'), false);
  assert.equal(isAllowedDuringStudyMode('javascript:alert(1)'), false);
});
