import JSZip from 'jszip';
import initSqlJsInline from 'sql.js/dist/sql-wasm-inline.js';
import type { SqlJsStatic } from 'sql.js';

export interface AnkiFlashcardInput {
  q: string;
  a: string;
  tags?: string[];
}

export interface AnkiExportOptions {
  deckName: string;
  cards: ReadonlyArray<AnkiFlashcardInput>;
  createdAtMs?: number;
}

export interface AnkiExportResult {
  bytes: Uint8Array;
  cardCount: number;
  deckName: string;
  fileName: string;
}

let cachedSqlJsPromise: Promise<SqlJsStatic> | null = null;

async function getSqlJs(): Promise<SqlJsStatic> {
  if (!cachedSqlJsPromise) {
    const loader =
      typeof initSqlJsInline === 'function'
        ? initSqlJsInline
        : (initSqlJsInline as unknown as { default: typeof initSqlJsInline }).default;
    cachedSqlJsPromise = loader();
  }
  return cachedSqlJsPromise;
}

function escapeHtmlText(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br>');
}

function stripTagsAndEntities(raw: string): string {
  return String(raw ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Computes Anki's unsigned 32-bit field checksum (first 8 hex chars of UTF-8 SHA-1).
 */
export function computeAnkiFieldChecksum(text: string): number {
  const bytes = new TextEncoder().encode(text);
  const words: number[] = [];
  for (let i = 0; i < bytes.length; i += 1) {
    words[i >> 2] = (words[i >> 2] ?? 0) | (bytes[i] << (24 - (i % 4) * 8));
  }
  const bitLen = bytes.length * 8;
  words[bitLen >> 5] = (words[bitLen >> 5] ?? 0) | (0x80 << (24 - (bitLen % 32)));
  const totalLen = (((bitLen + 64) >> 9) << 4) + 16;
  while (words.length < totalLen) words.push(0);
  words[totalLen - 1] = bitLen >>> 0;

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;

  const w = new Int32Array(80);
  const rotl = (v: number, n: number) => (v << n) | (v >>> (32 - n));

  for (let i = 0; i < totalLen; i += 16) {
    for (let j = 0; j < 16; j += 1) w[j] = words[i + j] | 0;
    for (let j = 16; j < 80; j += 1) {
      w[j] = rotl(w[j - 3] ^ w[j - 8] ^ w[j - 14] ^ w[j - 16], 1);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let j = 0; j < 80; j += 1) {
      let f = 0;
      let k = 0;
      if (j < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (j < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (j < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (rotl(a, 5) + f + e + k + w[j]) | 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
  }

  return h0 >>> 0;
}

const GUID_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+,-./:;<=>?@[]^_`{|}~';

function encodeNoteGuid(seedNum: number, index: number): string {
  let n = Math.abs((seedNum ^ ((index + 1) * 2654435761)) >>> 0) + 100000;
  let out = '';
  const base = GUID_ALPHABET.length;
  for (let i = 0; i < 10; i += 1) {
    out = GUID_ALPHABET[n % base] + out;
    n = Math.floor(n / base) + (index + 7) * (i + 3);
  }
  return out;
}

export function sanitizeDeckFileName(rawName: string): string {
  const stem = String(rawName ?? 'study-deck')
    .replace(/\.[^/.]+$/, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  return `${stem || 'ocrianano-deck'}.apkg`;
}

/**
 * Generates an offline-ready Anki `.apkg` archive (`collection.anki2` SQLite + `media` manifest)
 * from Ocrianano study flashcards.
 */
export async function buildAnkiApkgBytes(options: AnkiExportOptions): Promise<AnkiExportResult> {
  const cleanCards = options.cards
    .map((c) => ({
      q: String(c.q ?? '').trim(),
      a: String(c.a ?? '').trim(),
      tags: Array.isArray(c.tags) ? c.tags : ['ocrianano'],
    }))
    .filter((c) => c.q.length > 0 && c.a.length > 0);

  if (cleanCards.length === 0) {
    throw new Error('At least one flashcard with a question and answer is required.');
  }

  const nowMs = options.createdAtMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const deckTitle = (options.deckName || 'Ocrianano Study Deck').trim().slice(0, 120);
  const fileName = sanitizeDeckFileName(deckTitle);

  const deckId = Math.max(1000000000000, nowMs);
  const modelId = deckId + 1;

  const modelsJson = JSON.stringify({
    [String(modelId)]: {
      id: modelId,
      name: 'Ocrianano Basic Card',
      type: 0,
      mod: nowSec,
      usn: -1,
      sortf: 0,
      did: deckId,
      tmpls: [
        {
          name: 'Card 1',
          ord: 0,
          qfmt: '{{Front}}',
          afmt: '{{FrontSide}}\n\n<hr id="answer">\n\n{{Back}}',
          bqfmt: '',
          bafmt: '',
          did: null,
          bfont: '',
          bsize: 0,
        },
      ],
      flds: [
        { name: 'Front', ord: 0, sticky: false, rtl: false, font: 'Arial', size: 20, media: [] },
        { name: 'Back', ord: 1, sticky: false, rtl: false, font: 'Arial', size: 20, media: [] },
      ],
      css: '.card { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 20px; text-align: center; color: #1f2937; background-color: #ffffff; line-height: 1.5; padding: 20px; }',
      latexPre: '\\documentclass[12pt]{article}\n\\special{papersize=3in,5in}\n\\usepackage[utf8]{inputenc}\n\\usepackage{amssymb,amsmath}\n\\pagestyle{empty}\n\\setlength{\\parindent}{0in}\n\\begin{document}\n',
      latexPost: '\\end{document}',
      latexsvg: false,
      req: [[0, 'any', [0]]],
      tags: [],
      vers: [],
    },
  });

  const decksJson = JSON.stringify({
    '1': {
      id: 1,
      mod: nowSec,
      name: 'Default',
      usn: 0,
      lrnToday: [0, 0],
      revToday: [0, 0],
      newToday: [0, 0],
      timeToday: [0, 0],
      collapsed: false,
      browserCollapsed: false,
      desc: '',
      dyn: 0,
      conf: 1,
      extendNew: 0,
      extendRev: 0,
    },
    [String(deckId)]: {
      id: deckId,
      mod: nowSec,
      name: deckTitle,
      usn: -1,
      lrnToday: [0, 0],
      revToday: [0, 0],
      newToday: [0, 0],
      timeToday: [0, 0],
      collapsed: false,
      browserCollapsed: false,
      desc: 'Exported from Ocrianano Study Assistant for offline Anki review.',
      dyn: 0,
      conf: 1,
      extendNew: 0,
      extendRev: 0,
    },
  });

  const confJson = JSON.stringify({
    activeDecks: [1],
    curDeck: deckId,
    newSpread: 0,
    collapseTime: 1200,
    timeLim: 0,
    estTimes: true,
    dueCounts: true,
    curModel: modelId,
    nextPos: cleanCards.length + 1,
    sortType: 'noteFld',
    sortBackwards: false,
    addToCur: true,
  });

  const dconfJson = JSON.stringify({
    '1': {
      id: 1,
      mod: 0,
      name: 'Default',
      usn: 0,
      maxTaken: 60,
      autoplay: true,
      timer: 0,
      replayq: true,
      new: { bury: false, delays: [1, 10], initialFactor: 2500, ints: [1, 4, 7], order: 1, perDay: 20 },
      rev: { bury: false, ease4: 1.3, ivlFct: 1, maxIvl: 36500, perDay: 200, hardFactor: 1.2 },
      lapse: { delays: [10], leechAction: 0, leechFails: 8, minInt: 1, mult: 0 },
    },
  });

  const SQL = await getSqlJs();
  const db = new SQL.Database();

  try {
    db.run(`
      CREATE TABLE col (
        id integer primary key,
        crt integer not null,
        mod integer not null,
        scm integer not null,
        ver integer not null,
        dty integer not null,
        usn integer not null,
        ls integer not null,
        conf text not null,
        models text not null,
        decks text not null,
        dconf text not null,
        tags text not null
      );
      CREATE TABLE notes (
        id integer primary key,
        guid text not null,
        mid integer not null,
        mod integer not null,
        usn integer not null,
        tags text not null,
        flds text not null,
        sfld integer not null,
        csum integer not null,
        flags integer not null,
        data text not null
      );
      CREATE TABLE cards (
        id integer primary key,
        nid integer not null,
        did integer not null,
        ord integer not null,
        mod integer not null,
        usn integer not null,
        type integer not null,
        queue integer not null,
        due integer not null,
        ivl integer not null,
        factor integer not null,
        reps integer not null,
        lapses integer not null,
        left integer not null,
        odue integer not null,
        odid integer not null,
        flags integer not null,
        data text not null
      );
      CREATE TABLE revlog (
        id integer primary key,
        cid integer not null,
        usn integer not null,
        ease integer not null,
        ivl integer not null,
        lastIvl integer not null,
        factor integer not null,
        time integer not null,
        type integer not null
      );
      CREATE TABLE graves (
        usn integer not null,
        oid integer not null,
        type integer not null
      );
      CREATE INDEX ix_notes_usn on notes (usn);
      CREATE INDEX ix_cards_usn on cards (usn);
      CREATE INDEX ix_revlog_usn on revlog (usn);
      CREATE INDEX ix_cards_nid on cards (nid);
      CREATE INDEX ix_cards_sched on cards (did, queue, due);
      CREATE INDEX ix_revlog_cid on revlog (cid);
      CREATE INDEX ix_notes_csum on notes (csum);
    `);

    db.run(
      `INSERT INTO col (id, crt, mod, scm, ver, dty, usn, ls, conf, models, decks, dconf, tags)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [1, nowSec, nowMs, nowMs, 11, 0, 0, 0, confJson, modelsJson, decksJson, dconfJson, '{}'],
    );

    const noteStmt = db.prepare(
      `INSERT INTO notes (id, guid, mid, mod, usn, tags, flds, sfld, csum, flags, data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const cardStmt = db.prepare(
      `INSERT INTO cards (id, nid, did, ord, mod, usn, type, queue, due, ivl, factor, reps, lapses, left, odue, odid, flags, data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const fieldSep = String.fromCharCode(0x1f);
    for (let i = 0; i < cleanCards.length; i += 1) {
      const card = cleanCards[i];
      const noteId = nowMs + i * 2 + 10;
      const cardId = noteId + 1;
      const frontHtml = escapeHtmlText(card.q);
      const backHtml = escapeHtmlText(card.a);
      const sortField = stripTagsAndEntities(card.q);
      const csum = computeAnkiFieldChecksum(sortField);
      const guid = encodeNoteGuid(nowMs & 0xffffffff, i);
      const tagStr = card.tags.length > 0 ? ` ${card.tags.join(' ')} ` : '';

      noteStmt.run([
        noteId,
        guid,
        modelId,
        nowSec,
        -1,
        tagStr,
        `${frontHtml}${fieldSep}${backHtml}`,
        sortField,
        csum,
        0,
        '',
      ]);

      cardStmt.run([
        cardId,
        noteId,
        deckId,
        0,
        nowSec,
        -1,
        0,
        0,
        i + 1,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        '',
      ]);
    }

    noteStmt.free();
    cardStmt.free();

    const sqliteBytes = db.export();
    const zip = new JSZip();
    zip.file('collection.anki2', sqliteBytes);
    zip.file('media', '{}');

    const apkgBytes = await zip.generateAsync({
      type: 'uint8array',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });

    return {
      bytes: apkgBytes,
      cardCount: cleanCards.length,
      deckName: deckTitle,
      fileName,
    };
  } finally {
    db.close();
  }
}
