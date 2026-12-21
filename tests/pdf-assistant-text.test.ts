import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPdfAssistantExcerpt } from '../src/browser/pdfAssistantText.ts';

test('PDF assistant excerpts label pages, identify missing text, and disclose truncation', async () => {
  const text = await buildPdfAssistantExcerpt(1, 3, async (page) => page === 1 ? 'First page' : page === 2 ? '' : 'x'.repeat(100), 80);
  assert.match(text, /\[Page 1\]\nFirst page/);
  assert.match(text, /\[Page 2: no readable text extracted\.\]/);
  assert.match(text, /Document text truncated/);
  assert.equal(await buildPdfAssistantExcerpt(1, 2, async () => ''), '');
  assert.equal(await buildPdfAssistantExcerpt(3, 3, async () => 'One page'), '[Page 3]\nOne page');
});
