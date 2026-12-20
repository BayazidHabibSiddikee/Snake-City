import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isSafeArenaBase64Chunk,
  MAX_ACTIVE_FILE_TRANSFERS_PER_CLIENT,
  MAX_ARENA_FILE_BYTES,
  MAX_ARENA_FILE_CHUNKS,
  sanitizeArenaChatText,
  sanitizeArenaFileName,
  sanitizeArenaMime,
} from '../server/arenaModeration.ts';
import { ARENA_FILE_CHUNK_BYTES } from '../src/arena/fileTransfer.ts';

test('arena moderation redacts configured terms and keeps chat text plain', () => {
  assert.equal(sanitizeArenaChatText('  hello <b>world</b>  ', ['world']), 'hello b ••• /b');
  assert.equal(sanitizeArenaChatText('\n\t', ['bad']), '');
});

test('arena file metadata is bounded and path-safe', () => {
  assert.equal(sanitizeArenaFileName('../private\\notes.txt'), '.._private_notes.txt');
  assert.equal(sanitizeArenaMime('Application/PDF'), 'application/pdf');
  assert.equal(sanitizeArenaMime('not a mime'), 'application/octet-stream');
  assert.equal(MAX_ARENA_FILE_BYTES, 1024 * 1024 * 1024);
  assert.equal(MAX_ARENA_FILE_CHUNKS, Math.ceil(MAX_ARENA_FILE_BYTES / ARENA_FILE_CHUNK_BYTES));
  assert.equal(MAX_ACTIVE_FILE_TRANSFERS_PER_CLIENT, 2);
});

test('arena file chunks must be bounded base64', () => {
  assert.equal(isSafeArenaBase64Chunk('SGVsbG8='), true);
  assert.equal(isSafeArenaBase64Chunk('not base64!'), false);
  assert.equal(isSafeArenaBase64Chunk(''), false);
  assert.equal(isSafeArenaBase64Chunk('AAAA', 3), false);
});
