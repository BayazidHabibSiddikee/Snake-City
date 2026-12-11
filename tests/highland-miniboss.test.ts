import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ALPINE_HIGHLAND_MIN_ELEVATION,
  HIGHLAND_MINI_BOSS_ARCHETYPES,
  HIGHLAND_MINI_BOSS_PATROL_RADIUS,
  computeMiniBossPatrolHeading,
  computeMiniBossStats,
  findAlpineHighlandSpawnSpot,
  getTargetHighlandMiniBossCount,
  isAlpineHighlandLocation,
  pickHighlandMiniBossArchetype,
  resolveMiniBossArtifactRarity,
} from '../src/highlandMiniBoss.ts';
import {
  LOOT_RARITY_META,
  PortalLootManager,
  RARE_MATERIALS_CATALOG,
  rollMiniBossArtifactLoot,
  rollPortalMissionLoot,
} from '../src/loot.ts';
import { isDeepWater, isInWorldBounds, terrainHeightAt } from '../src/terrain.ts';

describe('Alpine Highland Roaming Mini-Bosses & Rare Cultivation Artifacts', () => {
  it('detects alpine highland territory strictly in mountain biome above minimum elevation and outside origin valley', () => {
    assert.equal(isAlpineHighlandLocation('mountain', 0, 0, 30), false);
    assert.equal(isAlpineHighlandLocation('mountain', 60, 0, 8), false);
    assert.equal(isAlpineHighlandLocation('jungle', 90, 40, 26), false);
    assert.equal(
      isAlpineHighlandLocation('mountain', 85, -40, ALPINE_HIGHLAND_MIN_ELEVATION),
      true,
    );
    assert.equal(getTargetHighlandMiniBossCount('jungle', 8, 'turbo'), 0);
    assert.equal(getTargetHighlandMiniBossCount('mountain', 2, 'classic'), 2);
    assert.equal(getTargetHighlandMiniBossCount('mountain', 6, 'classic'), 3);
    assert.equal(getTargetHighlandMiniBossCount('mountain', 2, 'turbo'), 3);
  });

  it('finds valid dry in-bounds alpine highland spawn coordinates across the mountain continent', () => {
    assert.equal(findAlpineHighlandSpawnSpot('jungle', 0, 0), null);

    let seed = 17;
    const rng = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };

    const spot = findAlpineHighlandSpawnSpot('mountain', 0, -60, {
      minDist: 45,
      maxDist: 160,
      attempts: 90,
      rng,
    });
    assert.ok(spot, 'expected a valid alpine highland spawn spot near mountain peaks');
    assert.equal(isInWorldBounds(spot.x, spot.z), true);
    assert.equal(isDeepWater(spot.x, spot.z, 'mountain'), false);
    assert.ok(spot.elevation >= ALPINE_HIGHLAND_MIN_ELEVATION);
    assert.equal(isAlpineHighlandLocation('mountain', spot.x, spot.z, spot.elevation), true);
  });

  it('scales mini-boss archetypes cleanly above regular beasts and steers ridge patrols uphill', () => {
    const lowArch = pickHighlandMiniBossArchetype(15, 55, 1, () => 0.1);
    assert.equal(lowArch.id, 'frostmane_alpha');

    const highArch = pickHighlandMiniBossArchetype(32, 130, 5, () => 0.2);
    assert.equal(highArch.id, 'stormcrest_roc');

    const stats = computeMiniBossStats(100, 6.0, 150, 1.1, 1.2, 40, highArch);
    assert.ok(stats.maxHp >= 165);
    assert.ok(stats.xpReward >= 350);
    assert.ok(stats.scale > 1.5);
    assert.ok(stats.aggroRadius > 40);

    // Beyond patrol radius returns heading back toward home ridge
    const returnHeading = computeMiniBossPatrolHeading(
      140,
      -50,
      100,
      -50 - HIGHLAND_MINI_BOSS_PATROL_RADIUS - 12,
      0,
      'mountain',
      () => 0.5,
    );
    assert.ok(Math.abs(Math.sin(returnHeading) - (-40 / Math.hypot(-40, -(HIGHLAND_MINI_BOSS_PATROL_RADIUS + 12)))) < 0.05);

    // Near low valley (Glacial Lake direction heading 0) redirects away from low elevation toward higher ridge
    const valleyX = 24;
    const valleyZ = 18;
    const valleyH = terrainHeightAt(valleyX, valleyZ, 'mountain');
    assert.ok(valleyH < ALPINE_HIGHLAND_MIN_ELEVATION);
    const uphillHeading = computeMiniBossPatrolHeading(
      valleyX,
      valleyZ,
      valleyX,
      valleyZ,
      0,
      'mountain',
      () => 0.5,
    );
    assert.notEqual(uphillHeading, 0);
  });

  it('rolls rare-or-better cultivation artifacts for defeated mini-bosses without altering portal mission pools', () => {
    const apex = HIGHLAND_MINI_BOSS_ARCHETYPES[2];
    assert.equal(resolveMiniBossArtifactRarity(apex, 2, 'clear', 'classic'), 'epic');
    assert.equal(resolveMiniBossArtifactRarity(apex, 8, 'blizzard', 'turbo'), 'mythic');

    const drop = rollMiniBossArtifactLoot(
      {
        archetypeId: apex.id,
        miniBossName: apex.name,
        miniBossTitle: apex.title,
        zoneName: 'Grand Glacier Peak',
        minRarity: 'mythic',
        level: 9,
        speedPreset: 'turbo',
        weather: 'blizzard',
        bonusMaterialRolls: apex.bonusMaterialRolls,
      },
      [],
      () => 0.42,
    );

    assert.ok(drop.materials.length >= 1);
    assert.ok(
      LOOT_RARITY_META[drop.highestRarity].rank >= LOOT_RARITY_META.rare.rank,
      'mini-boss artifact drops must be at least rare tier',
    );
    assert.equal(drop.highestRarity, 'mythic');
    assert.ok(drop.multiplierReward.multiplier >= 2.0);
    assert.ok(drop.resonanceBonusPct >= 3);

    // Portal mission drops still exclude miniboss-only signature relics
    const portalDrop = rollPortalMissionLoot(
      { id: 'm1', title: 'Mirror Trial', floorNumber: 5 },
      { speedPreset: 'turbo', weather: 'blizzard', level: 10 },
      [],
      () => 0.5,
    );
    const minibossOnlyIds = new Set(
      RARE_MATERIALS_CATALOG.filter((m) => m.source === 'miniboss').map((m) => m.id),
    );
    for (const mat of portalDrop.materials) {
      assert.equal(minibossOnlyIds.has(mat.materialId), false);
    }

    // PortalLootManager records mini-boss artifact drops into stockpile, discovery resonance, and recentDrops
    const mgr = new PortalLootManager();
    const firstArch = HIGHLAND_MINI_BOSS_ARCHETYPES[0];
    const claimed = mgr.claimMiniBossArtifactDrop(
      {
        archetypeId: firstArch.id,
        miniBossName: firstArch.name,
        miniBossTitle: firstArch.title,
        zoneName: 'High Mountain Pass',
        minRarity: 'rare',
        level: 4,
        speedPreset: 'classic',
        weather: 'clear',
      },
      () => 0.1,
    );
    assert.ok(mgr.getTotalMaterialCount() >= 1);
    assert.ok(mgr.getPermanentResonancePct() >= 3);
    assert.ok(mgr.getActiveBuff() !== null);
    assert.equal(mgr.getState().recentDrops[0]?.id, claimed.id);
  });
});
