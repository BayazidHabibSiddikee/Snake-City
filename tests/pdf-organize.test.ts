import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { reorderAndRotatePdfBytes } from '../src/browserTools.ts';

async function createSamplePdf(pageCount = 3): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([595, 842]);
    page.drawText(`Page Number ${i + 1}`, {
      x: 54,
      y: 740,
      size: 18,
      font,
      color: rgb(0.1, 0.2, 0.3),
    });
  }
  return doc.save();
}

describe('PDF Page Reordering and Rotation Suite', () => {
  it('reorders and rotates pages correctly with reorderAndRotatePdfBytes', async () => {
    const originalBytes = await createSamplePdf(3);

    // Swap page 3 and 1, rotate page 2 by 90 degrees clockwise
    const modifiedBytes = await reorderAndRotatePdfBytes(originalBytes, [
      { originalIndex: 2, rotationDelta: 0 },
      { originalIndex: 1, rotationDelta: 90 },
      { originalIndex: 0, rotationDelta: 180 },
    ]);

    const resultDoc = await PDFDocument.load(modifiedBytes);
    assert.equal(resultDoc.getPageCount(), 3);

    // Verify page rotations
    const pages = resultDoc.getPages();
    assert.equal(pages[0].getRotation().angle, 0);
    assert.equal(pages[1].getRotation().angle, 90);
    assert.equal(pages[2].getRotation().angle, 180);
  });

  it('rejects empty or invalid page operation arrays', async () => {
    const originalBytes = await createSamplePdf(2);
    await assert.rejects(async () => {
      await reorderAndRotatePdfBytes(originalBytes, []);
    });
  });
});
