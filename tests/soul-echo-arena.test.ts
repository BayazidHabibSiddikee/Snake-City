import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ANCESTRAL_SOUL_ECHO_RUNS,
  MAX_RECORDED_PLAYER_GHOST_RUNS,
  SOUL_ECHO_ARENA_RADIUS,
  SOUL_ECHO_RUNS_STORAGE_KEY,
  applyDamageToSoulEcho,
  computeSoulEchoArenaStats,
  createGhostRunSnapshot,
  createSoulEchoArenaState,
  deriveGhostCombatStyle,
  findSoulEchoArenaSpot,
  loadSoulEchoRuns,
  mapSoulEchoAiModeToBeastState,
  mergeWithAncestralEchoes,
  normalizeGhostWaypoints,
  recordSoulEchoVictory,
  resolveNetherArenaArtifactRarity,
  saveSoulEchoRun,
  stepSoulEchoArena,
} from '../src/soulEchoArena.ts';
import {
  LOOT_RARITY_META,
  PortalLootManager,
  RARE_MATERIALS_CATALOG,
  rollNetherArtifactLoot,
  rollPortalMissionLoot,
} from '../src/loot.ts';
import { isDeepWater, isInWorldBounds, terrainHeightAt } from '../src/terrain.ts';
import { WATER_LEVEL } from '../src/types.ts';

describe('Spectral Soul Echo Arena & Nether Artifacts', () => {
  it('normalizes recorded ghost waypoints, derives combat styles, and merges runs cleanly with ancestral baselines', () => {
    const emptyFallback = normalizeGhostWaypoints([]);
    assert.ok(emptyFallback.length >= 12);

    const rawTrail = Array.from({ length: 24 }, (_, idx) => ({
      x: 120 + Math.cos((idx / 24) * Math.PI * 2) * 80,
      z: -60 + Math.sin((idx / 24) * Math.PI * 2) * 80,
      heading: (idx / 24) * Math.PI * 2,
      boost: idx % 3 === 0,
    }));
    const normalized = normalizeGhostWaypoints(rawTrail, SOUL_ECHO_ARENA_RADIUS - 7);
    assert.ok(normalized.length >= 8 && normalized.length <= 24);
    for (const pt of normalized) {
      assert.ok(Math.hypot(pt.dx, pt.dz) <= SOUL_ECHO_ARENA_RADIUS - 6.9);
    }

    assert.equal(deriveGhostCombatStyle({ level: 2, maxCombo: 2, ghostsDefeated: 1, speedPreset: 'classic' }), 'agile');
    assert.equal(deriveGhostCombatStyle({ level: 5, maxCombo: 4, ghostsDefeated: 2, speedPreset: 'classic' }), 'tempest');
    assert.equal(deriveGhostCombatStyle({ level: 8, maxCombo: 3, ghostsDefeated: 4, speedPreset: 'turbo' }), 'sovereign');
    assert.equal(deriveGhostCombatStyle({ level: 11, maxCombo: 6, ghostsDefeated: 12, speedPreset: 'classic' }), 'abyssal');

    const manyRuns = Array.from({ length: MAX_RECORDED_PLAYER_GHOST_RUNS + 4 }, (_, idx) => {
      const snap = createGhostRunSnapshot({
        id: `player-run-${idx}`,
        title: `Ascension Run #${idx}`,
        level: (idx % 12) + 1,
        stageTitle: 'Spirit Viper',
        realmName: 'Dou Shi',
        score: 900 + idx * 150,
        biome: 'mountain',
        weather: 'mist',
        speedPreset: 'classic',
        durationSec: 120 + idx * 10,
        maxCombo: 4,
        beastsDefeated: 5,
        ghostsDefeated: 3,
        altitudeMeters: 220,
        primaryColorHex: 0x38bdf8,
        snakeLength: 18,
        trailSamples: rawTrail,
        originLabel: 'Player Expedition',
      });
      return { ...snap, recordedAt: 1700001000000 + idx * 1000 };
    });

    const merged = mergeWithAncestralEchoes(manyRuns);
    const playerCount = merged.filter((r) => !r.isAncestralBaseline).length;
    const ancestralCount = merged.filter((r) => Boolean(r.isAncestralBaseline)).length;
    assert.equal(playerCount, MAX_RECORDED_PLAYER_GHOST_RUNS);
    assert.equal(ancestralCount, ANCESTRAL_SOUL_ECHO_RUNS.length);
    assert.equal(merged[0].id, `player-run-${MAX_RECORDED_PLAYER_GHOST_RUNS + 3}`);
  });

  it('persists inscribed runs and victory records cleanly when localStorage is available', () => {
    const store = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window: unknown }).window = {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, val: string) => {
          store.set(key, val);
        },
      },
    };

    try {
      const run = createGhostRunSnapshot({
        id: 'echo-custom-trial',
        title: 'Peak Breakthrough Echo',
        level: 6,
        stageTitle: 'Abyssal Frost Wyrm',
        realmName: 'Da Dou Shi',
        score: 3600,
        biome: 'mountain',
        weather: 'storm',
        speedPreset: 'classic',
        durationSec: 210,
        maxCombo: 5,
        beastsDefeated: 9,
        ghostsDefeated: 4,
        altitudeMeters: 310,
        primaryColorHex: 0x22d3ee,
        snakeLength: 22,
        trailSamples: [],
        originLabel: 'Recorded Breakthrough',
      });

      const saved = saveSoulEchoRun(run, loadSoulEchoRuns());
      assert.ok(store.has(SOUL_ECHO_RUNS_STORAGE_KEY));
      assert.ok(saved.some((r) => r.id === 'echo-custom-trial'));

      const afterVictory = recordSoulEchoVictory(saved, 'echo-custom-trial', 27.44);
      const updated = afterVictory.find((r) => r.id === 'echo-custom-trial');
      assert.ok(updated);
      assert.equal(updated.defeatedCount, 1);
      assert.equal(updated.bestClearTimeSec, 27.4);

      const reloaded = loadSoulEchoRuns();
      const persisted = reloaded.find((r) => r.id === 'echo-custom-trial');
      assert.equal(persisted?.defeatedCount, 1);
      assert.equal(persisted?.bestClearTimeSec, 27.4);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window: unknown }).window = prevWindow;
      }
    }
  });

  it('scales arena opponent stats, selects dry arena terrain, and executes duel transitions + counter-clash staggers', () => {
    const lowGhost = ANCESTRAL_SOUL_ECHO_RUNS[0];
    const highGhost = ANCESTRAL_SOUL_ECHO_RUNS[2];

    const lowStats = computeSoulEchoArenaStats(lowGhost, 3, 'classic');
    const highStats = computeSoulEchoArenaStats(highGhost, 10, 'turbo');
    assert.ok(highStats.maxHp > lowStats.maxHp);
    assert.ok(highStats.xpReward > lowStats.xpReward);
    assert.equal(lowStats.minDropRarity, 'rare');
    assert.equal(highStats.minDropRarity, 'mythic');

    assert.equal(resolveNetherArenaArtifactRarity(lowGhost, 2, 42), 'rare');
    assert.equal(resolveNetherArenaArtifactRarity(lowGhost, 7, 42), 'epic');
    assert.equal(resolveNetherArenaArtifactRarity(highGhost, 5, 40), 'mythic');

    const spot = findSoulEchoArenaSpot('mountain');
    assert.equal(isInWorldBounds(spot.x, spot.z), true);
    assert.equal(isDeepWater(spot.x, spot.z, 'mountain'), false);
    assert.ok(terrainHeightAt(spot.x, spot.z, 'mountain') > WATER_LEVEL + 1.0);

    const getGroundY = (x: number, z: number) => terrainHeightAt(x, z, 'mountain');
    const arena = createSoulEchoArenaState(lowGhost, spot.x, spot.z, 4, 'classic', getGroundY);
    assert.equal(arena.phase, 'intro');
    assert.equal(arena.opponent.trail.length, 14);

    // Step past intro duration -> transitions to fighting
    let started = false;
    for (let i = 0; i < 20; i++) {
      const res = stepSoulEchoArena(
        arena,
        0.1,
        { x: spot.x, y: getGroundY(spot.x, spot.z), z: spot.z + 14, heading: Math.PI },
        getGroundY,
      );
      if (res.events.some((e) => e.type === 'battle_started')) started = true;
    }
    assert.equal(started, true);
    assert.equal(arena.phase, 'fighting');

    // Out-of-bounds player gets clamped neatly back within spectral perimeter
    const clampRes = stepSoulEchoArena(
      arena,
      0.05,
      { x: spot.x + SOUL_ECHO_ARENA_RADIUS + 8, y: 10, z: spot.z, heading: 0 },
      getGroundY,
    );
    assert.ok(clampRes.clampedPlayerPos);
    assert.ok(
      Math.hypot(clampRes.clampedPlayerPos.x - spot.x, clampRes.clampedPlayerPos.z - spot.z) <=
        SOUL_ECHO_ARENA_RADIUS - 1.0,
    );

    // Step forward until windup or attack event occurs
    let sawWindup = false;
    let sawAttack = false;
    for (let i = 0; i < 60; i++) {
      const stepRes = stepSoulEchoArena(
        arena,
        0.1,
        { x: spot.x, y: getGroundY(spot.x, spot.z), z: spot.z + 10, heading: Math.PI },
        getGroundY,
      );
      if (stepRes.events.some((e) => e.type === 'opponent_windup')) sawWindup = true;
      if (
        stepRes.events.some(
          (e) => e.type === 'fire_volley' || e.type === 'shockwave_pulse' || e.type === 'lunge_start',
        )
      ) {
        sawAttack = true;
      }
    }
    assert.equal(sawWindup, true);
    assert.equal(sawAttack, true);

    // Counter-clash during windup triggers stagger
    arena.opponent.aiMode = 'windup';
    assert.equal(mapSoulEchoAiModeToBeastState(arena.opponent.aiMode), 'windup');
    const clash = applyDamageToSoulEcho(arena, 85, {
      isCounterClash: true,
      pushX: 1,
      pushZ: 0,
      pushForce: 10,
    });
    assert.equal(clash.triggeredStagger, true);
    assert.equal(clash.defeated, false);
    assert.equal(arena.opponent.aiMode, 'stagger');
    assert.equal(mapSoulEchoAiModeToBeastState(arena.opponent.aiMode), 'stagger');

    // Lethal strike switches phase to victory
    const lethal = applyDamageToSoulEcho(arena, arena.opponent.hp + 50);
    assert.equal(lethal.defeated, true);
    assert.equal(arena.phase, 'victory');
  });

  it('awards Nether Arena artifacts exclusively from Nether Echo victories and excludes them from portal mission pools', () => {
    const netherIds = new Set(
      RARE_MATERIALS_CATALOG.filter((m) => m.source === 'nether_arena').map((m) => m.id),
    );
    assert.deepEqual(
      Array.from(netherIds).sort(),
      ['abyssal_echo_talisman', 'netherveil_soul_prism', 'sovereign_nether_crown'],
    );

    const portalDrop = rollPortalMissionLoot(
      { id: 'm-portal', title: 'Relay Spire Trial', floorNumber: 5 },
      { speedPreset: 'turbo', weather: 'blizzard', level: 10 },
      [],
      () => 0.5,
    );
    for (const mat of portalDrop.materials) {
      assert.equal(netherIds.has(mat.materialId), false);
    }

    const drop = rollNetherArtifactLoot(
      {
        echoId: 'ancestral-void-emperor',
        echoTitle: 'Echo of Nether-Void Dou Di',
        echoLevel: 11,
        minRarity: 'mythic',
        playerLevel: 9,
        speedPreset: 'classic',
        weather: 'storm',
        clearTimeSec: 22,
      },
      [],
      () => 0.1,
    );

    assert.ok(drop.materials.length >= 1);
    assert.equal(drop.materials[0].materialId, 'sovereign_nether_crown');
    assert.equal(drop.highestRarity, 'mythic');
    assert.ok(LOOT_RARITY_META[drop.highestRarity].rank >= LOOT_RARITY_META.mythic.rank);
    assert.equal(drop.multiplierReward.name, 'Nether Echo Resonance');
    assert.ok(drop.multiplierReward.multiplier >= 1.6);

    const mgr = new PortalLootManager();
    const claimed = mgr.claimNetherArtifactDrop(
      {
        echoId: 'ancestral-wraith-fang',
        echoTitle: 'Echo of Wraith-Fang Initiate',
        echoLevel: 3,
        minRarity: 'rare',
        playerLevel: 4,
        clearTimeSec: 34,
      },
      () => 0.0,
    );
    assert.ok(claimed.materials.some((m) => netherIds.has(m.materialId)));
    assert.ok(mgr.getPermanentResonancePct() >= 3);
    assert.equal(mgr.getActiveBuff()?.name, 'Nether Echo Resonance');
    assert.equal(mgr.getState().recentDrops[0]?.id, claimed.id);
  });
});
