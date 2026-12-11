import JSZip from 'jszip';
import { marked } from 'marked';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import * as XLSX from 'xlsx';

export type BrowserToolId =
  | 'overview'
  | 'image'
  | 'zip'
  | 'pdf-tools'
  | 'pdf-reader'
  | 'doc-reader'
  | 'converter';

export interface ZipInspectEntry {
  path: string;
  name: string;
  dir: boolean;
  uncompressedSize: number;
  compressedSize: number;
  dateIso: string;
}

export interface SpreadsheetSheetData {
  name: string;
  rows: string[][];
  csv: string;
}

export interface OdtParsedDocument {
  text: string;
  paragraphs: string[];
  tables: string[][][];
}

const TOOL_SLUG_MAP: Record<string, BrowserToolId> = {
  tools: 'overview',
  'image-tools': 'image',
  'zip-tools': 'zip',
  'pdf-tools': 'pdf-tools',
  'pdf-reader': 'pdf-reader',
  'doc-reader': 'doc-reader',
  'batch-converter': 'converter',
};

const TOOL_ROUTE_MAP: Record<BrowserToolId, string> = {
  overview: 'chrome://tools',
  image: 'chrome://image-tools',
  zip: 'chrome://zip-tools',
  'pdf-tools': 'chrome://pdf-tools',
  'pdf-reader': 'chrome://pdf-reader',
  'doc-reader': 'chrome://doc-reader',
  converter: 'chrome://batch-converter',
};

export function parseToolsRoute(rawUrl: string): BrowserToolId | null {
  const lower = String(rawUrl ?? '').trim().toLowerCase();
  if (!lower.startsWith('chrome://') && !lower.startsWith('serpent://')) {
    return null;
  }
  const normalized = lower.replace(/^serpent:\/\//, 'chrome://');
  const slug = normalized.replace(/^chrome:\/\//, '').split(/[/?#]/)[0] || '';
  return TOOL_SLUG_MAP[slug] ?? null;
}

export function isBrowserToolsUrl(rawUrl: string): boolean {
  return parseToolsRoute(rawUrl) !== null;
}

export function getToolsRouteForId(id: BrowserToolId): string {
  return TOOL_ROUTE_MAP[id] ?? 'chrome://tools';
}

export function getFileExtension(filename: string): string {
  const clean = String(filename ?? '').trim().split(/[?#]/)[0];
  const lastDot = clean.lastIndexOf('.');
  if (lastDot < 0 || lastDot === clean.length - 1) return '';
  return clean.slice(lastDot + 1).toLowerCase();
}

export function stripFileExtension(filename: string): string {
  const clean = String(filename ?? '').trim();
  const lastDot = clean.lastIndexOf('.');
  if (lastDot <= 0) return clean || 'file';
  return clean.slice(0, lastDot);
}

export function detectToolForFilename(filename: string): BrowserToolId {
  const ext = getFileExtension(filename);
  if (['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'svg', 'avif', 'ico'].includes(ext)) {
    return 'image';
  }
  if (ext === 'zip') {
    return 'zip';
  }
  if (ext === 'pdf') {
    return 'pdf-reader';
  }
  if (
    [
      'docx',
      'odt',
      'xlsx',
      'xls',
      'ods',
      'csv',
      'tsv',
      'md',
      'markdown',
      'txt',
      'log',
      'json',
      'xml',
      'html',
      'htm',
      'rtf',
    ].includes(ext)
  ) {
    return 'doc-reader';
  }
  return 'overview';
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb >= 100 ? 0 : 2)} MB`;
}

export function computeSavingsLabel(beforeBytes: number, afterBytes: number): string {
  if (!Number.isFinite(beforeBytes) || beforeBytes <= 0) {
    return formatFileSize(afterBytes);
  }
  const delta = afterBytes - beforeBytes;
  const pct = Math.round((Math.abs(delta) / beforeBytes) * 100);
  if (delta < 0) {
    return `${formatFileSize(beforeBytes)} -> ${formatFileSize(afterBytes)} (-${pct}%)`;
  }
  if (delta > 0) {
    return `${formatFileSize(beforeBytes)} -> ${formatFileSize(afterBytes)} (+${pct}%)`;
  }
  return `${formatFileSize(afterBytes)} (unchanged)`;
}

/**
 * Parses 1-based page range strings like "1-3, 5, 8-10" into ordered unique page numbers.
 */
export function parsePageRanges(spec: string, totalPages: number): number[] {
  const maxPages = Math.max(0, Math.floor(totalPages));
  if (maxPages <= 0) return [];
  const clean = String(spec ?? '').trim();
  if (!clean) {
    return Array.from({ length: maxPages }, (_, idx) => idx + 1);
  }

  const seen = new Set<number>();
  const result: number[] = [];
  const tokens = clean.split(/[\s,;]+/).filter(Boolean);

  for (const token of tokens) {
    const rangeMatch = token.match(/^(\d+)-(\d+)$/);
    if (rangeMatch) {
      const start = Math.max(1, Math.min(maxPages, Number(rangeMatch[1])));
      const end = Math.max(1, Math.min(maxPages, Number(rangeMatch[2])));
      const step = start <= end ? 1 : -1;
      for (let p = start; step > 0 ? p <= end : p >= end; p += step) {
        if (!seen.has(p)) {
          seen.add(p);
          result.push(p);
        }
      }
      continue;
    }

    if (/^\d+$/.test(token)) {
      const p = Number(token);
      if (p >= 1 && p <= maxPages && !seen.has(p)) {
        seen.add(p);
        result.push(p);
      }
    }
  }

  return result;
}

/**
 * Encodes one or more PNG images into a standards-compliant multi-resolution Windows .ico binary.
 */
export function encodePngsToIco(
  images: Array<{ width: number; height: number; pngBytes: Uint8Array }>,
): Uint8Array {
  if (images.length === 0) {
    throw new Error('At least one PNG frame is required to build an ICO file.');
  }
  const headerSize = 6;
  const dirEntrySize = 16;
  const payloadOffsetStart = headerSize + dirEntrySize * images.length;
  const totalPayloadSize = images.reduce((acc, img) => acc + img.pngBytes.byteLength, 0);
  const out = new Uint8Array(payloadOffsetStart + totalPayloadSize);
  const view = new DataView(out.buffer);

  // ICONDIR header: reserved=0, type=1 (ICO), count=N
  view.setUint16(0, 0, true);
  view.setUint16(2, 1, true);
  view.setUint16(4, images.length, true);

  let offset = payloadOffsetStart;
  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    const dirPos = headerSize + i * dirEntrySize;
    const wByte = img.width >= 256 ? 0 : Math.max(1, Math.min(255, Math.round(img.width)));
    const hByte = img.height >= 256 ? 0 : Math.max(1, Math.min(255, Math.round(img.height)));
    out[dirPos] = wByte;
    out[dirPos + 1] = hByte;
    out[dirPos + 2] = 0; // color palette count
    out[dirPos + 3] = 0; // reserved
    view.setUint16(dirPos + 4, 1, true); // color planes
    view.setUint16(dirPos + 6, 32, true); // bits per pixel
    view.setUint32(dirPos + 8, img.pngBytes.byteLength, true);
    view.setUint32(dirPos + 12, offset, true);

    out.set(img.pngBytes, offset);
    offset += img.pngBytes.byteLength;
  }

  return out;
}

export function normalizeWinAnsiText(raw: string): string {
  return String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\t/g, '  ')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/—/g, '--')
    .replace(/–/g, '-')
    .replace(/…/g, '...')
    .replace(/•/g, '*')
    .replace(/\u00a0/g, ' ')
    .replace(/[^\x0A\x20-\x7E\xA1-\xFF]/g, '?');
}

export async function exportTextToPdfBytes(
  title: string,
  text: string,
  options: { monospace?: boolean; fontSize?: number; pageSize?: 'a4' | 'letter' } = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  if (title.trim()) {
    doc.setTitle(normalizeWinAnsiText(title.trim().slice(0, 120)));
  }
  const font = await doc.embedFont(
    options.monospace ? StandardFonts.Courier : StandardFonts.Helvetica,
  );
  const boldFont = await doc.embedFont(
    options.monospace ? StandardFonts.CourierBold : StandardFonts.HelveticaBold,
  );

  const pageWidth = options.pageSize === 'letter' ? 612 : 595.28;
  const pageHeight = options.pageSize === 'letter' ? 792 : 841.89;
  const margin = 48;
  const usableWidth = pageWidth - margin * 2;
  const fontSize = Math.max(8, Math.min(18, options.fontSize ?? 11));
  const lineHeight = fontSize * 1.45;

  const cleanText = normalizeWinAnsiText(text || '(Empty document)');
  const paragraphs = cleanText.split('\n');
  const wrappedLines: string[] = [];

  for (const para of paragraphs) {
    if (!para.trim()) {
      wrappedLines.push('');
      continue;
    }
    const words = para.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= usableWidth) {
        current = candidate;
      } else {
        if (current) wrappedLines.push(current);
        if (font.widthOfTextAtSize(word, fontSize) <= usableWidth) {
          current = word;
        } else {
          let chunk = '';
          for (const ch of word) {
            if (font.widthOfTextAtSize(chunk + ch, fontSize) > usableWidth) {
              wrappedLines.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          current = chunk;
        }
      }
    }
    if (current) wrappedLines.push(current);
  }

  let page = doc.addPage([pageWidth, pageHeight]);
  let cursorY = pageHeight - margin;

  if (title.trim()) {
    const cleanTitle = normalizeWinAnsiText(title.trim().slice(0, 100));
    page.drawText(cleanTitle, {
      x: margin,
      y: cursorY - 4,
      size: fontSize + 4,
      font: boldFont,
      color: rgb(0.08, 0.11, 0.16),
    });
    cursorY -= lineHeight * 1.65;
  }

  for (const line of wrappedLines) {
    if (cursorY < margin + lineHeight) {
      page = doc.addPage([pageWidth, pageHeight]);
      cursorY = pageHeight - margin;
    }
    if (line) {
      page.drawText(line, {
        x: margin,
        y: cursorY,
        size: fontSize,
        font,
        color: rgb(0.12, 0.15, 0.2),
      });
    }
    cursorY -= lineHeight;
  }

  return doc.save({ useObjectStreams: true });
}

export async function mergePdfBytes(inputs: Uint8Array[]): Promise<Uint8Array> {
  if (inputs.length === 0) {
    throw new Error('Select at least one PDF file to merge.');
  }
  const merged = await PDFDocument.create();
  for (const raw of inputs) {
    const src = await PDFDocument.load(raw, { ignoreEncryption: true });
    const copied = await merged.copyPages(src, src.getPageIndices());
    for (const page of copied) {
      merged.addPage(page);
    }
  }
  return merged.save({ useObjectStreams: true });
}

export async function splitPdfBytes(
  pdfBytes: Uint8Array,
  pageNumbers1Based: number[],
): Promise<Uint8Array> {
  const src = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const total = src.getPageCount();
  const validIndices = pageNumbers1Based
    .map((n) => Math.floor(n) - 1)
    .filter((idx) => idx >= 0 && idx < total);
  if (validIndices.length === 0) {
    throw new Error(`No valid page numbers found (document has ${total} pages).`);
  }
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, validIndices);
  for (const page of copied) {
    out.addPage(page);
  }
  return out.save({ useObjectStreams: true });
}

export async function splitPdfEveryPageBytes(
  pdfBytes: Uint8Array,
): Promise<Array<{ pageNumber: number; bytes: Uint8Array }>> {
  const src = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const total = src.getPageCount();
  const results: Array<{ pageNumber: number; bytes: Uint8Array }> = [];
  for (let i = 0; i < total; i++) {
    const out = await PDFDocument.create();
    const [copied] = await out.copyPages(src, [i]);
    out.addPage(copied);
    results.push({
      pageNumber: i + 1,
      bytes: await out.save({ useObjectStreams: true }),
    });
  }
  return results;
}

export async function rotatePdfBytes(
  pdfBytes: Uint8Array,
  degreesDelta: 90 | 180 | 270,
  pageNumbers1Based?: number[],
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const total = doc.getPageCount();
  const targets =
    pageNumbers1Based && pageNumbers1Based.length > 0
      ? new Set(pageNumbers1Based.map((n) => Math.floor(n) - 1))
      : null;

  for (let i = 0; i < total; i++) {
    if (targets && !targets.has(i)) continue;
    const page = doc.getPage(i);
    const current = page.getRotation().angle;
    page.setRotation(degrees((current + degreesDelta) % 360));
  }
  return doc.save({ useObjectStreams: true });
}

export async function imagesToPdfBytes(
  images: Array<{ bytes: Uint8Array; mimeType: 'image/png' | 'image/jpeg' }>,
  options: { pageSize?: 'fit' | 'a4' | 'letter'; marginPt?: number } = {},
): Promise<Uint8Array> {
  if (images.length === 0) {
    throw new Error('Add at least one image to build a PDF.');
  }
  const doc = await PDFDocument.create();
  const pageSize = options.pageSize ?? 'fit';
  const margin = Math.max(0, options.marginPt ?? (pageSize === 'fit' ? 0 : 28));

  for (const imgSpec of images) {
    const embedded =
      imgSpec.mimeType === 'image/png'
        ? await doc.embedPng(imgSpec.bytes)
        : await doc.embedJpg(imgSpec.bytes);
    const iw = embedded.width;
    const ih = embedded.height;

    if (pageSize === 'fit') {
      const page = doc.addPage([iw + margin * 2, ih + margin * 2]);
      page.drawImage(embedded, {
        x: margin,
        y: margin,
        width: iw,
        height: ih,
      });
    } else {
      const pw = pageSize === 'letter' ? 612 : 595.28;
      const ph = pageSize === 'letter' ? 792 : 841.89;
      const page = doc.addPage([pw, ph]);
      const availW = pw - margin * 2;
      const availH = ph - margin * 2;
      const scale = Math.min(availW / iw, availH / ih);
      const drawW = iw * scale;
      const drawH = ih * scale;
      page.drawImage(embedded, {
        x: (pw - drawW) / 2,
        y: (ph - drawH) / 2,
        width: drawW,
        height: drawH,
      });
    }
  }

  return doc.save({ useObjectStreams: true });
}

export async function watermarkAndCompressPdfBytes(
  pdfBytes: Uint8Array,
  options: {
    watermarkText?: string;
    opacity?: number;
    fontSize?: number;
    title?: string;
    author?: string;
    stripMetadata?: boolean;
  },
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  if (options.stripMetadata) {
    doc.setTitle('');
    doc.setAuthor('');
    doc.setSubject('');
    doc.setKeywords([]);
    doc.setProducer('');
    doc.setCreator('');
  } else {
    if (options.title !== undefined) doc.setTitle(normalizeWinAnsiText(options.title));
    if (options.author !== undefined) doc.setAuthor(normalizeWinAnsiText(options.author));
  }

  const wm = normalizeWinAnsiText(options.watermarkText ?? '').trim();
  if (wm) {
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    const size = Math.max(14, Math.min(96, options.fontSize ?? 42));
    const opacity = Math.max(0.05, Math.min(0.85, options.opacity ?? 0.22));
    for (const page of doc.getPages()) {
      const { width, height } = page.getSize();
      const textWidth = font.widthOfTextAtSize(wm, size);
      page.drawText(wm, {
        x: Math.max(24, (width - textWidth * 0.7) / 2),
        y: height * 0.42,
        size,
        font,
        color: rgb(0.45, 0.52, 0.62),
        opacity,
        rotate: degrees(32),
      });
    }
  }

  return doc.save({ useObjectStreams: true });
}

interface JsZipInternalData {
  compressedSize?: number;
  uncompressedSize?: number;
}

export async function inspectZipBytes(zipBytes: Uint8Array): Promise<{
  entries: ZipInspectEntry[];
  totalUncompressed: number;
  totalCompressed: number;
}> {
  const zip = await JSZip.loadAsync(zipBytes);
  const entries: ZipInspectEntry[] = [];
  let totalUncompressed = 0;
  let totalCompressed = 0;

  for (const [path, fileObj] of Object.entries(zip.files)) {
    const internal = (fileObj as unknown as { _data?: JsZipInternalData })._data;
    let uncompressedSize =
      typeof internal?.uncompressedSize === 'number' ? internal.uncompressedSize : 0;
    const compressedSize =
      typeof internal?.compressedSize === 'number' ? internal.compressedSize : 0;

    if (!fileObj.dir && uncompressedSize === 0) {
      try {
        const bytes = await fileObj.async('uint8array');
        uncompressedSize = bytes.byteLength;
      } catch {
        uncompressedSize = 0;
      }
    }

    totalUncompressed += uncompressedSize;
    totalCompressed += compressedSize;

    const cleanPath = path.replace(/^\/+/, '');
    const parts = cleanPath.replace(/\/$/, '').split('/');
    entries.push({
      path,
      name: parts[parts.length - 1] || path,
      dir: fileObj.dir,
      uncompressedSize,
      compressedSize,
      dateIso: fileObj.date ? fileObj.date.toISOString() : '',
    });
  }

  entries.sort((a, b) => {
    if (a.dir !== b.dir) return a.dir ? -1 : 1;
    return a.path.localeCompare(b.path);
  });

  return { entries, totalUncompressed, totalCompressed };
}

export async function buildZipBytes(
  entries: Array<{ path: string; data: Uint8Array; dir?: boolean }>,
  compressionLevel = 6,
): Promise<Uint8Array> {
  const zip = new JSZip();
  const level = Math.max(0, Math.min(9, Math.round(compressionLevel)));
  for (const item of entries) {
    const cleanPath = item.path.replace(/^\/+/, '').replace(/\.\.\//g, '');
    if (!cleanPath) continue;
    if (item.dir) {
      zip.folder(cleanPath);
    } else {
      zip.file(cleanPath, item.data);
    }
  }
  return zip.generateAsync({
    type: 'uint8array',
    compression: level === 0 ? 'STORE' : 'DEFLATE',
    compressionOptions: level === 0 ? undefined : { level },
  });
}

export async function extractZipEntryBytes(
  zipBytes: Uint8Array,
  entryPath: string,
): Promise<Uint8Array | null> {
  const zip = await JSZip.loadAsync(zipBytes);
  const file = zip.file(entryPath);
  if (!file || file.dir) return null;
  return file.async('uint8array');
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

/**
 * Parses OpenDocument Text (`content.xml` inside `.odt`) paragraphs and tables into plain text & structured rows.
 */
export function parseOdtXmlContent(xml: string): OdtParsedDocument {
  const paragraphs: string[] = [];
  const tables: string[][][] = [];

  // Extract tables first so users can view structured tabular data if present
  const tableRegex = /<table:table\b[^>]*>([\s\S]*?)<\/table:table>/gi;
  let tableMatch: RegExpExecArray | null;
  while ((tableMatch = tableRegex.exec(xml)) !== null) {
    const tableXml = tableMatch[1];
    const rows: string[][] = [];
    const rowRegex = /<table:table-row\b[^>]*>([\s\S]*?)<\/table:table-row>/gi;
    let rowMatch: RegExpExecArray | null;
    while ((rowMatch = rowRegex.exec(tableXml)) !== null) {
      const cells: string[] = [];
      const cellRegex = /<table:table-cell\b[^>]*>([\s\S]*?)<\/table:table-cell>/gi;
      let cellMatch: RegExpExecArray | null;
      while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
        const text = decodeXmlEntities(
          cellMatch[1]
            .replace(/<text:tab\s*\/>/gi, '\t')
            .replace(/<text:line-break\s*\/>/gi, '\n')
            .replace(/<[^>]+>/g, ''),
        ).trim();
        cells.push(text);
      }
      if (cells.length > 0) rows.push(cells);
    }
    if (rows.length > 0) tables.push(rows);
  }

  // Extract headings and paragraphs in document order
  const blockRegex = /<text:(?:h|p)\b[^>]*>([\s\S]*?)<\/text:(?:h|p)>/gi;
  let blockMatch: RegExpExecArray | null;
  while ((blockMatch = blockRegex.exec(xml)) !== null) {
    const inner = blockMatch[1]
      .replace(/<text:tab\s*\/>/gi, '  ')
      .replace(/<text:line-break\s*\/>/gi, '\n')
      .replace(/<text:s\s*(?:text:c="(\d+)")?\s*\/>/gi, (_, count) =>
        ' '.repeat(Math.max(1, Math.min(32, Number(count || 1)))),
      )
      .replace(/<[^>]+>/g, '');
    const decoded = decodeXmlEntities(inner).trim();
    if (decoded) {
      paragraphs.push(decoded);
    }
  }

  return {
    text: paragraphs.join('\n\n'),
    paragraphs,
    tables,
  };
}

export async function extractOdtBytes(odtBytes: Uint8Array): Promise<OdtParsedDocument> {
  const zip = await JSZip.loadAsync(odtBytes);
  const contentFile = zip.file('content.xml');
  if (!contentFile) {
    throw new Error('Invalid ODT file: missing content.xml inside archive.');
  }
  const xml = await contentFile.async('string');
  return parseOdtXmlContent(xml);
}

/**
 * Strips RTF control words and groups into readable plain text.
 */
export function stripRtfToText(rtf: string): string {
  const src = String(rtf ?? '');
  if (!src.trim()) return '';
  let out = '';
  let depth = 0;
  let skipDepth = -1;
  let i = 0;

  while (i < src.length) {
    const ch = src[i];
    if (ch === '{') {
      depth++;
      i++;
      continue;
    }
    if (ch === '}') {
      if (skipDepth === depth) skipDepth = -1;
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }
    if (skipDepth >= 0 && depth >= skipDepth) {
      i++;
      continue;
    }
    if (ch === '\\') {
      const next = src[i + 1] ?? '';
      if (next === '\\' || next === '{' || next === '}') {
        out += next;
        i += 2;
        continue;
      }
      if (next === "'") {
        const hex = src.slice(i + 2, i + 4);
        if (/^[0-9a-f]{2}$/i.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 4;
          continue;
        }
      }
      if (next === '*') {
        skipDepth = depth;
        i += 2;
        continue;
      }
      const ctrl = src.slice(i + 1).match(/^([a-z]+)(-?\d+)?[ ]?/i);
      if (ctrl) {
        const word = ctrl[1].toLowerCase();
        if (
          word === 'fonttbl' ||
          word === 'colortbl' ||
          word === 'stylesheet' ||
          word === 'info' ||
          word === 'pict' ||
          word === 'object' ||
          word === 'header' ||
          word === 'footer'
        ) {
          skipDepth = depth;
        } else if (word === 'par' || word === 'line') {
          out += '\n';
        } else if (word === 'tab') {
          out += '\t';
        }
        i += 1 + ctrl[0].length;
        continue;
      }
      i += 2;
      continue;
    }
    if (ch !== '\r' && ch !== '\n') {
      out += ch;
    }
    i++;
  }

  return out.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Sanitizes HTML strings generated from DOCX/Markdown/HTML files before mounting into the preview DOM.
 */
export function sanitizeHtmlFragment(html: string): string {
  let out = String(html ?? '');
  // Remove active/dangerous container tags and their contents
  out = out.replace(
    /<\s*(script|style|iframe|object|embed|svg|math|noscript|template|form)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
    '',
  );
  // Remove self-closing dangerous tags
  out = out.replace(/<\s*(script|iframe|object|embed|link|meta|base|input|button|textarea|select)\b[^>]*\/?>/gi, '');
  // Strip inline event handlers (onload, onclick, onerror, etc.)
  out = out.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  // Neutralize javascript:/vbscript:/data: URIs on href/src/action
  out = out.replace(
    /\s(href|src|xlink:href|formaction|action)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (full, attr: string, d1: string | undefined, d2: string | undefined, d3: string | undefined) => {
      const val = (d1 ?? d2 ?? d3 ?? '').trim();
      const lower = val.toLowerCase();
      if (
        lower.startsWith('javascript:') ||
        lower.startsWith('vbscript:') ||
        (lower.startsWith('data:') && !lower.startsWith('data:image/'))
      ) {
        return ` ${attr}="#blocked"`;
      }
      return full;
    },
  );
  return out;
}

export function renderMarkdownToSafeHtml(markdown: string): string {
  const rawHtml = marked.parse(String(markdown ?? ''), { async: false });
  return sanitizeHtmlFragment(typeof rawHtml === 'string' ? rawHtml : '');
}

export function parseSpreadsheetBytes(bytes: Uint8Array): SpreadsheetSheetData[] {
  const wb = XLSX.read(bytes, { type: 'array' });
  return wb.SheetNames.map((name) => {
    const sheet = wb.Sheets[name];
    const rawRows = XLSX.utils.sheet_to_json<Array<string | number | boolean | null>>(sheet, {
      header: 1,
      defval: '',
    });
    const rows = rawRows.map((r) => r.map((cell) => String(cell ?? '')));
    const csv = XLSX.utils.sheet_to_csv(sheet);
    return { name, rows, csv };
  });
}

export function spreadsheetRowsToCsv(rows: string[][]): string {
  return rows
    .map((row) =>
      row
        .map((cell) => {
          const s = String(cell ?? '');
          if (/[",\n\r]/.test(s)) {
            return `"${s.replace(/"/g, '""')}"`;
          }
          return s;
        })
        .join(','),
    )
    .join('\n');
}
