import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PDFDocument,
  PDFName,
  PDFRawStream,
  StandardFonts,
  decodePDFRawStream,
} from 'pdf-lib';

import { watermarkAndCompressPdfBytes } from '../src/browserTools.ts';
import {
  applyPdfWatermark,
  computeWatermarkPlacements,
  parseHexColorRgb,
  removePdfWatermarks,
} from '../src/pdfWatermark.ts';

// Minimal valid 1x1 RGBA PNG (67 bytes)
const TINY_1X1_PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0,
  0x1f, 0x00, 0x05, 0x00, 0x01, 0xff, 0x89, 0x99,
  0x3d, 0x1d, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
  0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

function extractAllContentStreamAscii(doc: PDFDocument): string {
  const parts: string[] = [];
  for (const page of doc.getPages()) {
    const contents = page.node.Contents();
    if (!contents) continue;
    const refs =
      'size' in contents && typeof contents.size === 'function'
        ? Array.from({ length: contents.size() }, (_, idx) => doc.context.lookup(contents.get(idx)))
        : [contents];
    for (const obj of refs) {
      if (obj instanceof PDFRawStream) {
        const decoded = decodePDFRawStream(obj).decode();
        parts.push(Buffer.from(decoded).toString('latin1'));
      }
    }
  }
  return parts.join('\n');
}

async function createSamplePdf(pageCount = 2): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([595, 842]);
    page.drawText(`Primary Body Content Page ${i + 1}`, {
      x: 48,
      y: 760,
      size: 16,
      font,
    });
  }
  return doc.save();
}

describe('PDF Watermarking & Removal Engine', () => {
  it('parses hex colors and computes placement coordinates across positions and tiled grids', () => {
    const c1 = parseHexColorRgb('#dc2626');
    assert.ok(c1.r > 0.8 && c1.g < 0.2);
    const c2 = parseHexColorRgb('#0f0');
    assert.equal(c2.g, 1);

    const center = computeWatermarkPlacements(600, 800, 120, 40, 'center', 0);
    assert.equal(center.length, 1);
    assert.equal(center[0].cx, 300);
    assert.equal(center[0].cy, 400);

    const topRight = computeWatermarkPlacements(600, 800, 100, 40, 'top-right', 15, 24);
    assert.equal(topRight.length, 1);
    assert.equal(topRight[0].cx, 600 - 24 - 50);
    assert.equal(topRight[0].cy, 800 - 24 - 20);
    assert.equal(topRight[0].angleDeg, 15);

    const tiled = computeWatermarkPlacements(600, 800, 100, 30, 'tiled', 32, 32, 180);
    assert.ok(tiled.length >= 4);
  });

  it('applies customizable text, image, and combined watermarks across selected pages and strips them losslessly', async () => {
    const baseBytes = await createSamplePdf(3);

    // 1. Apply combined text + PNG image watermark on pages 1 and 3 only
    const wmResult = await applyPdfWatermark(baseBytes, {
      mode: 'both',
      text: 'INTERNAL REVIEW',
      font: 'courier',
      fontSize: 34,
      colorHex: '#0a916b',
      opacity: 0.35,
      rotationDeg: 25,
      position: 'tiled',
      tileSpacing: 220,
      imageBytes: TINY_1X1_PNG,
      imageMimeType: 'image/png',
      imageScalePct: 24,
      pageNumbers1Based: [1, 3],
      title: 'Watermarked Spec',
    });
    assert.equal(wmResult.pagesWatermarked, 2);

    const wmDoc = await PDFDocument.load(wmResult.bytes);
    assert.equal(wmDoc.getPageCount(), 3);
    assert.equal(wmDoc.getTitle(), 'Watermarked Spec');
    const wmStreamText = extractAllContentStreamAscii(wmDoc);
    assert.match(wmStreamText, /\/SPWatermark BMC/);
    // Primary body content hex ("Primary Body Content Page 1")
    const expectedBodyHex = Buffer.from('Primary Body Content Page 1', 'latin1').toString('hex').toUpperCase();
    assert.ok(wmStreamText.toUpperCase().includes(expectedBodyHex));

    // 2. Losslessly remove watermark layers
    const cleaned = await removePdfWatermarks(wmResult.bytes, {
      removeTaggedLayers: true,
      removeWatermarkAnnotations: true,
      removeMatchingXObjects: true,
    });
    assert.equal(cleaned.stats.pagesScanned, 3);
    assert.equal(cleaned.stats.pagesModified, 2);
    assert.equal(cleaned.stats.markedBlocksRemoved, 2);

    const cleanedDoc = await PDFDocument.load(cleaned.bytes);
    const cleanedStreamText = extractAllContentStreamAscii(cleanedDoc);
    assert.doesNotMatch(cleanedStreamText, /\/SPWatermark BMC/);
    // Underlying document text remains untouched
    assert.ok(cleanedStreamText.toUpperCase().includes(expectedBodyHex));
    const expectedWmHex = Buffer.from('INTERNAL REVIEW', 'latin1').toString('hex').toUpperCase();
    assert.ok(!cleanedStreamText.toUpperCase().includes(expectedWmHex));
  });

  it('removes watermarks created by legacy watermarkAndCompressPdfBytes as well', async () => {
    const baseBytes = await createSamplePdf(1);
    const legacyWm = await watermarkAndCompressPdfBytes(baseBytes, {
      watermarkText: 'CONFIDENTIAL',
      opacity: 0.25,
    });
    const cleaned = await removePdfWatermarks(legacyWm);
    assert.equal(cleaned.stats.markedBlocksRemoved, 1);
    assert.equal(cleaned.stats.pagesModified, 1);
  });

  it('strips /Watermark annotations, /Stamp annotations (when enabled), and matching text runs', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    const page = doc.addPage([500, 700]);
    page.drawText('Keep This Heading', { x: 40, y: 640, size: 16, font });
    page.drawText('DRAFT COPY ONLY', { x: 120, y: 340, size: 32, font });

    // Attach a /Watermark annotation and a /Stamp annotation
    const wmAnnot = doc.context.obj({
      Type: 'Annot',
      Subtype: 'Watermark',
      Rect: [0, 0, 100, 40],
      Contents: 'Watermark Annot',
    });
    const stampAnnot = doc.context.obj({
      Type: 'Annot',
      Subtype: 'Stamp',
      Rect: [10, 10, 110, 50],
      Contents: 'Approved Stamp',
    });
    const linkAnnot = doc.context.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [20, 20, 80, 40],
    });
    page.node.set(
      PDFName.of('Annots'),
      doc.context.obj([
        doc.context.register(wmAnnot),
        doc.context.register(stampAnnot),
        doc.context.register(linkAnnot),
      ]),
    );

    const bytes = await doc.save();

    // First pass: remove /Watermark annotation + matching text "DRAFT COPY", keep Stamp & Link
    const res1 = await removePdfWatermarks(bytes, {
      removeWatermarkAnnotations: true,
      removeStampAnnotations: false,
      textMatch: 'DRAFT COPY',
    });
    assert.equal(res1.stats.annotationsRemoved, 1);
    assert.equal(res1.stats.textBlocksRemoved, 1);

    const d1 = await PDFDocument.load(res1.bytes);
    assert.equal(d1.getPage(0).node.Annots()?.size(), 2);
    const stream1 = extractAllContentStreamAscii(d1);
    const keepHex = Buffer.from('Keep This Heading', 'latin1').toString('hex').toUpperCase();
    const draftHex = Buffer.from('DRAFT COPY ONLY', 'latin1').toString('hex').toUpperCase();
    assert.ok(stream1.toUpperCase().includes(keepHex));
    assert.ok(!stream1.toUpperCase().includes(draftHex));

    // Second pass: also strip /Stamp annotations
    const res2 = await removePdfWatermarks(res1.bytes, {
      removeStampAnnotations: true,
    });
    assert.equal(res2.stats.annotationsRemoved, 1);
    const d2 = await PDFDocument.load(res2.bytes);
    assert.equal(d2.getPage(0).node.Annots()?.size(), 1);
  });
});
