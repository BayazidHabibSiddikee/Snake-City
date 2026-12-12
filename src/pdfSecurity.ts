import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFObject,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
} from 'pdf-lib';

export interface PdfSecurityOptions {
  enabled: boolean;
  userPassword?: string;
  ownerPassword?: string;
  allowPrinting?: boolean;
  allowHighQualityPrint?: boolean;
  allowCopying?: boolean;
  allowModifying?: boolean;
}

export interface PdfEncryptionMetadata {
  permissionsInt: number;
  hasUserPassword: boolean;
  hasOwnerPassword: boolean;
  allowPrinting: boolean;
  allowCopying: boolean;
  allowModifying: boolean;
}

// ISO 32000-1 Section 7.6.3.3 standard 32-byte password padding string
const PDF_PASSWORD_PADDING = new Uint8Array([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41,
  0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80,
  0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

// RFC 1321 MD5 per-round shift amounts and sine constants
const MD5_SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K = new Uint32Array(64);
for (let i = 0; i < 64; i++) {
  MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
}

/**
 * Pure TypeScript RFC 1321 MD5 digest for ISO 32000-1 Revision 3 PDF key derivation.
 */
export function md5Digest(input: Uint8Array): Uint8Array {
  const bitLen = input.length * 8;
  const padLen = ((56 - ((input.length + 1) % 64)) + 64) % 64;
  const totalLen = input.length + 1 + padLen + 8;
  const padded = new Uint8Array(totalLen);
  padded.set(input, 0);
  padded[input.length] = 0x80;

  const view = new DataView(padded.buffer);
  const lowBits = bitLen >>> 0;
  const highBits = Math.floor(bitLen / 0x100000000) >>> 0;
  view.setUint32(totalLen - 8, lowBits, true);
  view.setUint32(totalLen - 4, highBits, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const M = new Uint32Array(16);
  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let j = 0; j < 16; j++) {
      M[j] = view.getUint32(offset + j * 4, true);
    }
    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;

    for (let i = 0; i < 64; i++) {
      let f = 0;
      let g = 0;
      if (i < 16) {
        f = (B & C) | (~B & D);
        g = i;
      } else if (i < 32) {
        f = (D & B) | (~D & C);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = B ^ C ^ D;
        g = (3 * i + 5) % 16;
      } else {
        f = C ^ (B | ~D);
        g = (7 * i) % 16;
      }
      const temp = D;
      D = C;
      C = B;
      const sum = (A + (f >>> 0) + MD5_K[i] + M[g]) >>> 0;
      const s = MD5_SHIFTS[i];
      const rotated = ((sum << s) | (sum >>> (32 - s))) >>> 0;
      B = (B + rotated) >>> 0;
      A = temp;
    }

    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);
  return out;
}

/**
 * RC4 stream cipher for ISO 32000-1 V=2, R=3 PDF encryption.
 */
export function rc4Transform(key: Uint8Array, data: Uint8Array): Uint8Array {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;

  let j = 0;
  const keyLen = key.length;
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key[i % keyLen]) & 0xff;
    const tmp = s[i];
    s[i] = s[j];
    s[j] = tmp;
  }

  const out = new Uint8Array(data.length);
  let i = 0;
  j = 0;
  for (let k = 0; k < data.length; k++) {
    i = (i + 1) & 0xff;
    j = (j + s[i]) & 0xff;
    const tmp = s[i];
    s[i] = s[j];
    s[j] = tmp;
    const keystreamByte = s[(s[i] + s[j]) & 0xff];
    out[k] = data[k] ^ keystreamByte;
  }
  return out;
}

function bytesToHexUpper(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0').toUpperCase();
  }
  return hex;
}

function padPdfPassword(password: string): Uint8Array {
  const out = new Uint8Array(32);
  let idx = 0;
  for (let i = 0; i < password.length && idx < 32; i++) {
    const code = password.charCodeAt(i);
    out[idx++] = code <= 0xff ? code : code & 0xff;
  }
  if (idx < 32) {
    out.set(PDF_PASSWORD_PADDING.subarray(0, 32 - idx), idx);
  }
  return out;
}

function randomBytes(length: number): Uint8Array {
  const buf = new Uint8Array(length);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(buf);
    return buf;
  }
  for (let i = 0; i < length; i++) {
    buf[i] = Math.floor(Math.random() * 256) & 0xff;
  }
  return buf;
}

/**
 * Computes the signed 32-bit ISO 32000-1 Table 22 `/P` permissions integer.
 */
export function computePdfPermissionsInt(options: PdfSecurityOptions): number {
  const allowPrinting = options.allowPrinting !== false;
  const allowHighQualityPrint = allowPrinting && options.allowHighQualityPrint !== false;
  const allowCopying = options.allowCopying !== false;
  const allowModifying = options.allowModifying === true;

  // Bits 1-2 must be 0, bits 7-8 and 13-32 must be 1 -> 0xFFFFF0C0 (-3904)
  let p = 0xfffff0c0 | 0;
  if (allowPrinting) {
    p |= 0x04; // Bit 3: Print
    if (allowHighQualityPrint) {
      p |= 0x800; // Bit 12: High-resolution print
    }
  }
  if (allowCopying) {
    p |= 0x10; // Bit 5: Copy text/graphics
    p |= 0x200; // Bit 10: Extract for accessibility
  }
  if (allowModifying) {
    p |= 0x08; // Bit 4: Modify contents
    p |= 0x20; // Bit 6: Modify annotations / fill forms
    p |= 0x100; // Bit 9: Fill interactive forms
    p |= 0x400; // Bit 11: Assemble document
  }
  return p | 0;
}

/**
 * Returns true when protection is enabled and either a password or at least one restriction is active.
 */
export function hasEffectivePdfProtection(options: PdfSecurityOptions): boolean {
  if (!options.enabled) return false;
  const hasUserPw = Boolean((options.userPassword ?? '').length > 0);
  const hasOwnerPw = Boolean((options.ownerPassword ?? '').length > 0);
  const hasRestrictions =
    options.allowPrinting === false ||
    options.allowCopying === false ||
    options.allowModifying === false;
  return hasUserPw || hasOwnerPw || hasRestrictions;
}

export function describePdfSecuritySummary(options: PdfSecurityOptions): string {
  if (!options.enabled) {
    return 'Open access · No password or restrictions';
  }
  if (!hasEffectivePdfProtection(options)) {
    return 'Set an open password or uncheck a permission to apply encryption';
  }
  const parts: string[] = [];
  if ((options.userPassword ?? '').length > 0) {
    parts.push('Open password required');
  } else {
    parts.push('Opens without prompt (owner-locked)');
  }
  parts.push(options.allowPrinting === false ? 'Printing blocked' : 'Printing allowed');
  parts.push(options.allowCopying === false ? 'Copying blocked' : 'Copying allowed');
  parts.push(options.allowModifying === true ? 'Editing allowed' : 'Editing blocked');
  return parts.join(' · ');
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function computeOwnerValueR3(ownerPassword: string, userPassword: string): Uint8Array {
  const paddedOwner = padPdfPassword(ownerPassword.length > 0 ? ownerPassword : userPassword);
  let digest = md5Digest(paddedOwner);
  for (let i = 0; i < 50; i++) {
    digest = md5Digest(digest.subarray(0, 16));
  }
  const key = digest.subarray(0, 16);
  let val = rc4Transform(key, padPdfPassword(userPassword));
  const stepKey = new Uint8Array(16);
  for (let i = 1; i <= 19; i++) {
    for (let k = 0; k < 16; k++) stepKey[k] = key[k] ^ i;
    val = rc4Transform(stepKey, val);
  }
  return val;
}

function computeEncryptionKeyR3(
  userPassword: string,
  ownerO: Uint8Array,
  permissionsInt: number,
  fileId: Uint8Array,
): Uint8Array {
  const permBytes = new Uint8Array(4);
  new DataView(permBytes.buffer).setInt32(0, permissionsInt, true);

  let digest = md5Digest(concatBytes([padPdfPassword(userPassword), ownerO, permBytes, fileId]));
  for (let i = 0; i < 50; i++) {
    digest = md5Digest(digest.subarray(0, 16));
  }
  return digest.subarray(0, 16);
}

function computeUserValueR3(encryptionKey: Uint8Array, fileId: Uint8Array): Uint8Array {
  const hash = md5Digest(concatBytes([PDF_PASSWORD_PADDING, fileId]));
  let val = rc4Transform(encryptionKey, hash);
  const stepKey = new Uint8Array(16);
  for (let i = 1; i <= 19; i++) {
    for (let k = 0; k < 16; k++) stepKey[k] = encryptionKey[k] ^ i;
    val = rc4Transform(stepKey, val);
  }
  const out = new Uint8Array(32);
  out.set(val, 0);
  out.set(randomBytes(16), 16);
  return out;
}

function computeObjectKey(fileKey: Uint8Array, objNum: number, genNum: number): Uint8Array {
  const input = new Uint8Array(fileKey.length + 5);
  input.set(fileKey, 0);
  const base = fileKey.length;
  input[base] = objNum & 0xff;
  input[base + 1] = (objNum >>> 8) & 0xff;
  input[base + 2] = (objNum >>> 16) & 0xff;
  input[base + 3] = genNum & 0xff;
  input[base + 4] = (genNum >>> 8) & 0xff;
  return md5Digest(input).subarray(0, 16);
}

function encryptNestedObject(
  obj: PDFObject,
  objKey: Uint8Array,
  visited: WeakSet<object>,
): PDFObject {
  if (obj instanceof PDFString || obj instanceof PDFHexString) {
    const plain = obj.asBytes();
    const cipher = rc4Transform(objKey, plain);
    return PDFHexString.of(bytesToHexUpper(cipher));
  }
  if (obj instanceof PDFDict) {
    if (visited.has(obj)) return obj;
    visited.add(obj);
    const entries = obj.entries();
    for (const [k, v] of entries) {
      if (v instanceof PDFRef) continue;
      const next = encryptNestedObject(v, objKey, visited);
      if (next !== v) {
        obj.set(k, next);
      }
    }
    return obj;
  }
  if (obj instanceof PDFArray) {
    if (visited.has(obj)) return obj;
    visited.add(obj);
    const size = obj.size();
    for (let i = 0; i < size; i++) {
      const item = obj.get(i);
      if (item instanceof PDFRef) continue;
      const next = encryptNestedObject(item, objKey, visited);
      if (next !== item) {
        obj.set(i, next);
      }
    }
    return obj;
  }
  return obj;
}

/**
 * Encrypts a PDF document using ISO 32000-1 Standard Security Handler (V=2, R=3, 128-bit RC4)
 * with user/owner passwords and granular printing, copying, and modification permissions.
 */
export async function encryptPdfBytes(
  pdfBytes: Uint8Array,
  options: PdfSecurityOptions,
): Promise<{ bytes: Uint8Array; applied: boolean; meta: PdfEncryptionMetadata }> {
  const userPassword = options.userPassword ?? '';
  const rawOwner = options.ownerPassword ?? '';
  const permissionsInt = computePdfPermissionsInt(options);

  const meta: PdfEncryptionMetadata = {
    permissionsInt,
    hasUserPassword: userPassword.length > 0,
    hasOwnerPassword: rawOwner.length > 0,
    allowPrinting: options.allowPrinting !== false,
    allowCopying: options.allowCopying !== false,
    allowModifying: options.allowModifying === true,
  };

  if (!hasEffectivePdfProtection(options)) {
    return { bytes: pdfBytes, applied: false, meta };
  }

  // If the caller enabled restrictions without specifying an owner or user password,
  // generate a strong random owner secret so viewers open the file without prompting
  // while strictly enforcing printing/copying/editing restrictions.
  const effectiveOwnerPassword =
    rawOwner.length > 0
      ? rawOwner
      : userPassword.length > 0
        ? userPassword
        : bytesToHexUpper(randomBytes(16));

  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true, updateMetadata: false });
  await doc.flush();

  if (doc.context.trailerInfo.Encrypt instanceof PDFRef) {
    doc.context.delete(doc.context.trailerInfo.Encrypt);
  }

  const fileId = randomBytes(16);
  const idHex = bytesToHexUpper(fileId);
  doc.context.trailerInfo.ID = doc.context.obj([PDFHexString.of(idHex), PDFHexString.of(idHex)]);

  const ownerO = computeOwnerValueR3(effectiveOwnerPassword, userPassword);
  const fileKey = computeEncryptionKeyR3(userPassword, ownerO, permissionsInt, fileId);
  const userU = computeUserValueR3(fileKey, fileId);

  const encryptDict = doc.context.obj({
    Filter: PDFName.of('Standard'),
    V: PDFNumber.of(2),
    R: PDFNumber.of(3),
    Length: PDFNumber.of(128),
    P: PDFNumber.of(permissionsInt),
    O: PDFHexString.of(bytesToHexUpper(ownerO)),
    U: PDFHexString.of(bytesToHexUpper(userU)),
  });
  const encryptRef = doc.context.register(encryptDict);
  doc.context.trailerInfo.Encrypt = encryptRef;

  const visited = new WeakSet<object>();
  const indirectObjects = doc.context.enumerateIndirectObjects();
  for (const [ref, obj] of indirectObjects) {
    if (ref === encryptRef) continue;
    const objKey = computeObjectKey(fileKey, ref.objectNumber, ref.generationNumber);
    if (obj instanceof PDFStream) {
      encryptNestedObject(obj.dict, objKey, visited);
      const plainBytes = obj.getContents();
      const cipherBytes = rc4Transform(objKey, plainBytes);
      doc.context.assign(ref, PDFRawStream.of(obj.dict, cipherBytes));
    } else {
      const next = encryptNestedObject(obj, objKey, visited);
      if (next !== obj) {
        doc.context.assign(ref, next);
      }
    }
  }

  const outBytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  return { bytes: outBytes, applied: true, meta };
}
