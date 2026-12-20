import assert from 'node:assert/strict';
import test from 'node:test';
import { isAllowedDuringStudyMode } from '../src/browser/studyMode.ts';

test('Study Mode permits local study tools and configured AI assistants only', () => {
  assert.equal(isAllowedDuringStudyMode('chrome://tools/pdf-reader'), true);
  assert.equal(isAllowedDuringStudyMode('chrome://pdf-reader'), true);
  assert.equal(isAllowedDuringStudyMode('chrome://newtab'), false);
  assert.equal(isAllowedDuringStudyMode('chrome://version'), false);
  assert.equal(isAllowedDuringStudyMode('https://chatgpt.com/'), true);
  assert.equal(isAllowedDuringStudyMode('https://gemini.google.com/app'), true);
  assert.equal(isAllowedDuringStudyMode('https://copilot.microsoft.com/'), true);
});

test('Study Mode denies arbitrary browsing, social feeds, and generic video hosts', () => {
  assert.equal(isAllowedDuringStudyMode('https://example.com/lesson'), false);
  assert.equal(isAllowedDuringStudyMode('https://ocw.mit.edu/courses/'), false);
  assert.equal(isAllowedDuringStudyMode('https://www.youtube.com/watch?v=education'), false);
  assert.equal(isAllowedDuringStudyMode('https://coursera.org/feed'), false);
  assert.equal(isAllowedDuringStudyMode('https://openstax.org/shorts/clip'), false);
  assert.equal(isAllowedDuringStudyMode('javascript:alert(1)'), false);
});
