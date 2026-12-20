import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';

import {
  CONVERTER_FORMAT_PRESETS,
  buildTarBytes,
  buildZipBytes,
  classifyConverterCategory,
  computeProgressPercent,
  computeSavingsLabel,
  detectArchiveSignature,
  detectToolForFilename,
  encodePngsToIco,
  exportTextToPdfBytes,
  extractOdtBytes,
  extractZipEntryBytes,
  filterConverterItems,
  formatFileSize,
  formatProgressSummary,
  getToolsRouteForId,
  inspectZipBytes,
  isBrowserToolsUrl,
  matchesConverterFormatPreset,
  mergePdfBytes,
  MAX_SPREADSHEET_BYTES,
  parseOdtXmlContent,
  parsePageRanges,
  parseSpreadsheetBytes,
  parseTarBytes,
  parseToolsRoute,
  renderMarkdownToSafeHtml,
  rotatePdfBytes,
  sanitizeHtmlFragment,
  splitPdfBytes,
  splitPdfEveryPageBytes,
  spreadsheetRowsToCsv,
  stripRtfToText,
  watermarkAndCompressPdfBytes,
} from '../src/browserTools.ts';

describe('Browser File, Archive, PDF & Document Tools', () => {
  it('routes chrome://tools and sub-tool URLs without polluting history', () => {
    assert.equal(isBrowserToolsUrl('chrome://tools'), true);
    assert.equal(isBrowserToolsUrl('serpent://pdf-reader'), true);
    assert.equal(isBrowserToolsUrl('chrome://newtab'), false);

    assert.equal(parseToolsRoute('chrome://tools'), 'overview');
    assert.equal(parseToolsRoute('chrome://image-tools'), 'image');
    assert.equal(parseToolsRoute('chrome://zip-tools'), 'zip');
    assert.equal(parseToolsRoute('chrome://pdf-tools'), 'pdf-tools');
    assert.equal(parseToolsRoute('chrome://pdf-reader'), 'pdf-reader');
    assert.equal(parseToolsRoute('serpent://doc-reader'), 'doc-reader');
    assert.equal(getToolsRouteForId('doc-reader'), 'chrome://doc-reader');

    const browserSource = readFileSync(new URL('../src/browser.ts', import.meta.url), 'utf8');
    assert.match(browserSource, /chrome:\/\/tools/);
    assert.match(browserSource, /'pdf-reader': 'PDF Reader'/);
  });

  it('detects matching tool suites from filenames and formats sizes', () => {
    assert.equal(detectToolForFilename('banner.webp'), 'image');
    assert.equal(detectToolForFilename('bundle.ZIP'), 'zip');
    assert.equal(detectToolForFilename('manual.pdf'), 'pdf-reader');
    assert.equal(detectToolForFilename('notes.docx'), 'doc-reader');
    assert.equal(detectToolForFilename('ledger.xlsx'), 'doc-reader');
    assert.equal(detectToolForFilename('essay.odt'), 'doc-reader');
    assert.equal(detectToolForFilename('readme.md'), 'doc-reader');

    assert.equal(formatFileSize(512), '512 B');
    assert.equal(formatFileSize(2048), '2.0 KB');
    assert.equal(computeSavingsLabel(1000, 750), '1000 B -> 750 B (-25%)');
    assert.equal(computeProgressPercent(2, 4, 10, 90), 50);
    assert.equal(computeProgressPercent(5, 4, 10, 90), 90);
    assert.equal(formatProgressSummary(3, 5, 62), '62% · 3/5');
    assert.equal(formatProgressSummary(0, 0, 104), '100%');
  });

  it('bounds spreadsheet parsing before handing bytes to the upstream parser', async () => {
    await assert.rejects(
      parseSpreadsheetBytes(new Uint8Array(MAX_SPREADSHEET_BYTES + 1)),
      /spreadsheet exceeds the 25 MB safety limit/i,
    );
  });

  it('parses page ranges accurately with bounds and deduplication', () => {
    assert.deepEqual(parsePageRanges('1-3, 5, 3, 99, 8-6', 10), [1, 2, 3, 5, 8, 7, 6]);
    assert.deepEqual(parsePageRanges('', 4), [1, 2, 3, 4]);
    assert.deepEqual(parsePageRanges('abc', 0), []);
  });

  it('encodes multi-frame PNGs into valid ICO binary container', () => {
    const png16 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const png256 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 5, 6, 7, 8, 9]);
    const ico = encodePngsToIco([
      { width: 16, height: 16, pngBytes: png16 },
      { width: 256, height: 256, pngBytes: png256 },
    ]);
    const view = new DataView(ico.buffer, ico.byteOffset, ico.byteLength);
    assert.equal(view.getUint16(0, true), 0); // reserved
    assert.equal(view.getUint16(2, true), 1); // ICO type
    assert.equal(view.getUint16(4, true), 2); // 2 frames
    assert.equal(ico[6], 16);
    assert.equal(ico[6 + 16], 0); // 256 encoded as 0 per ICO spec
    assert.equal(ico.byteLength, 6 + 32 + png16.byteLength + png256.byteLength);
  });

  it('builds, inspects, and extracts entries from ZIP archives with progress updates', async () => {
    const hello = new TextEncoder().encode('Hello Serpent Peaks');
    const nested = new TextEncoder().encode('Nested note text');
    const progressEvents: number[] = [];
    const zipBytes = await buildZipBytes(
      [
        { path: 'readme.txt', data: hello },
        { path: 'docs/notes.md', data: nested },
      ],
      6,
      (percent) => {
        progressEvents.push(percent);
      },
    );
    assert.ok(progressEvents.length > 0);
    assert.equal(progressEvents[progressEvents.length - 1], 100);

    const inspected = await inspectZipBytes(zipBytes);
    assert.equal(inspected.entries.filter((e) => !e.dir).length, 2);
    assert.ok(inspected.entries.some((e) => e.path === 'docs/notes.md'));

    const extracted = await extractZipEntryBytes(zipBytes, 'docs/notes.md');
    assert.ok(extracted);
    assert.equal(new TextDecoder().decode(extracted), 'Nested note text');
  });

  it('creates, merges, splits, rotates, and watermarks real PDFs via pdf-lib', async () => {
    const longBody = Array.from({ length: 70 }, (_, i) => `Line ${i + 1}: Cultivation trials progress cleanly across peaks.`).join('\n');
    const pdfA = await exportTextToPdfBytes('Chapter One — Scroll', longBody);
    const pdfB = await exportTextToPdfBytes('Chapter Two', 'Second scroll page.');

    const docA = await PDFDocument.load(pdfA);
    assert.ok(docA.getPageCount() >= 2);

    const mergedBytes = await mergePdfBytes([pdfA, pdfB]);
    const mergedDoc = await PDFDocument.load(mergedBytes);
    assert.equal(mergedDoc.getPageCount(), docA.getPageCount() + 1);

    const extractedBytes = await splitPdfBytes(mergedBytes, [1, mergedDoc.getPageCount()]);
    const extractedDoc = await PDFDocument.load(extractedBytes);
    assert.equal(extractedDoc.getPageCount(), 2);

    const splitAll = await splitPdfEveryPageBytes(extractedBytes);
    assert.equal(splitAll.length, 2);

    const rotatedBytes = await rotatePdfBytes(extractedBytes, 90, [1]);
    const rotatedDoc = await PDFDocument.load(rotatedBytes);
    assert.equal(rotatedDoc.getPage(0).getRotation().angle, 90);
    assert.equal(rotatedDoc.getPage(1).getRotation().angle, 0);

    const watermarkedBytes = await watermarkAndCompressPdfBytes(rotatedBytes, {
      watermarkText: 'CONFIDENTIAL',
      opacity: 0.25,
      title: 'Updated Title',
      stripMetadata: false,
    });
    const watermarkedDoc = await PDFDocument.load(watermarkedBytes);
    assert.equal(watermarkedDoc.getTitle(), 'Updated Title');
  });

  it('parses ODT archives, RTF text, Markdown, spreadsheets, and sanitizes HTML', async () => {
    const odtXml = `<?xml version="1.0" encoding="UTF-8"?>
      <office:document-content>
        <office:body><office:text>
          <text:h text:outline-level="1">Mountain Report</text:h>
          <text:p>Hello <text:s text:c="2"/>World &amp; Peaks</text:p>
          <table:table><table:table-row><table:table-cell>Peak</table:table-cell><table:table-cell>Tier</table:table-cell></table:table-row></table:table>
        </office:text></office:body>
      </office:document-content>`;
    const parsedXml = parseOdtXmlContent(odtXml);
    assert.deepEqual(parsedXml.paragraphs, ['Mountain Report', 'Hello   World & Peaks']);
    assert.equal(parsedXml.tables.length, 1);
    assert.deepEqual(parsedXml.tables[0][0], ['Peak', 'Tier']);

    const odtZip = new JSZip();
    odtZip.file('content.xml', odtXml);
    const odtBytes = await odtZip.generateAsync({ type: 'uint8array' });
    const extractedOdt = await extractOdtBytes(odtBytes);
    assert.match(extractedOdt.text, /Mountain Report/);

    const rtfText = stripRtfToText('{\\rtf1\\ansi{\\fonttbl\\f0 Arial;}\\pard Hello\\par World\\line Done}');
    assert.equal(rtfText, 'Hello\nWorld\nDone');

    const safeHtml = sanitizeHtmlFragment(
      '<h1>Doc</h1><script>alert(1)</script><p onclick="steal()">Safe</p><a href="javascript:evil()">Link</a>',
    );
    assert.ok(!safeHtml.includes('<script'));
    assert.ok(!safeHtml.includes('onclick'));
    assert.ok(!safeHtml.includes('javascript:'));

    const mdHtml = renderMarkdownToSafeHtml('# Heading\n\nParagraph with **bold**.');
    assert.match(mdHtml, /<h1>Heading<\/h1>/);
    assert.match(mdHtml, /<strong>bold<\/strong>/);

    const csvBytes = new TextEncoder().encode('Peak,Level\nJade Valley,1\nSky Summit,12\n');
    const sheets = await parseSpreadsheetBytes(csvBytes);
    assert.equal(sheets.length, 1);
    assert.equal(sheets[0].rows[1][0], 'Jade Valley');
    assert.match(spreadsheetRowsToCsv(sheets[0].rows), /Jade Valley,1/);
  });

  it('categorizes ZIP, TAR, 7Z, and RAR formats, verifies binary signatures, and filters converter queues', () => {
    assert.equal(classifyConverterCategory('assets.zip'), 'zip');
    assert.equal(classifyConverterCategory('backup.tar'), 'tar');
    assert.equal(classifyConverterCategory('release.tar.gz'), 'tar');
    assert.equal(classifyConverterCategory('bundle.7z'), '7z');
    assert.equal(classifyConverterCategory('legacy.rar'), 'rar');
    assert.equal(classifyConverterCategory('report.docx'), 'other');

    assert.equal(detectToolForFilename('backup.tar.gz'), 'converter');
    assert.equal(detectToolForFilename('bundle.7z'), 'converter');
    assert.equal(detectToolForFilename('legacy.rar'), 'converter');

    assert.equal(detectArchiveSignature(new Uint8Array([0x50, 0x4b, 0x03, 0x04])), 'zip');
    assert.equal(detectArchiveSignature(new Uint8Array([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])), '7z');
    assert.equal(detectArchiveSignature(new Uint8Array([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01])), 'rar');
    // Fallback to binary signature when extension is omitted
    assert.equal(
      classifyConverterCategory('unnamed-archive', new Uint8Array([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])),
      '7z',
    );

    const queue = [
      { name: 'assets.zip', status: 'queued' },
      { name: 'source.tar.gz', status: 'done', outputDetail: 'TAR bundled' },
      { name: 'models.7z', status: 'queued' },
      { name: 'saves.rar', status: 'error' },
      { name: 'crest.png', status: 'queued' },
    ];
    assert.equal(filterConverterItems(queue, 'all', '').length, 5);
    assert.deepEqual(
      filterConverterItems(queue, 'tar', '').map((q) => q.name),
      ['source.tar.gz'],
    );
    assert.deepEqual(
      filterConverterItems(queue, '7z', '').map((q) => q.name),
      ['models.7z'],
    );
    assert.deepEqual(
      filterConverterItems(queue, 'rar', 'error').map((q) => q.name),
      ['saves.rar'],
    );
    assert.deepEqual(
      filterConverterItems(queue, 'all', 'crest').map((q) => q.name),
      ['crest.png'],
    );
  });

  it('filters queued files accurately using pre-configured quick-format presets', () => {
    assert.ok(CONVERTER_FORMAT_PRESETS.some((p) => p.id === 'images'));
    assert.ok(CONVERTER_FORMAT_PRESETS.some((p) => p.id === 'pdf'));
    assert.ok(CONVERTER_FORMAT_PRESETS.some((p) => p.id === 'documents'));
    assert.ok(CONVERTER_FORMAT_PRESETS.some((p) => p.id === 'spreadsheets'));
    assert.ok(CONVERTER_FORMAT_PRESETS.some((p) => p.id === 'archives'));

    const mixedQueue = [
      { name: 'summit.webp' },
      { name: 'crest.png' },
      { name: 'scroll.pdf' },
      { name: 'notes.docx' },
      { name: 'readme.md' },
      { name: 'ledger.xlsx' },
      { name: 'telemetry.csv' },
      { name: 'assets.zip' },
      { name: 'bundle.7z' },
    ];

    assert.equal(matchesConverterFormatPreset({ name: 'summit.webp' }, 'images'), true);
    assert.equal(matchesConverterFormatPreset({ name: 'scroll.pdf' }, 'images'), false);
    assert.equal(matchesConverterFormatPreset({ name: 'bundle.7z' }, 'archives'), true);

    assert.deepEqual(
      filterConverterItems(mixedQueue, 'all', '', 'images').map((q) => q.name),
      ['summit.webp', 'crest.png'],
    );
    assert.deepEqual(
      filterConverterItems(mixedQueue, 'all', '', 'pdf').map((q) => q.name),
      ['scroll.pdf'],
    );
    assert.deepEqual(
      filterConverterItems(mixedQueue, 'all', '', 'documents').map((q) => q.name),
      ['notes.docx', 'readme.md'],
    );
    assert.deepEqual(
      filterConverterItems(mixedQueue, 'all', '', 'spreadsheets').map((q) => q.name),
      ['ledger.xlsx', 'telemetry.csv'],
    );
    assert.deepEqual(
      filterConverterItems(mixedQueue, 'all', '', 'archives').map((q) => q.name),
      ['assets.zip', 'bundle.7z'],
    );
    assert.deepEqual(
      filterConverterItems(mixedQueue, 'all', 'crest', 'images').map((q) => q.name),
      ['crest.png'],
    );
  });

  it('builds and parses POSIX USTAR TAR archives cleanly', () => {
    const fileA = new TextEncoder().encode('Peak Trial Notes');
    const fileB = new TextEncoder().encode('Jade Valley coordinates');
    const progress: number[] = [];

    const tarBytes = buildTarBytes(
      [
        { path: 'notes/', data: new Uint8Array(0), dir: true },
        { path: 'notes/trial.txt', data: fileA },
        { path: 'coords.txt', data: fileB },
      ],
      (pct) => progress.push(pct),
    );

    assert.equal(detectArchiveSignature(tarBytes), 'tar');
    assert.equal(progress[progress.length - 1], 100);

    const parsed = parseTarBytes(tarBytes);
    assert.equal(parsed.length, 3);
    assert.equal(parsed[0].dir, true);
    assert.equal(parsed[1].path, 'notes/trial.txt');
    assert.equal(new TextDecoder().decode(parsed[1].data), 'Peak Trial Notes');
    assert.equal(parsed[2].path, 'coords.txt');
    assert.equal(new TextDecoder().decode(parsed[2].data), 'Jade Valley coordinates');
  });
});

