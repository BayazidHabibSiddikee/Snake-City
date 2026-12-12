import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';

import {
  getToolsRouteForId,
  isBrowserToolsUrl,
  normalizeWinAnsiText,
  parseToolsRoute,
} from '../src/browserTools.ts';
import {
  CONVERSION_LOGS_STORAGE_KEY,
  type CultivationTelemetryReportSnapshot,
  type FileConversionLogEntry,
  MAX_CONVERSION_LOGS,
  clearConversionLogs,
  formatReportDistance,
  formatReportDuration,
  generateTelemetryAndLogsPdfBytes,
  loadConversionLogs,
  recordConversionLog,
  summarizeConversionLogs,
} from '../src/sessionReport.ts';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function makeSampleTelemetry(overrides: Partial<CultivationTelemetryReportSnapshot> = {}): CultivationTelemetryReportSnapshot {
  return {
    sourceMode: 'live',
    capturedAtMs: 1_760_000_000_000,
    callsign: 'Azure Dragon',
    level: 8,
    maxLevel: 12,
    stageTitle: 'Half-Human Sage',
    realmName: 'Dou Huang Realm',
    magicTitle: 'Celestial Lotus Arts',
    xp: 6420,
    nextLevelXp: 8200,
    xpProgressPct: 72,
    visitedCount: 7,
    totalLandmarks: 12,
    score: 18450,
    bestScore: 21000,
    biome: 'mountain',
    zoneName: 'Cloudspire Ridge',
    weatherLabel: 'Lightning Gale',
    difficultyTier: 'Elder Trial',
    altitudeMeters: 1480,
    highestAltitudeMeters: 1725,
    distanceMeters: 14820,
    timePlayedSeconds: 3945,
    hp: 210,
    maxHp: 240,
    qi: 180,
    maxQi: 200,
    checkpointName: 'T7 Cloudspire Shrine',
    cultivationMult: 1.85,
    activeBuffName: 'Jade Dew Elixir',
    permanentResonancePct: 25,
    discoveredMaterialsCount: 6,
    totalMaterialsCount: 10,
    rareMaterialCount: 14,
    beastsDefeated: 29,
    ghostsDefeated: 11,
    bestCombo: 18,
    crashesSurvived: 3,
    soulArchivesUnlocked: 4,
    soulArchivesTotal: 8,
    soulEchoVictories: 5,
    soulEchoRosterCount: 9,
    combatSummary: {
      totalDealt: 12450,
      totalReceived: 1820,
      hitsDealt: 164,
      hitsReceived: 23,
    },
    humanity: {
      humanityPercent: 64,
      posturePercent: 72,
      visagePercent: 60,
      shedPercent: 68,
      peakMasteryPercent: 58,
      speedGainPercent: 24,
      staminaGainPercent: 30,
      phaseLabel: 'Semi-Human Ascendant',
      traitUnlocked: 'Lotus Cloud Step & Dou Qi Projection',
    },
    milestones: [
      {
        id: 'ms-1',
        kind: 'evolution',
        title: 'Upright Naga Awakening',
        detail: 'Shed serpent lower coils into celestial sage form.',
        level: 8,
        altitudeMeters: 1420,
        elapsedSeconds: 2800,
        recordedAt: 1_759_998_000_000,
      },
      {
        id: 'ms-2',
        kind: 'peak',
        title: 'Conquered Cloudspire Shrine',
        detail: 'Claimed lightning essence atop Peak T7.',
        level: 8,
        altitudeMeters: 1725,
        elapsedSeconds: 3710,
        recordedAt: 1_759_999_200_000,
      },
    ],
    recentDrops: [
      {
        title: 'Nether Rift Purge',
        difficulty: 'Heroic',
        elixirName: 'Jade Dew Elixir',
        multiplier: 1.65,
        materialsSummary: '2x Starlight Quartz, 1x Nether Core',
      },
    ],
    ...overrides,
  };
}

describe('Session Telemetry & Conversion Report PDF Suite', () => {
  it('registers chrome://session-report route and sanitizes WinAnsi symbols', () => {
    assert.equal(isBrowserToolsUrl('chrome://session-report'), true);
    assert.equal(isBrowserToolsUrl('serpent://session-report'), true);
    assert.equal(parseToolsRoute('chrome://session-report'), 'report');
    assert.equal(getToolsRouteForId('report'), 'chrome://session-report');

    const browserSource = readFileSync(new URL('../src/browser.ts', import.meta.url), 'utf8');
    assert.match(browserSource, /chrome:\\\/\\\/session-report|chrome:\/\/session-report/);

    assert.equal(
      normalizeWinAnsiText('Peak ✓ · Stage 1 → 2 × 1.5'),
      'Peak OK · Stage 1 -> 2 x 1.5',
    );
  });

  it('persists, caps, summarizes, and clears file conversion logs cleanly', () => {
    const storage = createMemoryStorage();
    assert.deepEqual(loadConversionLogs(storage), []);

    recordConversionLog(
      {
        suite: 'image',
        operation: 'Image Convert',
        sourceName: 'banner.png',
        targetFormat: 'webp',
        inputBytes: 4000,
        outputBytes: 1500,
        itemCount: 1,
        status: 'success',
        detail: '1280x720 -> webp',
      },
      storage,
    );
    recordConversionLog(
      {
        suite: 'zip',
        operation: 'ZIP Batch Extract',
        sourceName: 'archive.zip',
        targetFormat: 'zip',
        inputBytes: 2000,
        outputBytes: 0,
        itemCount: 3,
        status: 'error',
        detail: 'Corrupt CRC',
      },
      storage,
    );

    const logs = loadConversionLogs(storage);
    assert.equal(logs.length, 2);
    assert.equal(logs[0].targetFormat, 'ZIP');
    assert.equal(logs[0].status, 'error');
    assert.equal(logs[1].targetFormat, 'WEBP');

    const summary = summarizeConversionLogs(logs);
    assert.equal(summary.totalOps, 2);
    assert.equal(summary.successCount, 1);
    assert.equal(summary.errorCount, 1);
    assert.equal(summary.totalItemsProcessed, 4);
    assert.equal(summary.totalInputBytes, 6000);
    assert.equal(summary.totalOutputBytes, 1500);
    assert.equal(summary.netDeltaBytes, -4500);
    assert.equal(summary.successRatePct, 50);

    // Verify MAX_CONVERSION_LOGS cap
    for (let i = 0; i < MAX_CONVERSION_LOGS + 10; i++) {
      recordConversionLog(
        {
          suite: 'converter',
          operation: 'Batch Convert',
          sourceName: `item-${i}.txt`,
          targetFormat: 'PDF',
          inputBytes: 100,
          outputBytes: 250,
          itemCount: 1,
          status: 'success',
          detail: 'OK',
        },
        storage,
      );
    }
    assert.equal(loadConversionLogs(storage).length, MAX_CONVERSION_LOGS);
    assert.ok(storage.getItem(CONVERSION_LOGS_STORAGE_KEY));

    assert.deepEqual(clearConversionLogs(storage), []);
    assert.deepEqual(loadConversionLogs(storage), []);
  });

  it('formats report durations and distances accurately', () => {
    assert.equal(formatReportDuration(65), '01:05');
    assert.equal(formatReportDuration(3661), '1h 01m 01s');
    assert.equal(formatReportDistance(420), '420 m');
    assert.equal(formatReportDistance(2450), '2.45 km');
  });

  it('generates a multi-page styled PDF report via pdf-lib with telemetry and conversion audit logs', async () => {
    const telemetry = makeSampleTelemetry();
    const logs: FileConversionLogEntry[] = Array.from({ length: 34 }, (_, idx) => ({
      id: `log-${idx}`,
      timestampMs: 1_760_000_000_000 - idx * 30_000,
      suite: idx % 3 === 0 ? 'image' : idx % 3 === 1 ? 'zip' : 'pdf-tools',
      operation: idx % 2 === 0 ? 'Batch Convert' : 'ZIP Extract',
      sourceName: `expedition-scroll-${idx + 1}.docx`,
      targetFormat: idx % 2 === 0 ? 'PDF' : 'ZIP',
      inputBytes: 12000 + idx * 512,
      outputBytes: 6400 + idx * 256,
      itemCount: 1 + (idx % 4),
      status: idx === 5 ? 'error' : 'success',
      detail: idx === 5 ? 'Unsupported encryption header' : 'Verified OK',
    }));

    const pdfBytes = await generateTelemetryAndLogsPdfBytes(telemetry, logs, {
      reportTitle: 'Serpent Peaks — Grand Audit ✓',
      callsign: 'Azure Dragon',
      pageSize: 'a4',
    });

    assert.ok(pdfBytes.byteLength > 2500);
    const pdfDoc = await PDFDocument.load(pdfBytes);
    assert.ok(pdfDoc.getPageCount() >= 2, 'Expected 34 logs + telemetry to paginate across >= 2 pages');
    assert.equal(pdfDoc.getAuthor(), 'Azure Dragon');
    const p0 = pdfDoc.getPage(0).getSize();
    assert.ok(Math.abs(p0.width - 595.28) < 1);
  });

  it('generates valid US Letter PDF even when milestones, drops, and conversion logs are empty', async () => {
    const emptyTelemetry = makeSampleTelemetry({
      milestones: [],
      recentDrops: [],
    });
    const pdfBytes = await generateTelemetryAndLogsPdfBytes(emptyTelemetry, [], {
      pageSize: 'letter',
      includeCultivation: true,
      includeMilestones: true,
      includeConversionLogs: true,
    });

    const pdfDoc = await PDFDocument.load(pdfBytes);
    assert.equal(pdfDoc.getPageCount(), 1);
    const size = pdfDoc.getPage(0).getSize();
    assert.equal(size.width, 612);
    assert.equal(size.height, 792);
  });
});
