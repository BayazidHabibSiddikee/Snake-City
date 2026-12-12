import {
  MAX_EVOLUTION_LEVEL,
  computeHumanityMetrics,
  getCultivationDifficulty,
  getMagicTierForLevel,
  getNextStage,
  getStageForLevel,
  loadJourneyProgress,
} from './evolution';
import { loadBestScore } from './formations';
import { PortalLootManager, RARE_MATERIALS_CATALOG } from './loot';
import type { CultivationTelemetryReportSnapshot } from './sessionReport';
import { SOUL_ARCHIVE_CATALOG, loadSoulArchiveRecords } from './sentries';
import { loadSoulEchoRuns } from './soulEchoArena';
import { WORLD_LANDMARKS } from './terrain';

export function collectPersistedCultivationTelemetry(
  callsign = 'Jade Cultivator',
): CultivationTelemetryReportSnapshot {
  const journey = loadJourneyProgress();
  const stage = getStageForLevel(journey.level);
  const magic = getMagicTierForLevel(journey.level);
  const nextStage = getNextStage(journey.level);
  const diff = getCultivationDifficulty(journey.level);
  const humanity = computeHumanityMetrics(
    journey.level,
    journey.visitedLandmarkIds.length,
    WORLD_LANDMARKS.length,
  );
  const lootMgr = new PortalLootManager();
  const lootState = lootMgr.getState();
  const activeBuff = lootMgr.getActiveBuff();
  const archiveRecords = loadSoulArchiveRecords();
  const archiveUnlocked = SOUL_ARCHIVE_CATALOG.reduce(
    (acc, def) => acc + (archiveRecords[def.id]?.unlocked ? 1 : 0),
    0,
  );
  const echoRuns = loadSoulEchoRuns();
  const echoVictories = echoRuns.reduce((sum, r) => sum + (r.defeatedCount || 0), 0);
  const bestScore = loadBestScore();

  const floorXp = stage.xpRequired;
  const nextXp = nextStage ? nextStage.xpRequired : stage.xpRequired;
  const span = Math.max(1, nextXp - floorXp);
  const xpProgressPct = nextStage
    ? Math.max(0, Math.min(100, Math.round(((journey.xp - floorXp) / span) * 100)))
    : 100;

  const checkpointLm = journey.lastCheckpointId
    ? WORLD_LANDMARKS.find((l) => l.id === journey.lastCheckpointId)
    : null;

  return {
    sourceMode: 'saved',
    capturedAtMs: Date.now(),
    callsign: callsign.trim() || 'Jade Cultivator',
    level: journey.level,
    maxLevel: MAX_EVOLUTION_LEVEL,
    stageTitle: stage.title,
    realmName: magic.realmName,
    magicTitle: magic.magicTitle,
    xp: journey.xp,
    nextLevelXp: nextXp,
    xpProgressPct,
    visitedCount: journey.visitedLandmarkIds.length,
    totalLandmarks: WORLD_LANDMARKS.length,
    score: bestScore,
    bestScore,
    biome: 'mountain',
    zoneName: checkpointLm ? checkpointLm.name : 'Jade Mist Valley',
    weatherLabel: 'Clear Skies',
    difficultyTier: diff.tierLabel,
    altitudeMeters: journey.stats.highestAltitudeMeters,
    highestAltitudeMeters: journey.stats.highestAltitudeMeters,
    distanceMeters: journey.stats.distanceMeters,
    timePlayedSeconds: journey.stats.timePlayedSeconds,
    hp: magic.maxHp,
    maxHp: magic.maxHp,
    qi: magic.maxQi,
    maxQi: magic.maxQi,
    checkpointName: checkpointLm ? `T${checkpointLm.tier} ${checkpointLm.name}` : 'Valley Start',
    cultivationMult: lootMgr.getEffectiveCultivationMultiplier(),
    activeBuffName: activeBuff ? activeBuff.name : null,
    permanentResonancePct: lootMgr.getPermanentResonancePct(),
    discoveredMaterialsCount: lootState.discoveredMaterialIds.length,
    totalMaterialsCount: RARE_MATERIALS_CATALOG.length,
    rareMaterialCount: lootMgr.getTotalMaterialCount(),
    beastsDefeated: journey.stats.beastsDefeated,
    ghostsDefeated: journey.stats.ghostsDefeated,
    bestCombo: journey.stats.bestCombo,
    crashesSurvived: journey.stats.crashesSurvived,
    soulArchivesUnlocked: archiveUnlocked,
    soulArchivesTotal: SOUL_ARCHIVE_CATALOG.length,
    soulEchoVictories: echoVictories,
    soulEchoRosterCount: echoRuns.length,
    combatSummary: {
      totalDealt: 0,
      totalReceived: 0,
      hitsDealt: 0,
      hitsReceived: 0,
    },
    humanity,
    milestones: [...journey.milestones],
    recentDrops: lootState.recentDrops.slice(0, 6).map((drop) => ({
      title: drop.missionTitle,
      difficulty: drop.difficulty.label,
      elixirName: drop.multiplierReward.name,
      multiplier: drop.multiplierReward.multiplier,
      materialsSummary: drop.materials.map((m) => `${m.quantity}x ${m.name}`).join(', '),
    })),
  };
}
