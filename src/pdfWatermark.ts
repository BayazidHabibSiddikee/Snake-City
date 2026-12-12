import {
  PDFArray,
  PDFContentStream,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFString,
  StandardFonts,
  beginMarkedContent,
  decodePDFRawStream,
  degrees,
  endMarkedContent,
  popGraphicsState,
  pushGraphicsState,
  rgb,
} from 'pdf-lib';
import { normalizeWinAnsiText } from './browserTools.ts';

export type WatermarkMode = 'text' | 'image' | 'both';
export type WatermarkPosition =
  | 'diagonal'
  | 'center'
  | 'tiled'
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right';
export type WatermarkFontId = 'helvetica' | 'times' | 'courier';

export interface PdfWatermarkOptions {
  mode?: WatermarkMode;
  text?: string;
  font?: WatermarkFontId;
  fontSize?: number;
  colorHex?: string;
  opacity?: number;
  rotationDeg?: number;
  position?: WatermarkPosition;
  tileSpacing?: number;
  marginPt?: number;
  imageBytes?: Uint8Array | null;
  imageMimeType?: 'image/png' | 'image/jpeg';
  imageScalePct?: number;
  pageNumbers1Based?: number[];
  title?: string;
  author?: string;
  stripMetadata?: boolean;
}

export interface PdfWatermarkRemovalOptions {
  removeTaggedLayers?: boolean;
  removeWatermarkAnnotations?: boolean;
  removeStampAnnotations?: boolean;
  removeMatchingXObjects?: boolean;
  textMatch?: string;
}

export interface WatermarkRemovalStats {
  pagesScanned: number;
  pagesModified: number;
  markedBlocksRemoved: number;
  annotationsRemoved: number;
  xObjectsRemoved: number;
  textBlocksRemoved: number;
  totalRemoved: number;
}

export interface WatermarkPlacement {
  cx: number;
  cy: number;
  angleDeg: number;
}

export function parseHexColorRgb(hex?: string): { r: number; g: number; b: number } {
  const raw = String(hex ?? '').trim().replace(/^#/, '');
  let normalized = raw;
  if (/^[0-9a-f]{3}$/i.test(raw)) {
    normalized = `${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`;
  }
  if (!/^[0-9a-f]{6}$/i.test(normalized)) {
    return { r: 0.28, g: 0.34, b: 0.44 };
  }
  const r = parseInt(normalized.slice(0, 2), 16) / 255;
  const g = parseInt(normalized.slice(2, 4), 16) / 255;
  const b = parseInt(normalized.slice(4, 6), 16) / 255;
  return { r, g, b };
}

/**
 * Computes placement centers (in PDF coordinate space: origin bottom-left, +Y up)
 * shared identically by both pdf-lib rendering and the HTML5 canvas live preview.
 */
export function computeWatermarkPlacements(
  pageWidth: number,
  pageHeight: number,
  itemWidth: number,
  itemHeight: number,
  position: WatermarkPosition,
  rotationDeg: number,
  marginPt = 32,
  tileSpacing = 220,
): WatermarkPlacement[] {
  const margin = Math.max(8, Math.min(Math.min(pageWidth, pageHeight) * 0.35, marginPt));
  const halfW = Math.min(pageWidth * 0.42, Math.max(8, itemWidth / 2));
  const halfH = Math.min(pageHeight * 0.42, Math.max(8, itemHeight / 2));

  switch (position) {
    case 'center':
    case 'diagonal':
      return [{ cx: pageWidth / 2, cy: pageHeight / 2, angleDeg: rotationDeg }];
    case 'top-left':
      return [{ cx: margin + halfW, cy: pageHeight - margin - halfH, angleDeg: rotationDeg }];
    case 'top-center':
      return [{ cx: pageWidth / 2, cy: pageHeight - margin - halfH, angleDeg: rotationDeg }];
    case 'top-right':
      return [{ cx: pageWidth - margin - halfW, cy: pageHeight - margin - halfH, angleDeg: rotationDeg }];
    case 'bottom-left':
      return [{ cx: margin + halfW, cy: margin + halfH, angleDeg: rotationDeg }];
    case 'bottom-center':
      return [{ cx: pageWidth / 2, cy: margin + halfH, angleDeg: rotationDeg }];
    case 'bottom-right':
      return [{ cx: pageWidth - margin - halfW, cy: margin + halfH, angleDeg: rotationDeg }];
    case 'tiled': {
      const stepX = Math.max(90, Math.min(480, Math.max(tileSpacing, itemWidth + 36)));
      const stepY = Math.max(84, Math.min(440, Math.max(tileSpacing * 0.85, itemHeight + 36)));
      const placements: WatermarkPlacement[] = [];
      let rowIdx = 0;
      for (let y = stepY * 0.45; y < pageHeight + stepY * 0.25; y += stepY) {
        const xOffset = rowIdx % 2 === 1 ? stepX * 0.5 : 0;
        for (let x = stepX * 0.35 - xOffset; x < pageWidth + stepX * 0.4; x += stepX) {
          if (x < -itemWidth * 0.4 || x > pageWidth + itemWidth * 0.4) continue;
          if (y < -itemHeight * 0.4 || y > pageHeight + itemHeight * 0.4) continue;
          placements.push({ cx: x, cy: y, angleDeg: rotationDeg });
        }
        rowIdx++;
      }
      return placements.length > 0
        ? placements
        : [{ cx: pageWidth / 2, cy: pageHeight / 2, angleDeg: rotationDeg }];
    }
  }
}

export async function applyPdfWatermark(
  pdfBytes: Uint8Array,
  options: PdfWatermarkOptions,
): Promise<{ bytes: Uint8Array; pagesWatermarked: number }> {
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

  const wmText = normalizeWinAnsiText(options.text ?? '').trim();
  const hasImage = Boolean(options.imageBytes && options.imageBytes.byteLength > 0);
  const mode: WatermarkMode =
    options.mode ?? (wmText && hasImage ? 'both' : hasImage ? 'image' : 'text');

  const wantsText = (mode === 'text' || mode === 'both') && wmText.length > 0;
  const wantsImage = (mode === 'image' || mode === 'both') && hasImage;

  if (!wantsText && !wantsImage) {
    const saved = await doc.save({ useObjectStreams: true });
    return { bytes: saved, pagesWatermarked: 0 };
  }

  const fontChoice: WatermarkFontId = options.font ?? 'helvetica';
  const fontKey =
    fontChoice === 'times'
      ? StandardFonts.TimesRomanBold
      : fontChoice === 'courier'
        ? StandardFonts.CourierBold
        : StandardFonts.HelveticaBold;
  const embeddedFont = wantsText ? await doc.embedFont(fontKey) : null;

  let embeddedImage: Awaited<ReturnType<PDFDocument['embedPng']>> | null = null;
  if (wantsImage && options.imageBytes) {
    const mime = options.imageMimeType ?? detectImageMime(options.imageBytes);
    embeddedImage =
      mime === 'image/jpeg'
        ? await doc.embedJpg(options.imageBytes)
        : await doc.embedPng(options.imageBytes);
  }

  const position: WatermarkPosition = options.position ?? 'diagonal';
  const defaultRot = position === 'diagonal' || position === 'tiled' ? 32 : 0;
  const rotationDeg =
    typeof options.rotationDeg === 'number' && Number.isFinite(options.rotationDeg)
      ? Math.max(-180, Math.min(180, options.rotationDeg))
      : defaultRot;
  const opacity = Math.max(0.05, Math.min(0.95, options.opacity ?? 0.24));
  const fontSize = Math.max(12, Math.min(120, options.fontSize ?? 42));
  const imageScalePct = Math.max(8, Math.min(90, options.imageScalePct ?? 28));
  const marginPt = Math.max(8, Math.min(120, options.marginPt ?? 32));
  const tileSpacing = Math.max(100, Math.min(460, options.tileSpacing ?? 220));
  const { r, g, b } = parseHexColorRgb(options.colorHex);

  const pages = doc.getPages();
  const targetSet =
    options.pageNumbers1Based && options.pageNumbers1Based.length > 0
      ? new Set(options.pageNumbers1Based.map((n) => Math.floor(n) - 1))
      : null;

  let pagesWatermarked = 0;

  for (let pageIdx = 0; pageIdx < pages.length; pageIdx++) {
    if (targetSet && !targetSet.has(pageIdx)) continue;
    const page = pages[pageIdx];
    const { width, height } = page.getSize();

    const textW = embeddedFont ? embeddedFont.widthOfTextAtSize(wmText, fontSize) : 0;
    const textH = embeddedFont ? fontSize * 0.72 : 0;

    const imgW = embeddedImage
      ? Math.min(width * 0.9, Math.max(18, (width * imageScalePct) / 100))
      : 0;
    const imgH = embeddedImage ? imgW * (embeddedImage.height / Math.max(1, embeddedImage.width)) : 0;

    const compositeW = Math.max(textW, imgW);
    const compositeH =
      wantsText && wantsImage ? imgH + textH + 14 : Math.max(textH, imgH);

    const placements = computeWatermarkPlacements(
      width,
      height,
      compositeW,
      compositeH,
      position,
      rotationDeg,
      marginPt,
      tileSpacing,
    );

    const rad = (rotationDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);

    page.pushOperators(pushGraphicsState(), beginMarkedContent('SPWatermark'));

    for (const pt of placements) {
      let imgCenterYOffset = 0;
      let textCenterYOffset = 0;
      if (wantsText && wantsImage) {
        imgCenterYOffset = (textH + 10) * 0.5;
        textCenterYOffset = -(imgH + 10) * 0.5;
      }

      if (embeddedImage) {
        const icx = pt.cx - imgCenterYOffset * sin;
        const icy = pt.cy + imgCenterYOffset * cos;
        const ix = icx - (imgW / 2) * cos + (imgH / 2) * sin;
        const iy = icy - (imgW / 2) * sin - (imgH / 2) * cos;
        page.drawImage(embeddedImage, {
          x: ix,
          y: iy,
          width: imgW,
          height: imgH,
          opacity,
          rotate: degrees(rotationDeg),
        });
      }

      if (embeddedFont) {
        const tcx = pt.cx - textCenterYOffset * sin;
        const tcy = pt.cy + textCenterYOffset * cos;
        const tx = tcx - (textW / 2) * cos + (textH / 2) * sin;
        const ty = tcy - (textW / 2) * sin - (textH / 2) * cos;
        page.drawText(wmText, {
          x: tx,
          y: ty,
          size: fontSize,
          font: embeddedFont,
          color: rgb(r, g, b),
          opacity,
          rotate: degrees(rotationDeg),
        });
      }
    }

    page.pushOperators(endMarkedContent(), popGraphicsState());
    pagesWatermarked++;
  }

  const outBytes = await doc.save({ useObjectStreams: true });
  return { bytes: outBytes, pagesWatermarked };
}

function detectImageMime(bytes: Uint8Array): 'image/png' | 'image/jpeg' {
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  return 'image/jpeg';
}

// ==================== PDF WATERMARK REMOVAL ENGINE ====================

function bytesToLatin1(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + step)));
  }
  return chunks.join('');
}

function latin1ToBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    out[i] = str.charCodeAt(i) & 0xff;
  }
  return out;
}

interface PdfToken {
  type: 'ws' | 'comment' | 'string' | 'hex' | 'name' | 'dict' | 'array' | 'word' | 'inline-image';
  raw: string;
}

function isPdfWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\0';
}

function isPdfDelimiter(ch: string): boolean {
  return (
    ch === '(' ||
    ch === ')' ||
    ch === '<' ||
    ch === '>' ||
    ch === '[' ||
    ch === ']' ||
    ch === '{' ||
    ch === '}' ||
    ch === '/' ||
    ch === '%'
  );
}

function readBalancedLiteralString(src: string, start: number): number {
  let i = start + 1;
  let depth = 1;
  while (i < src.length && depth > 0) {
    const ch = src[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    i++;
  }
  return i;
}

function readBalancedDict(src: string, start: number): number {
  let i = start + 2;
  let depth = 1;
  while (i < src.length && depth > 0) {
    if (src[i] === '(') {
      i = readBalancedLiteralString(src, i);
      continue;
    }
    if (src[i] === '<' && src[i + 1] === '<') {
      depth++;
      i += 2;
      continue;
    }
    if (src[i] === '>' && src[i + 1] === '>') {
      depth--;
      i += 2;
      continue;
    }
    i++;
  }
  return i;
}

function readBalancedArray(src: string, start: number): number {
  let i = start + 1;
  let depth = 1;
  while (i < src.length && depth > 0) {
    if (src[i] === '(') {
      i = readBalancedLiteralString(src, i);
      continue;
    }
    if (src[i] === '[') depth++;
    else if (src[i] === ']') depth--;
    i++;
  }
  return i;
}

function tokenizePdfContentStream(src: string): PdfToken[] {
  const tokens: PdfToken[] = [];
  let i = 0;
  const len = src.length;

  while (i < len) {
    const ch = src[i];
    if (isPdfWhitespace(ch)) {
      const s = i;
      while (i < len && isPdfWhitespace(src[i])) i++;
      tokens.push({ type: 'ws', raw: src.slice(s, i) });
      continue;
    }
    if (ch === '%') {
      const s = i;
      while (i < len && src[i] !== '\n' && src[i] !== '\r') i++;
      tokens.push({ type: 'comment', raw: src.slice(s, i) });
      continue;
    }
    if (ch === '(') {
      const end = readBalancedLiteralString(src, i);
      tokens.push({ type: 'string', raw: src.slice(i, end) });
      i = end;
      continue;
    }
    if (ch === '<') {
      if (src[i + 1] === '<') {
        const end = readBalancedDict(src, i);
        tokens.push({ type: 'dict', raw: src.slice(i, end) });
        i = end;
      } else {
        const end = src.indexOf('>', i + 1);
        const stop = end >= 0 ? end + 1 : len;
        tokens.push({ type: 'hex', raw: src.slice(i, stop) });
        i = stop;
      }
      continue;
    }
    if (ch === '[') {
      const end = readBalancedArray(src, i);
      tokens.push({ type: 'array', raw: src.slice(i, end) });
      i = end;
      continue;
    }
    if (ch === '/') {
      const s = i;
      i++;
      while (i < len && !isPdfWhitespace(src[i]) && !isPdfDelimiter(src[i])) i++;
      tokens.push({ type: 'name', raw: src.slice(s, i) });
      continue;
    }

    const s = i;
    while (i < len && !isPdfWhitespace(src[i]) && !isPdfDelimiter(src[i])) i++;
    if (i === s) i++;
    const word = src.slice(s, i);

    // Inline image BI ... ID <binary> EI
    if (word === 'BI') {
      let j = i;
      let foundEi = -1;
      while (j < len - 2) {
        if (
          isPdfWhitespace(src[j]) &&
          src[j + 1] === 'E' &&
          src[j + 2] === 'I' &&
          (j + 3 >= len || isPdfWhitespace(src[j + 3]) || isPdfDelimiter(src[j + 3]))
        ) {
          foundEi = j + 3;
          break;
        }
        j++;
      }
      if (foundEi >= 0) {
        tokens.push({ type: 'inline-image', raw: src.slice(s, foundEi) });
        i = foundEi;
        continue;
      }
    }

    tokens.push({ type: 'word', raw: word });
  }

  return tokens;
}

function decodePdfLiteralRaw(raw: string): string {
  if (!raw.startsWith('(') || !raw.endsWith(')')) return '';
  const inner = raw.slice(1, -1);
  let out = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '\\' && i + 1 < inner.length) {
      const next = inner[i + 1];
      if (next === 'n') {
        out += '\n';
        i++;
      } else if (next === 'r') {
        out += '\r';
        i++;
      } else if (next === 't') {
        out += '\t';
        i++;
      } else if (/[0-7]/.test(next)) {
        const oct = inner.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)?.[0] ?? next;
        out += String.fromCharCode(parseInt(oct, 8));
        i += oct.length;
      } else {
        out += next;
        i++;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

function decodePdfHexRaw(raw: string): string {
  if (!raw.startsWith('<') || !raw.endsWith('>')) return '';
  const hex = raw.slice(1, -1).replace(/\s+/g, '');
  if (!hex) return '';
  const padded = hex.length % 2 === 1 ? `${hex}0` : hex;
  const bytes: number[] = [];
  for (let i = 0; i < padded.length; i += 2) {
    const val = parseInt(padded.slice(i, i + 2), 16);
    if (!Number.isNaN(val)) bytes.push(val);
  }
  // Handle UTF-16BE BOM (FE FF)
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return out;
  }
  return bytes.map((b) => String.fromCharCode(b)).join('');
}

function extractTextFromOperand(token: PdfToken): string {
  if (token.type === 'string') return decodePdfLiteralRaw(token.raw);
  if (token.type === 'hex') return decodePdfHexRaw(token.raw);
  if (token.type === 'array') {
    const innerTokens = tokenizePdfContentStream(token.raw.slice(1, -1));
    let combined = '';
    for (const t of innerTokens) {
      if (t.type === 'string') combined += decodePdfLiteralRaw(t.raw);
      else if (t.type === 'hex') combined += decodePdfHexRaw(t.raw);
    }
    return combined;
  }
  return '';
}

interface StripContentStreamResult {
  cleaned: string;
  modified: boolean;
  markedBlocksRemoved: number;
  xObjectsRemoved: number;
  textBlocksRemoved: number;
}

function stripWatermarksFromContentStream(
  content: string,
  config: {
    removeTaggedLayers: boolean;
    removeMatchingXObjects: boolean;
    watermarkPropertyNames: Set<string>;
    watermarkXObjectNames: Set<string>;
    textNeedle: string;
  },
): StripContentStreamResult {
  const tokens = tokenizePdfContentStream(content);
  const out: PdfToken[] = [];
  const operands: PdfToken[] = [];
  const mcStack: Array<{ isWatermark: boolean; savedOutLen: number }> = [];

  let markedBlocksRemoved = 0;
  let xObjectsRemoved = 0;
  let textBlocksRemoved = 0;
  let modified = false;

  const isWatermarkMarker = (tagRaw: string, propRaw?: string): boolean => {
    const tagLower = tagRaw.toLowerCase();
    if (tagLower.includes('spwatermark') || tagLower.includes('watermark')) return true;
    if (propRaw) {
      const propLower = propRaw.toLowerCase();
      if (propLower.includes('/watermark') || propLower.includes('watermark')) return true;
      if (tagRaw === '/OC' && config.watermarkPropertyNames.has(propRaw)) return true;
    }
    return false;
  };

  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx];

    if (tok.type === 'ws' || tok.type === 'comment') {
      if (operands.length === 0) {
        out.push(tok);
      } else {
        operands.push(tok);
      }
      continue;
    }

    if (tok.type === 'inline-image') {
      for (const op of operands) out.push(op);
      operands.length = 0;
      out.push(tok);
      continue;
    }

    if (tok.type !== 'word') {
      operands.push(tok);
      continue;
    }

    const opName = tok.raw;
    const sigOperands = operands.filter((o) => o.type !== 'ws' && o.type !== 'comment');

    if (opName === 'BMC') {
      const tagRaw = sigOperands[sigOperands.length - 1]?.raw ?? '';
      const isWm = config.removeTaggedLayers && isWatermarkMarker(tagRaw);
      mcStack.push({ isWatermark: isWm, savedOutLen: out.length });
      if (isWm) {
        operands.length = 0;
        continue;
      }
    } else if (opName === 'BDC') {
      const tagRaw = sigOperands[sigOperands.length - 2]?.raw ?? '';
      const propRaw = sigOperands[sigOperands.length - 1]?.raw ?? '';
      const isWm = config.removeTaggedLayers && isWatermarkMarker(tagRaw, propRaw);
      mcStack.push({ isWatermark: isWm, savedOutLen: out.length });
      if (isWm) {
        operands.length = 0;
        continue;
      }
    } else if (opName === 'EMC') {
      const frame = mcStack.pop();
      if (frame?.isWatermark) {
        out.length = frame.savedOutLen;
        operands.length = 0;
        markedBlocksRemoved++;
        modified = true;
        continue;
      }
    }

    if (mcStack.some((f) => f.isWatermark)) {
      operands.length = 0;
      continue;
    }

    if (config.removeMatchingXObjects && opName === 'Do') {
      const targetName = sigOperands[sigOperands.length - 1]?.raw ?? '';
      if (config.watermarkXObjectNames.has(targetName)) {
        operands.length = 0;
        xObjectsRemoved++;
        modified = true;
        continue;
      }
    }

    if (
      config.textNeedle &&
      (opName === 'Tj' || opName === 'TJ' || opName === "'" || opName === '"')
    ) {
      const lastArg = sigOperands[sigOperands.length - 1];
      if (lastArg) {
        const decoded = extractTextFromOperand(lastArg).toLowerCase();
        if (decoded && decoded.includes(config.textNeedle)) {
          operands.length = 0;
          textBlocksRemoved++;
          modified = true;
          continue;
        }
      }
    }

    for (const op of operands) out.push(op);
    operands.length = 0;
    out.push(tok);
  }

  for (const op of operands) out.push(op);

  return {
    cleaned: modified ? out.map((t) => t.raw).join('') : content,
    modified,
    markedBlocksRemoved,
    xObjectsRemoved,
    textBlocksRemoved,
  };
}

function readPdfTextValue(val: unknown): string {
  if (val instanceof PDFString) return val.decodeText();
  if (val instanceof PDFHexString) return val.decodeText();
  if (val instanceof PDFName) return val.decodeText();
  return '';
}

function extractStreamRawBytes(streamObj: unknown): Uint8Array | null {
  if (streamObj instanceof PDFRawStream) {
    return decodePDFRawStream(streamObj).decode();
  }
  if (streamObj instanceof PDFContentStream) {
    return streamObj.getUnencodedContents();
  }
  return null;
}

export async function removePdfWatermarks(
  pdfBytes: Uint8Array,
  options: PdfWatermarkRemovalOptions = {},
): Promise<{ bytes: Uint8Array; stats: WatermarkRemovalStats }> {
  const removeTaggedLayers = options.removeTaggedLayers !== false;
  const removeWatermarkAnnotations = options.removeWatermarkAnnotations !== false;
  const removeStampAnnotations = Boolean(options.removeStampAnnotations);
  const removeMatchingXObjects = options.removeMatchingXObjects !== false;
  const textNeedle = (options.textMatch ?? '').trim().toLowerCase();

  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const stats: WatermarkRemovalStats = {
    pagesScanned: 0,
    pagesModified: 0,
    markedBlocksRemoved: 0,
    annotationsRemoved: 0,
    xObjectsRemoved: 0,
    textBlocksRemoved: 0,
    totalRemoved: 0,
  };

  // Discover catalog OCG refs whose /Name mentions watermark
  const watermarkOcgRefs = new Set<PDFRef>();
  const ocProps = doc.catalog.lookupMaybe(PDFName.of('OCProperties'), PDFDict);
  if (ocProps && removeTaggedLayers) {
    const ocgs = ocProps.lookupMaybe(PDFName.of('OCGs'), PDFArray);
    if (ocgs) {
      const keptOcgs: PDFRef[] = [];
      for (let i = 0; i < ocgs.size(); i++) {
        const ref = ocgs.get(i);
        const dict = doc.context.lookupMaybe(ref, PDFDict);
        const name = dict ? readPdfTextValue(dict.lookup(PDFName.of('Name'))).toLowerCase() : '';
        if (name.includes('watermark') || name.includes('spwatermark')) {
          if (ref instanceof PDFRef) watermarkOcgRefs.add(ref);
        } else if (ref instanceof PDFRef) {
          keptOcgs.push(ref);
        }
      }
      if (watermarkOcgRefs.size > 0) {
        const newArr = PDFArray.withContext(doc.context);
        for (const r of keptOcgs) newArr.push(r);
        ocProps.set(PDFName.of('OCGs'), newArr);
      }
    }
  }

  const pages = doc.getPages();
  for (const page of pages) {
    stats.pagesScanned++;
    let pageChanged = false;

    // Inspect page Resources for watermark OCG properties & watermark XObjects
    const watermarkPropertyNames = new Set<string>();
    const watermarkXObjectNames = new Set<string>();
    const resources = page.node.Resources();
    if (resources) {
      const propsObj = resources.lookup(PDFName.of('Properties'));
      const props = propsObj instanceof PDFDict ? propsObj : null;
      if (props) {
        for (const [k, v] of props.entries()) {
          const looked = doc.context.lookup(v);
          const propDict = looked instanceof PDFDict ? looked : looked instanceof PDFRawStream ? looked.dict : null;
          const propName = propDict
            ? readPdfTextValue(propDict.lookup(PDFName.of('Name'))).toLowerCase()
            : '';
          if (
            (v instanceof PDFRef && watermarkOcgRefs.has(v)) ||
            propName.includes('watermark') ||
            k.decodeText().toLowerCase().includes('watermark')
          ) {
            watermarkPropertyNames.add(k.asString());
          }
        }
      }
      const xObjsObj = resources.lookup(PDFName.of('XObject'));
      const xObjs = xObjsObj instanceof PDFDict ? xObjsObj : null;
      if (xObjs && removeMatchingXObjects) {
        for (const [k, v] of xObjs.entries()) {
          const keyText = k.decodeText().toLowerCase();
          const looked = doc.context.lookup(v);
          const xDict = looked instanceof PDFRawStream ? looked.dict : looked instanceof PDFDict ? looked : null;
          const nameVal = xDict ? readPdfTextValue(xDict.lookup(PDFName.of('Name'))).toLowerCase() : '';
          const pieceObj = xDict?.lookup(PDFName.of('PieceInfo'));
          const pieceInfo = pieceObj instanceof PDFDict ? pieceObj : null;
          const hasWmPiece =
            pieceInfo?.keys().some((pk) => pk.decodeText().toLowerCase().includes('watermark')) ??
            false;
          if (
            keyText.includes('watermark') ||
            keyText.includes('spwm') ||
            nameVal.includes('watermark') ||
            hasWmPiece
          ) {
            watermarkXObjectNames.add(k.asString());
          }
        }
      }
    }

    // 1. Strip marked watermark blocks, watermark XObjects, and matched text from page Contents
    const contents = page.node.Contents();
    if (contents) {
      const streamRefs: Array<{ idx: number; ref: PDFRef | null; obj: unknown }> = [];
      if (contents instanceof PDFArray) {
        for (let i = 0; i < contents.size(); i++) {
          const entry = contents.get(i);
          const resolved = doc.context.lookup(entry);
          streamRefs.push({
            idx: i,
            ref: entry instanceof PDFRef ? entry : null,
            obj: resolved,
          });
        }
      } else {
        streamRefs.push({ idx: 0, ref: null, obj: contents });
      }

      for (const item of streamRefs) {
        const rawBytes = extractStreamRawBytes(item.obj);
        if (!rawBytes) continue;
        const latin1 = bytesToLatin1(rawBytes);
        const res = stripWatermarksFromContentStream(latin1, {
          removeTaggedLayers,
          removeMatchingXObjects,
          watermarkPropertyNames,
          watermarkXObjectNames,
          textNeedle,
        });
        if (res.modified) {
          pageChanged = true;
          stats.markedBlocksRemoved += res.markedBlocksRemoved;
          stats.xObjectsRemoved += res.xObjectsRemoved;
          stats.textBlocksRemoved += res.textBlocksRemoved;
          const compressed = doc.context.flateStream(latin1ToBytes(res.cleaned));
          const newRef = doc.context.register(compressed);
          if (contents instanceof PDFArray) {
            contents.set(item.idx, newRef);
          } else {
            page.node.set(PDFName.of('Contents'), newRef);
          }
        }
      }
    }

    // 2. Strip /Watermark (and optionally /Stamp or text-matched) annotations
    const annots = page.node.Annots();
    if (annots && (removeWatermarkAnnotations || removeStampAnnotations || textNeedle)) {
      const keptAnnots: unknown[] = [];
      let removedHere = 0;
      for (let i = 0; i < annots.size(); i++) {
        const entry = annots.get(i);
        const dict = doc.context.lookupMaybe(entry, PDFDict);
        if (!dict) {
          keptAnnots.push(entry);
          continue;
        }
        const subtype = readPdfTextValue(dict.lookup(PDFName.of('Subtype'))).toLowerCase();
        const contentsText = readPdfTextValue(dict.lookup(PDFName.of('Contents'))).toLowerCase();
        const shouldRemove =
          (removeWatermarkAnnotations && subtype === 'watermark') ||
          (removeStampAnnotations && subtype === 'stamp') ||
          (Boolean(textNeedle) && contentsText.includes(textNeedle));
        if (shouldRemove) {
          removedHere++;
        } else {
          keptAnnots.push(entry);
        }
      }
      if (removedHere > 0) {
        stats.annotationsRemoved += removedHere;
        pageChanged = true;
        if (keptAnnots.length === 0) {
          page.node.delete(PDFName.of('Annots'));
        } else {
          const newAnnots = PDFArray.withContext(doc.context);
          for (const entry of keptAnnots) {
            newAnnots.push(entry as PDFRef);
          }
          page.node.set(PDFName.of('Annots'), newAnnots);
        }
      }
    }

    if (pageChanged) {
      stats.pagesModified++;
    }
  }

  stats.totalRemoved =
    stats.markedBlocksRemoved +
    stats.annotationsRemoved +
    stats.xObjectsRemoved +
    stats.textBlocksRemoved;

  const outBytes = await doc.save({ useObjectStreams: true });
  return { bytes: outBytes, stats };
}
