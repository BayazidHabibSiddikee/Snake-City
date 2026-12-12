import { PDFDocument, type PDFFont, type PDFPage, StandardFonts, rgb } from 'pdf-lib';
import { computeSavingsLabel, formatFileSize, normalizeWinAnsiText } from './browserTools.ts';
import type { HumanityPathMetrics, JourneyMilestone } from './evolution.ts';

export type ConversionLogSuite =
  | 'image'
  | 'zip'
  | 'pdf-tools'
  | 'doc-reader'
  | 'converter'
  | 'report';

export interface FileConversionLogEntry {
  id: string;
  timestampMs: number;
  suite: ConversionLogSuite;
  operation: string;
  sourceName: string;
  targetFormat: string;
  inputBytes: number;
  outputBytes: number;
  itemCount: number;
  status: 'success' | 'error';
  detail: string;
}

export interface FileConversionLogInput {
  id?: string;
  timestampMs?: number;
  suite: ConversionLogSuite;
  operation: string;
  sourceName: string;
  targetFormat: string;
  inputBytes: number;
  outputBytes: number;
  itemCount?: number;
  status: 'success' | 'error';
  detail: string;
}

export interface ConversionLogsSummary {
  totalOps: number;
  successCount: number;
  errorCount: number;
  totalItemsProcessed: number;
  totalInputBytes: number;
  totalOutputBytes: number;
  netDeltaBytes: number;
  successRatePct: number;
}

export interface CultivationTelemetryReportSnapshot {
  sourceMode: 'live' | 'saved';
  capturedAtMs: number;
  callsign: string;
  level: number;
  maxLevel: number;
  stageTitle: string;
  realmName: string;
  magicTitle: string;
  xp: number;
  nextLevelXp: number;
  xpProgressPct: number;
  visitedCount: number;
  totalLandmarks: number;
  score: number;
  bestScore: number;
  biome: string;
  zoneName: string;
  weatherLabel: string;
  difficultyTier: string;
  altitudeMeters: number;
  highestAltitudeMeters: number;
  distanceMeters: number;
  timePlayedSeconds: number;
  hp: number;
  maxHp: number;
  qi: number;
  maxQi: number;
  checkpointName: string;
  cultivationMult: number;
  activeBuffName: string | null;
  permanentResonancePct: number;
  discoveredMaterialsCount: number;
  totalMaterialsCount: number;
  rareMaterialCount: number;
  beastsDefeated: number;
  ghostsDefeated: number;
  bestCombo: number;
  crashesSurvived: number;
  soulArchivesUnlocked: number;
  soulArchivesTotal: number;
  soulEchoVictories: number;
  soulEchoRosterCount: number;
  combatSummary: {
    totalDealt: number;
    totalReceived: number;
    hitsDealt: number;
    hitsReceived: number;
  };
  humanity: HumanityPathMetrics;
  milestones: JourneyMilestone[];
  recentDrops: Array<{
    title: string;
    difficulty: string;
    elixirName: string;
    multiplier: number;
    materialsSummary: string;
  }>;
}

export interface PdfReportOptions {
  reportTitle?: string;
  callsign?: string;
  pageSize?: 'a4' | 'letter';
  includeCultivation?: boolean;
  includeMilestones?: boolean;
  includeConversionLogs?: boolean;
}

export const CONVERSION_LOGS_STORAGE_KEY = 'SERPENT_PEAKS_CONVERSION_LOGS_V1';
export const MAX_CONVERSION_LOGS = 120;

const VALID_SUITES = new Set<ConversionLogSuite>([
  'image',
  'zip',
  'pdf-tools',
  'doc-reader',
  'converter',
  'report',
]);

export function sanitizeConversionLogEntry(
  raw: Partial<FileConversionLogEntry> | null | undefined,
  fallbackIdx = 0,
): FileConversionLogEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.operation !== 'string' || typeof raw.sourceName !== 'string') return null;
  const timestampMs =
    typeof raw.timestampMs === 'number' && Number.isFinite(raw.timestampMs) && raw.timestampMs > 0
      ? Math.floor(raw.timestampMs)
      : Date.now();
  const suite: ConversionLogSuite =
    raw.suite && VALID_SUITES.has(raw.suite) ? raw.suite : 'converter';
  const status: 'success' | 'error' = raw.status === 'error' ? 'error' : 'success';
  const inputBytes =
    typeof raw.inputBytes === 'number' && Number.isFinite(raw.inputBytes)
      ? Math.max(0, Math.round(raw.inputBytes))
      : 0;
  const outputBytes =
    typeof raw.outputBytes === 'number' && Number.isFinite(raw.outputBytes)
      ? Math.max(0, Math.round(raw.outputBytes))
      : 0;
  const itemCount =
    typeof raw.itemCount === 'number' && Number.isFinite(raw.itemCount)
      ? Math.max(1, Math.round(raw.itemCount))
      : 1;

  return {
    id:
      typeof raw.id === 'string' && raw.id.trim()
        ? raw.id.trim().slice(0, 64)
        : `convlog-${timestampMs.toString(36)}-${fallbackIdx}`,
    timestampMs,
    suite,
    operation: raw.operation.trim().slice(0, 48) || 'Convert',
    sourceName: raw.sourceName.trim().slice(0, 120) || 'untitled',
    targetFormat:
      typeof raw.targetFormat === 'string' && raw.targetFormat.trim()
        ? raw.targetFormat.trim().slice(0, 24).toUpperCase()
        : 'FILE',
    inputBytes,
    outputBytes,
    itemCount,
    status,
    detail:
      typeof raw.detail === 'string'
        ? raw.detail.trim().slice(0, 160)
        : computeSavingsLabel(inputBytes, outputBytes),
  };
}

export function loadConversionLogs(storage: Storage | null = safeLocalStorage()): FileConversionLogEntry[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(CONVERSION_LOGS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cleaned: FileConversionLogEntry[] = [];
    for (let i = 0; i < parsed.length; i++) {
      const entry = sanitizeConversionLogEntry(parsed[i], i);
      if (entry) cleaned.push(entry);
      if (cleaned.length >= MAX_CONVERSION_LOGS) break;
    }
    return cleaned;
  } catch {
    return [];
  }
}

export function saveConversionLogs(
  logs: readonly FileConversionLogEntry[],
  storage: Storage | null = safeLocalStorage(),
): FileConversionLogEntry[] {
  const trimmed = logs.slice(0, MAX_CONVERSION_LOGS);
  if (storage) {
    try {
      storage.setItem(CONVERSION_LOGS_STORAGE_KEY, JSON.stringify(trimmed));
    } catch {
      // ignore storage quota errors
    }
  }
  return trimmed;
}

export function recordConversionLog(
  input: FileConversionLogInput,
  storage: Storage | null = safeLocalStorage(),
): FileConversionLogEntry[] {
  const existing = loadConversionLogs(storage);
  const entry = sanitizeConversionLogEntry(
    {
      ...input,
      id:
        input.id ??
        `convlog-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      timestampMs: input.timestampMs ?? Date.now(),
    },
    0,
  );
  if (!entry) return existing;
  return saveConversionLogs([entry, ...existing], storage);
}

export function clearConversionLogs(
  storage: Storage | null = safeLocalStorage(),
): FileConversionLogEntry[] {
  if (storage) {
    try {
      storage.removeItem(CONVERSION_LOGS_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
  return [];
}

export function summarizeConversionLogs(
  logs: readonly FileConversionLogEntry[],
): ConversionLogsSummary {
  let successCount = 0;
  let errorCount = 0;
  let totalItemsProcessed = 0;
  let totalInputBytes = 0;
  let totalOutputBytes = 0;

  for (const log of logs) {
    if (log.status === 'success') successCount++;
    else errorCount++;
    totalItemsProcessed += Math.max(1, log.itemCount);
    totalInputBytes += Math.max(0, log.inputBytes);
    totalOutputBytes += Math.max(0, log.outputBytes);
  }

  const totalOps = logs.length;
  const successRatePct = totalOps > 0 ? Math.round((successCount / totalOps) * 100) : 100;

  return {
    totalOps,
    successCount,
    errorCount,
    totalItemsProcessed,
    totalInputBytes,
    totalOutputBytes,
    netDeltaBytes: totalOutputBytes - totalInputBytes,
    successRatePct,
  };
}

function safeLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore
  }
  return null;
}

export function formatReportDuration(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  if (hrs > 0) {
    return `${hrs}h ${String(mins).padStart(2, '0')}m ${String(rem).padStart(2, '0')}s`;
  }
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function formatReportDistance(meters: number): string {
  const m = Math.max(0, Math.round(Number.isFinite(meters) ? meters : 0));
  if (m >= 1000) return `${(m / 1000).toFixed(2)} km`;
  return `${m.toLocaleString()} m`;
}

export function formatShortTimestamp(ms: number): string {
  const d = new Date(Number.isFinite(ms) && ms > 0 ? ms : Date.now());
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function formatReportDateTime(ms: number): string {
  const d = new Date(Number.isFinite(ms) && ms > 0 ? ms : Date.now());
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${mo}-${day} ${hh}:${mm}`;
}

const SUITE_LABELS: Record<ConversionLogSuite, string> = {
  image: 'Image Studio',
  zip: 'ZIP Studio',
  'pdf-tools': 'PDF Toolkit',
  'doc-reader': 'Doc Reader',
  converter: 'Batch Conv',
  report: 'Report',
};

function fitTextToWidth(
  text: string,
  font: PDFFont,
  fontSize: number,
  maxWidth: number,
): string {
  const clean = normalizeWinAnsiText(text);
  if (!clean) return '';
  if (font.widthOfTextAtSize(clean, fontSize) <= maxWidth) return clean;
  const ell = '...';
  const ellW = font.widthOfTextAtSize(ell, fontSize);
  let trimmed = clean;
  while (trimmed.length > 1 && font.widthOfTextAtSize(trimmed, fontSize) + ellW > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed}${ell}`;
}

export async function generateTelemetryAndLogsPdfBytes(
  telemetry: CultivationTelemetryReportSnapshot,
  logs: readonly FileConversionLogEntry[],
  options: PdfReportOptions = {},
): Promise<Uint8Array> {
  const includeCultivation = options.includeCultivation !== false;
  const includeMilestones = options.includeMilestones !== false;
  const includeConversionLogs = options.includeConversionLogs !== false;
  const pageSize = options.pageSize === 'letter' ? 'letter' : 'a4';
  const pageWidth = pageSize === 'letter' ? 612 : 595.28;
  const pageHeight = pageSize === 'letter' ? 792 : 841.89;
  const marginX = 40;
  const contentWidth = pageWidth - marginX * 2;
  const bottomLimit = 52;

  const reportTitle = normalizeWinAnsiText(
    options.reportTitle?.trim() || 'Serpent Peaks -- Cultivation & Conversion Report',
  );
  const callsign = normalizeWinAnsiText(
    options.callsign?.trim() || telemetry.callsign || 'Jade Cultivator',
  );

  const doc = await PDFDocument.create();
  doc.setTitle(reportTitle);
  doc.setAuthor(callsign);
  doc.setSubject('Cultivation Session Telemetry and File Conversion Audit Log');
  doc.setCreator('Serpent Peaks Workbench');

  const fontRegular = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await doc.embedFont(StandardFonts.Courier);
  const fontMonoBold = await doc.embedFont(StandardFonts.CourierBold);

  // Palette
  const C_DARK = rgb(0.059, 0.09, 0.165); // #0f172a
  const C_SLATE_TEXT = rgb(0.118, 0.161, 0.231); // #1e293b
  const C_MUTED = rgb(0.392, 0.455, 0.545); // #64748b
  const C_BORDER = rgb(0.84, 0.875, 0.92);
  const C_CARD_BG = rgb(0.968, 0.976, 0.988);
  const C_ZEBRA = rgb(0.976, 0.984, 0.994);
  const C_TABLE_HEAD = rgb(0.925, 0.945, 0.972);
  const C_JADE = rgb(0.039, 0.569, 0.42); // #0a916b
  const C_JADE_LIGHT = rgb(0.905, 0.976, 0.949);
  const C_CYAN = rgb(0.024, 0.518, 0.78);
  const C_GOLD = rgb(0.76, 0.51, 0.08);
  const C_CRIMSON = rgb(0.75, 0.16, 0.18);
  const C_CRIMSON_LIGHT = rgb(0.992, 0.929, 0.929);
  const C_WHITE = rgb(1, 1, 1);

  let page: PDFPage = doc.addPage([pageWidth, pageHeight]);
  let cursorY = pageHeight;

  const drawContinuationHeader = (p: PDFPage): number => {
    const barH = 34;
    p.drawRectangle({
      x: 0,
      y: pageHeight - barH,
      width: pageWidth,
      height: barH,
      color: C_DARK,
    });
    p.drawRectangle({
      x: 0,
      y: pageHeight - barH - 2,
      width: pageWidth,
      height: 2,
      color: C_JADE,
    });
    p.drawText(fitTextToWidth(reportTitle, fontBold, 10, contentWidth * 0.65), {
      x: marginX,
      y: pageHeight - 21,
      size: 10,
      font: fontBold,
      color: C_WHITE,
    });
    const metaStr = fitTextToWidth(
      `${callsign} | ${formatReportDateTime(telemetry.capturedAtMs)}`,
      fontRegular,
      8.5,
      contentWidth * 0.35,
    );
    const metaW = fontRegular.widthOfTextAtSize(metaStr, 8.5);
    p.drawText(metaStr, {
      x: pageWidth - marginX - metaW,
      y: pageHeight - 21,
      size: 8.5,
      font: fontRegular,
      color: rgb(0.75, 0.83, 0.92),
    });
    return pageHeight - barH - 22;
  };

  const ensureSpace = (neededHeight: number): void => {
    if (cursorY - neededHeight < bottomLimit) {
      page = doc.addPage([pageWidth, pageHeight]);
      cursorY = drawContinuationHeader(page);
    }
  };

  const drawSectionHeading = (title: string, subtitle?: string): void => {
    ensureSpace(34);
    page.drawText(normalizeWinAnsiText(title), {
      x: marginX,
      y: cursorY,
      size: 12.5,
      font: fontBold,
      color: C_DARK,
    });
    if (subtitle) {
      const cleanSub = fitTextToWidth(subtitle, fontRegular, 8.5, contentWidth * 0.52);
      const subW = fontRegular.widthOfTextAtSize(cleanSub, 8.5);
      page.drawText(cleanSub, {
        x: pageWidth - marginX - subW,
        y: cursorY + 1,
        size: 8.5,
        font: fontRegular,
        color: C_MUTED,
      });
    }
    cursorY -= 6;
    page.drawLine({
      start: { x: marginX, y: cursorY },
      end: { x: pageWidth - marginX, y: cursorY },
      thickness: 1,
      color: C_BORDER,
    });
    cursorY -= 12;
  };

  // ==================== HERO HEADER BANNER (PAGE 1) ====================
  const headerH = 88;
  page.drawRectangle({
    x: 0,
    y: pageHeight - headerH,
    width: pageWidth,
    height: headerH,
    color: C_DARK,
  });
  page.drawRectangle({
    x: 0,
    y: pageHeight - headerH - 3,
    width: pageWidth,
    height: 3,
    color: C_JADE,
  });

  page.drawText('SERPENT PEAKS WORKBENCH', {
    x: marginX,
    y: pageHeight - 25,
    size: 8.5,
    font: fontBold,
    color: rgb(0.32, 0.88, 0.68),
  });
  page.drawText(fitTextToWidth(reportTitle, fontBold, 17, contentWidth * 0.68), {
    x: marginX,
    y: pageHeight - 46,
    size: 17,
    font: fontBold,
    color: C_WHITE,
  });
  page.drawText(
    fitTextToWidth(
      'Cultivation Session Telemetry, Progression Ledger & File Conversion Audit',
      fontRegular,
      9.5,
      contentWidth * 0.68,
    ),
    {
      x: marginX,
      y: pageHeight - 64,
      size: 9.5,
      font: fontRegular,
      color: rgb(0.75, 0.82, 0.91),
    },
  );

  // Right-aligned header metadata block
  const rightMetaLines = [
    `Cultivator: ${callsign}`,
    `Generated: ${formatReportDateTime(telemetry.capturedAtMs)}`,
    `Telemetry: ${telemetry.sourceMode === 'live' ? 'Live Session' : 'Saved Profile'}`,
  ];
  let metaY = pageHeight - 30;
  for (const line of rightMetaLines) {
    const clean = fitTextToWidth(line, fontRegular, 8.5, contentWidth * 0.34);
    const w = fontRegular.widthOfTextAtSize(clean, 8.5);
    page.drawText(clean, {
      x: pageWidth - marginX - w,
      y: metaY,
      size: 8.5,
      font: fontRegular,
      color: rgb(0.84, 0.89, 0.95),
    });
    metaY -= 14;
  }

  cursorY = pageHeight - headerH - 22;

  const logSummary = summarizeConversionLogs(logs);

  // ==================== KPI SUMMARY STRIP ====================
  ensureSpace(72);
  const gap = 10;
  const cardW = (contentWidth - gap * 3) / 4;
  const cardH = 58;
  const kpiCards = [
    {
      label: 'Cultivation Stage',
      value: `Lv ${telemetry.level}/${telemetry.maxLevel}`,
      sub: `${telemetry.stageTitle} (${telemetry.realmName})`,
      accent: C_JADE,
    },
    {
      label: 'Essence XP & Score',
      value: `${telemetry.xp.toLocaleString()} XP`,
      sub: `Best Score: ${telemetry.bestScore.toLocaleString()}`,
      accent: C_GOLD,
    },
    {
      label: 'Peaks & Humanity',
      value: `${telemetry.visitedCount}/${telemetry.totalLandmarks} Peaks`,
      sub: `${telemetry.humanity.humanityPercent}% Humanity (${telemetry.humanity.phaseLabel})`,
      accent: C_CYAN,
    },
    {
      label: 'File Conversions',
      value: `${logSummary.totalOps} Ops`,
      sub:
        logSummary.totalOps > 0
          ? `${logSummary.successRatePct}% OK | ${formatFileSize(logSummary.totalOutputBytes)} out`
          : 'No file conversions logged',
      accent: logSummary.errorCount > 0 ? C_CRIMSON : C_JADE,
    },
  ];

  for (let i = 0; i < kpiCards.length; i++) {
    const c = kpiCards[i];
    const cx = marginX + i * (cardW + gap);
    const cy = cursorY - cardH;
    page.drawRectangle({
      x: cx,
      y: cy,
      width: cardW,
      height: cardH,
      color: C_CARD_BG,
      borderColor: C_BORDER,
      borderWidth: 0.75,
    });
    page.drawRectangle({
      x: cx,
      y: cy + cardH - 3,
      width: cardW,
      height: 3,
      color: c.accent,
    });
    page.drawText(fitTextToWidth(c.label, fontBold, 7.8, cardW - 14), {
      x: cx + 7,
      y: cy + cardH - 16,
      size: 7.8,
      font: fontBold,
      color: C_MUTED,
    });
    page.drawText(fitTextToWidth(c.value, fontBold, 12.5, cardW - 14), {
      x: cx + 7,
      y: cy + cardH - 34,
      size: 12.5,
      font: fontBold,
      color: C_DARK,
    });
    page.drawText(fitTextToWidth(c.sub, fontRegular, 7.6, cardW - 14), {
      x: cx + 7,
      y: cy + 8,
      size: 7.6,
      font: fontRegular,
      color: C_SLATE_TEXT,
    });
  }
  cursorY -= cardH + 20;

  // ==================== CULTIVATION TELEMETRY SECTION ====================
  if (includeCultivation) {
    drawSectionHeading(
      '1. Cultivation Session Telemetry',
      `${telemetry.magicTitle} | ${telemetry.difficultyTier}`,
    );

    // Humanity Transformation Progress Bars
    ensureSpace(88);
    const barBoxH = 82;
    page.drawRectangle({
      x: marginX,
      y: cursorY - barBoxH,
      width: contentWidth,
      height: barBoxH,
      color: C_CARD_BG,
      borderColor: C_BORDER,
      borderWidth: 0.75,
    });
    page.drawText('Humanity Path Transformation Breakdown', {
      x: marginX + 10,
      y: cursorY - 15,
      size: 9,
      font: fontBold,
      color: C_DARK,
    });
    const traitTxt = fitTextToWidth(
      telemetry.humanity.traitUnlocked,
      fontRegular,
      8,
      contentWidth * 0.56,
    );
    const traitW = fontRegular.widthOfTextAtSize(traitTxt, 8);
    page.drawText(traitTxt, {
      x: pageWidth - marginX - 10 - traitW,
      y: cursorY - 15,
      size: 8,
      font: fontRegular,
      color: C_MUTED,
    });

    const barItems = [
      { label: 'Overall Humanity', pct: telemetry.humanity.humanityPercent, color: C_JADE },
      { label: 'Upright Posture', pct: telemetry.humanity.posturePercent, color: C_CYAN },
      { label: 'Human Visage', pct: telemetry.humanity.visagePercent, color: C_GOLD },
      { label: 'Scale Shedding', pct: telemetry.humanity.shedPercent, color: C_JADE },
      { label: 'Peak Mastery', pct: telemetry.humanity.peakMasteryPercent, color: C_CYAN },
    ];
    const barLeft = marginX + 10;
    const barLabelW = 92;
    const barPctW = 34;
    const trackW = contentWidth - 20 - barLabelW - barPctW - 8;
    let barY = cursorY - 29;

    for (const item of barItems) {
      const clamped = Math.max(0, Math.min(100, item.pct));
      page.drawText(item.label, {
        x: barLeft,
        y: barY,
        size: 8,
        font: fontRegular,
        color: C_SLATE_TEXT,
      });
      const trackX = barLeft + barLabelW;
      page.drawRectangle({
        x: trackX,
        y: barY + 1,
        width: trackW,
        height: 6,
        color: rgb(0.88, 0.91, 0.94),
      });
      if (clamped > 0) {
        page.drawRectangle({
          x: trackX,
          y: barY + 1,
          width: Math.max(2, (trackW * clamped) / 100),
          height: 6,
          color: item.color,
        });
      }
      const pctLabel = `${clamped}%`;
      const pw = fontMonoBold.widthOfTextAtSize(pctLabel, 8);
      page.drawText(pctLabel, {
        x: pageWidth - marginX - 10 - pw,
        y: barY,
        size: 8,
        font: fontMonoBold,
        color: C_DARK,
      });
      barY -= 12;
    }

    cursorY -= barBoxH + 14;

    // Two-column Telemetry Key-Value Ledger
    const leftRows: Array<[string, string]> = [
      ['Zone & Biome', `${telemetry.zoneName} (${telemetry.biome})`],
      ['Weather & Hazard', `${telemetry.weatherLabel} | ${telemetry.difficultyTier}`],
      ['Current / Peak Alt', `${telemetry.altitudeMeters} m / ${telemetry.highestAltitudeMeters} m`],
      ['Distance Traveled', formatReportDistance(telemetry.distanceMeters)],
      ['Expedition Time', formatReportDuration(telemetry.timePlayedSeconds)],
      ['Vitality & Dou Qi', `${Math.round(telemetry.hp)}/${telemetry.maxHp} HP | ${Math.round(telemetry.qi)}/${telemetry.maxQi} Qi`],
      ['Cultivation Rate', `${telemetry.cultivationMult.toFixed(2)}x${telemetry.activeBuffName ? ` (${telemetry.activeBuffName})` : ''}`],
      ['Active Checkpoint', telemetry.checkpointName],
    ];

    const rightRows: Array<[string, string]> = [
      ['Run / Best Score', `${telemetry.score.toLocaleString()} / ${telemetry.bestScore.toLocaleString()}`],
      ['Beasts Vanquished', String(telemetry.beastsDefeated)],
      ['Soul Clan Banished', String(telemetry.ghostsDefeated)],
      ['Best Combo & Crashes', `${telemetry.bestCombo}x combo | ${telemetry.crashesSurvived} survived`],
      ['Reliquary Artifacts', `${telemetry.discoveredMaterialsCount}/${telemetry.totalMaterialsCount} types (+${telemetry.permanentResonancePct}% XP)`],
      ['Soul Clan Archives', `${telemetry.soulArchivesUnlocked}/${telemetry.soulArchivesTotal} deciphered`],
      ['Soul Echo Arena', `${telemetry.soulEchoVictories} vanquished (${telemetry.soulEchoRosterCount} echoes)`],
      ['Combat Exchange', `Dealt ${telemetry.combatSummary.totalDealt} | Taken ${telemetry.combatSummary.totalReceived}`],
    ];

    const colGap = 14;
    const halfW = (contentWidth - colGap) / 2;
    const rowH = 16;
    const tableH = leftRows.length * rowH + 22;
    ensureSpace(tableH + 6);

    const drawKvColumn = (
      x: number,
      heading: string,
      rows: Array<[string, string]>,
    ): void => {
      page.drawRectangle({
        x,
        y: cursorY - 18,
        width: halfW,
        height: 18,
        color: C_TABLE_HEAD,
        borderColor: C_BORDER,
        borderWidth: 0.6,
      });
      page.drawText(heading, {
        x: x + 8,
        y: cursorY - 12.5,
        size: 8.5,
        font: fontBold,
        color: C_DARK,
      });
      let ry = cursorY - 18;
      for (let i = 0; i < rows.length; i++) {
        const [k, v] = rows[i];
        ry -= rowH;
        if (i % 2 === 1) {
          page.drawRectangle({
            x,
            y: ry,
            width: halfW,
            height: rowH,
            color: C_ZEBRA,
          });
        }
        page.drawLine({
          start: { x, y: ry },
          end: { x: x + halfW, y: ry },
          thickness: 0.5,
          color: C_BORDER,
        });
        page.drawText(fitTextToWidth(k, fontRegular, 8, halfW * 0.44), {
          x: x + 8,
          y: ry + 4.5,
          size: 8,
          font: fontRegular,
          color: C_MUTED,
        });
        const cleanVal = fitTextToWidth(v, fontMonoBold, 8, halfW * 0.52);
        const vw = fontMonoBold.widthOfTextAtSize(cleanVal, 8);
        page.drawText(cleanVal, {
          x: x + halfW - 8 - vw,
          y: ry + 4.5,
          size: 8,
          font: fontMonoBold,
          color: C_SLATE_TEXT,
        });
      }
      page.drawRectangle({
        x,
        y: cursorY - tableH + 4,
        width: halfW,
        height: tableH - 4,
        borderColor: C_BORDER,
        borderWidth: 0.7,
      });
    };

    drawKvColumn(marginX, 'Expedition & Vitality Telemetry', leftRows);
    drawKvColumn(marginX + halfW + colGap, 'Combat, Reliquary & Arena', rightRows);
    cursorY -= tableH + 14;
  }

  // ==================== MILESTONES & ARTIFACTS LEDGER ====================
  if (includeMilestones) {
    const recentMilestones = [...telemetry.milestones].reverse().slice(0, 12);
    const recentDrops = telemetry.recentDrops.slice(0, 6);
    drawSectionHeading(
      '2. Milestones & Reliquary Ledger',
      `${telemetry.milestones.length} recorded milestones | ${recentDrops.length} recent artifact drops`,
    );

    if (recentMilestones.length === 0 && recentDrops.length === 0) {
      ensureSpace(34);
      page.drawRectangle({
        x: marginX,
        y: cursorY - 28,
        width: contentWidth,
        height: 28,
        color: C_CARD_BG,
        borderColor: C_BORDER,
        borderWidth: 0.7,
      });
      page.drawText(
        'No cultivation milestones or rare artifact drops recorded yet. Conquer Trial Peaks or defeat Highland Mini-Bosses.',
        {
          x: marginX + 10,
          y: cursorY - 17,
          size: 8.5,
          font: fontRegular,
          color: C_MUTED,
        },
      );
      cursorY -= 40;
    } else {
      if (recentMilestones.length > 0) {
        const cols = [
          { label: 'Kind', w: 62 },
          { label: 'Milestone', w: 145 },
          { label: 'Tier / Alt', w: 80 },
          { label: 'Detail', w: contentWidth - 287 },
        ];
        const drawMilestoneHeader = () => {
          ensureSpace(36);
          page.drawRectangle({
            x: marginX,
            y: cursorY - 18,
            width: contentWidth,
            height: 18,
            color: C_TABLE_HEAD,
            borderColor: C_BORDER,
            borderWidth: 0.7,
          });
          let cx = marginX;
          for (const col of cols) {
            page.drawText(col.label, {
              x: cx + 6,
              y: cursorY - 12.5,
              size: 8,
              font: fontBold,
              color: C_DARK,
            });
            cx += col.w;
          }
          cursorY -= 18;
        };

        drawMilestoneHeader();
        for (let i = 0; i < recentMilestones.length; i++) {
          const m = recentMilestones[i];
          if (cursorY - 17 < bottomLimit) {
            page = doc.addPage([pageWidth, pageHeight]);
            cursorY = drawContinuationHeader(page);
            drawMilestoneHeader();
          }
          cursorY -= 16;
          if (i % 2 === 1) {
            page.drawRectangle({
              x: marginX,
              y: cursorY,
              width: contentWidth,
              height: 16,
              color: C_ZEBRA,
            });
          }
          page.drawLine({
            start: { x: marginX, y: cursorY },
            end: { x: pageWidth - marginX, y: cursorY },
            thickness: 0.5,
            color: C_BORDER,
          });
          const kindLabel =
            m.kind === 'evolution' ? 'Evolution' : m.kind === 'peak' ? 'Trial Peak' : 'Feat';
          const cells = [
            kindLabel,
            m.title,
            `Lv ${m.level} | ${m.altitudeMeters}m`,
            m.detail,
          ];
          let cx = marginX;
          for (let c = 0; c < cols.length; c++) {
            const f = c === 1 ? fontBold : c === 2 ? fontMono : fontRegular;
            const colColor = c === 0 ? C_JADE : c === 3 ? C_MUTED : C_SLATE_TEXT;
            page.drawText(fitTextToWidth(cells[c], f, 7.8, cols[c].w - 10), {
              x: cx + 6,
              y: cursorY + 4.5,
              size: 7.8,
              font: f,
              color: colColor,
            });
            cx += cols[c].w;
          }
        }
        cursorY -= 12;
      }

      if (recentDrops.length > 0) {
        ensureSpace(24 + recentDrops.length * 16);
        page.drawText('Recent Artifact & Portal Spoils', {
          x: marginX,
          y: cursorY,
          size: 9,
          font: fontBold,
          color: C_DARK,
        });
        cursorY -= 12;
        for (let i = 0; i < recentDrops.length; i++) {
          const d = recentDrops[i];
          if (cursorY - 16 < bottomLimit) {
            page = doc.addPage([pageWidth, pageHeight]);
            cursorY = drawContinuationHeader(page);
          }
          cursorY -= 15;
          if (i % 2 === 1) {
            page.drawRectangle({
              x: marginX,
              y: cursorY,
              width: contentWidth,
              height: 15,
              color: C_ZEBRA,
            });
          }
          const leftTxt = fitTextToWidth(
            `${d.title} (${d.difficulty}) -- ${d.elixirName} ${d.multiplier.toFixed(2)}x`,
            fontBold,
            7.8,
            contentWidth * 0.58,
          );
          page.drawText(leftTxt, {
            x: marginX + 6,
            y: cursorY + 4,
            size: 7.8,
            font: fontBold,
            color: C_SLATE_TEXT,
          });
          const rightTxt = fitTextToWidth(
            d.materialsSummary || 'Elixir Resonance',
            fontRegular,
            7.6,
            contentWidth * 0.4,
          );
          const rw = fontRegular.widthOfTextAtSize(rightTxt, 7.6);
          page.drawText(rightTxt, {
            x: pageWidth - marginX - 6 - rw,
            y: cursorY + 4,
            size: 7.6,
            font: fontRegular,
            color: C_MUTED,
          });
        }
        cursorY -= 14;
      }
    }
  }

  // ==================== FILE CONVERSION LOGS SECTION ====================
  if (includeConversionLogs) {
    const sectionNum = includeCultivation && includeMilestones ? '3' : includeCultivation || includeMilestones ? '2' : '1';
    drawSectionHeading(
      `${sectionNum}. File Conversion & Archive Operations Log`,
      `${logSummary.totalOps} operation(s) | ${logSummary.successCount} OK | ${logSummary.errorCount} failed`,
    );

    if (logs.length === 0) {
      ensureSpace(40);
      page.drawRectangle({
        x: marginX,
        y: cursorY - 32,
        width: contentWidth,
        height: 32,
        color: C_CARD_BG,
        borderColor: C_BORDER,
        borderWidth: 0.7,
      });
      page.drawText(
        'No file conversions or archive operations recorded yet. Use Image Studio, ZIP Studio, PDF Toolkit, Doc Reader, or Batch Converter.',
        {
          x: marginX + 10,
          y: cursorY - 19,
          size: 8.3,
          font: fontRegular,
          color: C_MUTED,
        },
      );
      cursorY -= 42;
    } else {
      const cols = [
        { label: 'Time', w: 48, align: 'left' as const },
        { label: 'Suite', w: 62, align: 'left' as const },
        { label: 'Operation', w: 82, align: 'left' as const },
        { label: 'Source File', w: contentWidth - 48 - 62 - 82 - 44 - 92 - 44, align: 'left' as const },
        { label: 'Format', w: 44, align: 'left' as const },
        { label: 'Size / Delta', w: 92, align: 'right' as const },
        { label: 'Status', w: 44, align: 'right' as const },
      ];

      const drawLogsTableHeader = (): void => {
        ensureSpace(34);
        page.drawRectangle({
          x: marginX,
          y: cursorY - 19,
          width: contentWidth,
          height: 19,
          color: C_DARK,
        });
        let cx = marginX;
        for (const col of cols) {
          if (col.align === 'right') {
            const tw = fontBold.widthOfTextAtSize(col.label, 7.8);
            page.drawText(col.label, {
              x: cx + col.w - 6 - tw,
              y: cursorY - 13,
              size: 7.8,
              font: fontBold,
              color: C_WHITE,
            });
          } else {
            page.drawText(col.label, {
              x: cx + 5,
              y: cursorY - 13,
              size: 7.8,
              font: fontBold,
              color: C_WHITE,
            });
          }
          cx += col.w;
        }
        cursorY -= 19;
      };

      drawLogsTableHeader();

      for (let i = 0; i < logs.length; i++) {
        const entry = logs[i];
        if (cursorY - 18 < bottomLimit) {
          page = doc.addPage([pageWidth, pageHeight]);
          cursorY = drawContinuationHeader(page);
          drawLogsTableHeader();
        }
        cursorY -= 17;
        if (i % 2 === 1) {
          page.drawRectangle({
            x: marginX,
            y: cursorY,
            width: contentWidth,
            height: 17,
            color: C_ZEBRA,
          });
        }
        page.drawLine({
          start: { x: marginX, y: cursorY },
          end: { x: pageWidth - marginX, y: cursorY },
          thickness: 0.5,
          color: C_BORDER,
        });

        const sizeText =
          entry.inputBytes > 0 || entry.outputBytes > 0
            ? `${formatFileSize(entry.inputBytes)} -> ${formatFileSize(entry.outputBytes)}`
            : `${entry.itemCount} item(s)`;

        const rowCells = [
          formatShortTimestamp(entry.timestampMs),
          SUITE_LABELS[entry.suite] ?? entry.suite,
          entry.operation,
          entry.sourceName,
          entry.targetFormat,
          sizeText,
          entry.status === 'success' ? 'OK' : 'ERR',
        ];

        let cx = marginX;
        for (let c = 0; c < cols.length; c++) {
          const col = cols[c];
          const val = rowCells[c];
          if (c === 6) {
            const isOk = entry.status === 'success';
            const badgeW = 30;
            const badgeX = cx + col.w - 5 - badgeW;
            page.drawRectangle({
              x: badgeX,
              y: cursorY + 3,
              width: badgeW,
              height: 11,
              color: isOk ? C_JADE_LIGHT : C_CRIMSON_LIGHT,
            });
            const label = isOk ? 'OK' : 'ERR';
            const lw = fontMonoBold.widthOfTextAtSize(label, 7.2);
            page.drawText(label, {
              x: badgeX + (badgeW - lw) / 2,
              y: cursorY + 5.8,
              size: 7.2,
              font: fontMonoBold,
              color: isOk ? C_JADE : C_CRIMSON,
            });
          } else {
            const cellFont =
              c === 0 || c === 4 || c === 5 ? fontMono : c === 3 ? fontBold : fontRegular;
            const fitted = fitTextToWidth(val, cellFont, 7.6, col.w - 10);
            if (col.align === 'right') {
              const tw = cellFont.widthOfTextAtSize(fitted, 7.6);
              page.drawText(fitted, {
                x: cx + col.w - 5 - tw,
                y: cursorY + 5,
                size: 7.6,
                font: cellFont,
                color: C_SLATE_TEXT,
              });
            } else {
              page.drawText(fitted, {
                x: cx + 5,
                y: cursorY + 5,
                size: 7.6,
                font: cellFont,
                color: c === 0 || c === 1 ? C_MUTED : C_SLATE_TEXT,
              });
            }
          }
          cx += col.w;
        }
      }
      cursorY -= 14;
    }
  }

  // ==================== RUNNING FOOTERS ON ALL PAGES ====================
  const allPages = doc.getPages();
  const totalPages = allPages.length;
  for (let idx = 0; idx < totalPages; idx++) {
    const p = allPages[idx];
    const footerY = 24;
    p.drawLine({
      start: { x: marginX, y: footerY + 12 },
      end: { x: pageWidth - marginX, y: footerY + 12 },
      thickness: 0.6,
      color: C_BORDER,
    });
    p.drawText(
      fitTextToWidth(
        `Serpent Peaks Workbench | ${callsign} | Generated ${formatReportDateTime(telemetry.capturedAtMs)}`,
        fontRegular,
        7.5,
        contentWidth * 0.72,
      ),
      {
        x: marginX,
        y: footerY,
        size: 7.5,
        font: fontRegular,
        color: C_MUTED,
      },
    );
    const pageLabel = `Page ${idx + 1} of ${totalPages}`;
    const pw = fontMonoBold.widthOfTextAtSize(pageLabel, 7.8);
    p.drawText(pageLabel, {
      x: pageWidth - marginX - pw,
      y: footerY,
      size: 7.8,
      font: fontMonoBold,
      color: C_SLATE_TEXT,
    });
  }

  return doc.save({ useObjectStreams: true });
}
