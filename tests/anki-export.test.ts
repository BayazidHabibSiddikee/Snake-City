import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import initSqlJsInline from 'sql.js/dist/sql-wasm-inline.js';
import {
  buildAnkiApkgBytes,
  computeAnkiFieldChecksum,
  sanitizeDeckFileName,
} from '../src/ankiExport.ts';

test('sanitizeDeckFileName normalizes deck names to clean .apkg filenames', () => {
  assert.equal(sanitizeDeckFileName('Biology Notes Chapter 3.pdf'), 'biology-notes-chapter-3.apkg');
  assert.equal(sanitizeDeckFileName('   '), 'ocrianano-deck.apkg');
});

test('computeAnkiFieldChecksum returns deterministic unsigned 32-bit integer', () => {
  const c1 = computeAnkiFieldChecksum('Newton Second Law');
  const c2 = computeAnkiFieldChecksum('Newton Second Law');
  const c3 = computeAnkiFieldChecksum('Thermodynamics');
  assert.equal(c1, c2);
  assert.notEqual(c1, c3);
  assert.ok(c1 >= 0 && c1 <= 0xffffffff);
});

test('buildAnkiApkgBytes creates valid ZIP containing media and SQLite collection.anki2', async () => {
  const result = await buildAnkiApkgBytes({
    deckName: 'Ocrianano :: Alpine Physics',
    cards: [
      { q: 'What is F = ma?', a: 'Force equals mass times acceleration.' },
      { q: 'Unit of Force\n(SI)?', a: 'Newton (N) = kg·m/s²', tags: ['physics', 'motion'] },
    ],
    createdAtMs: 1734000000000,
  });

  assert.equal(result.cardCount, 2);
  assert.equal(result.fileName, 'ocrianano-alpine-physics.apkg');
  assert.ok(result.bytes.byteLength > 500);

  const zip = await JSZip.loadAsync(result.bytes);
  const mediaFile = zip.file('media');
  const dbFile = zip.file('collection.anki2');
  assert.ok(mediaFile, 'media manifest must exist inside .apkg');
  assert.ok(dbFile, 'collection.anki2 SQLite DB must exist inside .apkg');

  const mediaJson = await mediaFile.async('string');
  assert.equal(mediaJson, '{}');

  const dbBytes = await dbFile.async('uint8array');
  const headerStr = new TextDecoder('ascii').decode(dbBytes.subarray(0, 15));
  assert.equal(headerStr, 'SQLite format 3');

  const loader =
    typeof initSqlJsInline === 'function'
      ? initSqlJsInline
      : (initSqlJsInline as unknown as { default: typeof initSqlJsInline }).default;
  const SQL = await loader();
  const db = new SQL.Database(dbBytes);
  try {
    const colRows = db.exec('SELECT decks, models FROM col');
    assert.equal(colRows.length, 1);
    const decks = JSON.parse(String(colRows[0].values[0][0])) as Record<string, { name: string }>;
    const deckNames = Object.values(decks).map((d) => d.name);
    assert.ok(deckNames.includes('Ocrianano :: Alpine Physics'));

    const notesRows = db.exec('SELECT flds, sfld, tags FROM notes ORDER BY id ASC');
    assert.equal(notesRows[0].values.length, 2);
    const sep = String.fromCharCode(0x1f);
    assert.equal(notesRows[0].values[0][0], `What is F = ma?${sep}Force equals mass times acceleration.`);
    assert.ok(String(notesRows[0].values[1][0]).includes('Unit of Force<br>(SI)?'));

    const cardRows = db.exec('SELECT id, nid, did, due FROM cards ORDER BY due ASC');
    assert.equal(cardRows[0].values.length, 2);
    assert.equal(cardRows[0].values[0][3], 1);
    assert.equal(cardRows[0].values[1][3], 2);
  } finally {
    db.close();
  }
});

test('buildAnkiApkgBytes rejects empty flashcard lists', async () => {
  await assert.rejects(
    () => buildAnkiApkgBytes({ deckName: 'Empty', cards: [{ q: '  ', a: 'ans' }] }),
    /At least one flashcard/,
  );
});
