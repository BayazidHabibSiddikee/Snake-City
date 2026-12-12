import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  computePdfPermissionsInt,
  describePdfSecuritySummary,
  encryptPdfBytes,
  hasEffectivePdfProtection,
  md5Digest,
} from '../src/pdfSecurity.ts';

async function buildSamplePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle('Jade Sect Restricted Ledger');
  doc.setAuthor('Serpent Peaks');
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const p1 = doc.addPage([595, 842]);
  p1.drawText('Confidential Cultivation Ledger', {
    x: 54,
    y: 740,
    size: 20,
    font,
    color: rgb(0.1, 0.15, 0.25),
  });
  const p2 = doc.addPage([595, 842]);
  p2.drawText('Page Two Protected Content', {
    x: 54,
    y: 740,
    size: 16,
    font,
    color: rgb(0.1, 0.15, 0.25),
  });
  return doc.save();
}

test('md5Digest matches Node crypto MD5 across boundary lengths', () => {
  const samples = [
    new Uint8Array(0),
    new TextEncoder().encode('abc'),
    new TextEncoder().encode('a'.repeat(55)),
    new TextEncoder().encode('b'.repeat(56)),
    new TextEncoder().encode('c'.repeat(64)),
    new Uint8Array(257).map((_, i) => (i * 37) & 0xff),
  ];

  for (const data of samples) {
    const expected = new Uint8Array(createHash('md5').update(data).digest());
    const actual = md5Digest(data);
    assert.deepEqual(actual, expected);
  }
});

test('permission helpers compute flags and summaries accurately', () => {
  assert.equal(
    hasEffectivePdfProtection({
      enabled: true,
      userPassword: '',
      ownerPassword: '',
      allowPrinting: true,
      allowCopying: true,
      allowModifying: true,
    }),
    false,
  );

  assert.equal(
    hasEffectivePdfProtection({
      enabled: true,
      userPassword: '',
      ownerPassword: '',
      allowPrinting: false,
      allowCopying: true,
      allowModifying: true,
    }),
    true,
  );

  const pStrict = computePdfPermissionsInt({
    enabled: true,
    allowPrinting: false,
    allowCopying: false,
    allowModifying: false,
  });
  assert.equal(pStrict, -3904);

  const summary = describePdfSecuritySummary({
    enabled: true,
    userPassword: 'secret',
    allowPrinting: false,
    allowCopying: false,
    allowModifying: false,
  });
  assert.match(summary, /Open password required/);
  assert.match(summary, /Printing blocked/);
  assert.match(summary, /Copying blocked/);
});

test('encryptPdfBytes enforces user/owner passwords and blocks print/copy in pdfjs-dist', async () => {
  const rawPdf = await buildSamplePdf();
  const encrypted = await encryptPdfBytes(rawPdf, {
    enabled: true,
    userPassword: 'open-secret',
    ownerPassword: 'admin-secret',
    allowPrinting: false,
    allowCopying: false,
    allowModifying: false,
  });

  assert.equal(encrypted.applied, true);
  assert.equal(encrypted.meta.hasUserPassword, true);
  assert.equal(encrypted.meta.allowPrinting, false);
  assert.equal(encrypted.meta.allowCopying, false);

  // Opening without password must fail with PasswordException
  await assert.rejects(
    async () => {
      const task = pdfjsLib.getDocument({ data: encrypted.bytes.slice(), verbosity: 0 });
      await task.promise;
    },
    (err: unknown) => Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'PasswordException'),
  );

  // Opening with wrong password must fail
  await assert.rejects(
    async () => {
      const task = pdfjsLib.getDocument({ data: encrypted.bytes.slice(), password: 'wrong-password', verbosity: 0 });
      await task.promise;
    },
    (err: unknown) => Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'PasswordException'),
  );

  // Opening with user password decrypts pages, text, metadata, and enforces /P flags
  const userTask = pdfjsLib.getDocument({ data: encrypted.bytes.slice(), password: 'open-secret', verbosity: 0 });
  const userDoc = await userTask.promise;
  try {
    assert.equal(userDoc.numPages, 2);
    const page1 = await userDoc.getPage(1);
    const text1 = await page1.getTextContent();
    const joined = text1.items
      .map((item) => ('str' in item ? item.str : ''))
      .join(' ');
    assert.match(joined, /Confidential Cultivation Ledger/);

    const meta = await userDoc.getMetadata();
    assert.equal((meta.info as { Title?: string }).Title, 'Jade Sect Restricted Ledger');

    const perms = await userDoc.getPermissions();
    assert.ok(perms instanceof Set);
    assert.equal(perms.has(pdfjsLib.PermissionFlag.PRINT), false);
    assert.equal(perms.has(pdfjsLib.PermissionFlag.PRINT_HIGH_QUALITY), false);
    assert.equal(perms.has(pdfjsLib.PermissionFlag.COPY), false);
    assert.equal(perms.has(pdfjsLib.PermissionFlag.MODIFY_CONTENTS), false);
  } finally {
    await userDoc.cleanup();
    await userTask.destroy();
  }

  // Owner password also unlocks the PDF cleanly
  const ownerTask = pdfjsLib.getDocument({ data: encrypted.bytes.slice(), password: 'admin-secret', verbosity: 0 });
  const ownerDoc = await ownerTask.promise;
  try {
    assert.equal(ownerDoc.numPages, 2);
  } finally {
    await ownerDoc.cleanup();
    await ownerTask.destroy();
  }
});

test('encryptPdfBytes supports permission-only restrictions (print allowed, copy blocked) without open password prompt', async () => {
  const rawPdf = await buildSamplePdf();
  const encrypted = await encryptPdfBytes(rawPdf, {
    enabled: true,
    userPassword: '',
    ownerPassword: '',
    allowPrinting: true,
    allowCopying: false,
    allowModifying: false,
  });

  assert.equal(encrypted.applied, true);

  const task = pdfjsLib.getDocument({ data: encrypted.bytes.slice(), verbosity: 0 });
  const doc = await task.promise;
  try {
    assert.equal(doc.numPages, 2);
    const perms = await doc.getPermissions();
    assert.ok(perms instanceof Set);
    assert.equal(perms.has(pdfjsLib.PermissionFlag.PRINT), true);
    assert.equal(perms.has(pdfjsLib.PermissionFlag.PRINT_HIGH_QUALITY), true);
    assert.equal(perms.has(pdfjsLib.PermissionFlag.COPY), false);
    assert.equal(perms.has(pdfjsLib.PermissionFlag.MODIFY_CONTENTS), false);
  } finally {
    await doc.cleanup();
    await task.destroy();
  }
});
