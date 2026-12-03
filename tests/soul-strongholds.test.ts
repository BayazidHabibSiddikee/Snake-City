import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SOUL_CLAN_STRONGHOLDS,
  computeStrongholdRadarPing,
  computeStrongholdZoneIntensity,
  getStrongholdMinimapCaption,
  getStrongholdThreatStyle,
  getVisibleSoulStrongholds,
} from '../src/strongholds.ts';
import { isDeepWater, isInWorldBounds, isNearSpawn } from '../src/terrain.ts';

test('SOUL_CLAN_STRONGHOLDS are placed on dry, in-bounds, high-difficulty zones away from origin spawn', () => {
  assert.ok(SOUL_CLAN_STRONGHOLDS.length >= 5, 'expected multiple Soul Clan strongholds across the continent');

  const ids = new Set<string>();
  for (const sh of SOUL_CLAN_STRONGHOLDS) {
    assert.ok(!ids.has(sh.id), `duplicate stronghold id: ${sh.id}`);
    ids.add(sh.id);

    assert.ok(isInWorldBounds(sh.x, sh.z), `${sh.id} must be inside WORLD_PLAY_RADIUS`);
    assert.ok(!isNearSpawn(sh.x, sh.z, 80), `${sh.id} must sit well clear of the starting spawn meadow`);
    assert.equal(isDeepWater(sh.x, sh.z, 'alpine'), false, `${sh.id} must sit on dry alpine terrain`);
    assert.equal(isDeepWater(sh.x, sh.z, 'jungle'), false, `${sh.id} must sit on dry jungle terrain`);
    assert.ok(sh.difficultyTier >= 7 && sh.difficultyTier <= 12, `${sh.id} should represent a high-difficulty zone`);
    assert.ok(sh.dangerRadius > 20 && sh.dangerRadius < sh.revealRange, `${sh.id} dangerRadius must be < revealRange`);
  }
});

test('getVisibleSoulStrongholds hides strongholds when out of range and reveals them strictly within revealRange', () => {
  // At starting origin (0, 0), no Soul Clan stronghold should be within revealRange
  const atOrigin = getVisibleSoulStrongholds(0, 0);
  assert.equal(atOrigin.length, 0, 'origin spawn should not start inside any stronghold revealRange');

  const target = SOUL_CLAN_STRONGHOLDS[0];

  // Just outside revealRange -> hidden
  const justOutside = getVisibleSoulStrongholds(target.x + target.revealRange + 1, target.z, [target]);
  assert.equal(justOutside.length, 0);

  // Exactly at revealRange -> revealed with proximity01 === 0 and inDangerZone === false
  const atEdge = getVisibleSoulStrongholds(target.x + target.revealRange, target.z, [target]);
  assert.equal(atEdge.length, 1);
  assert.equal(atEdge[0].id, target.id);
  assert.ok(Math.abs(atEdge[0].proximity01) < 1e-6);
  assert.equal(atEdge[0].inDangerZone, false);

  // Halfway inside revealRange -> proximity01 === 0.5
  const midway = getVisibleSoulStrongholds(target.x + target.revealRange * 0.5, target.z, [target]);
  assert.equal(midway.length, 1);
  assert.ok(Math.abs(midway[0].proximity01 - 0.5) < 1e-6);
  assert.equal(midway[0].inDangerZone, false);

  // Inside dangerRadius -> inDangerZone flips to true
  const insideDanger = getVisibleSoulStrongholds(target.x + target.dangerRadius - 2, target.z, [target]);
  assert.equal(insideDanger.length, 1);
  assert.equal(insideDanger[0].inDangerZone, true);
  assert.ok(insideDanger[0].proximity01 > midway[0].proximity01);

  // At center -> proximity01 === 1
  const atCenter = getVisibleSoulStrongholds(target.x, target.z, [target]);
  assert.equal(atCenter.length, 1);
  assert.equal(atCenter[0].proximity01, 1);
  assert.equal(atCenter[0].inDangerZone, true);
});

test('getVisibleSoulStrongholds sorts farthest-to-nearest so the closest icon renders on top', () => {
  const custom = [
    {
      ...SOUL_CLAN_STRONGHOLDS[0],
      id: 'near-hold',
      x: 20,
      z: 0,
      revealRange: 120,
      dangerRadius: 30,
    },
    {
      ...SOUL_CLAN_STRONGHOLDS[1],
      id: 'far-hold',
      x: 90,
      z: 0,
      revealRange: 120,
      dangerRadius: 30,
    },
  ];

  const visible = getVisibleSoulStrongholds(0, 0, custom);
  assert.equal(visible.length, 2);
  assert.equal(visible[0].id, 'far-hold');
  assert.equal(visible[1].id, 'near-hold');
});

test('getStrongholdThreatStyle and getStrongholdMinimapCaption escalate cleanly by threat level and danger zone', () => {
  const high = getStrongholdThreatStyle('high');
  const extreme = getStrongholdThreatStyle('extreme');
  const tribulation = getStrongholdThreatStyle('tribulation');

  assert.equal(high.chevronCount, 1);
  assert.equal(extreme.chevronCount, 2);
  assert.equal(tribulation.chevronCount, 3);
  assert.ok(high.iconScale < extreme.iconScale && extreme.iconScale < tribulation.iconScale);
  assert.notEqual(high.rimStroke, tribulation.rimStroke);

  const noneCap = getStrongholdMinimapCaption([]);
  assert.equal(noneCap.severity, 'none');
  assert.equal(noneCap.text, 'CONTINENT RADAR');

  const sh = SOUL_CLAN_STRONGHOLDS[4]; // Tier 11 tribulation
  const nearbyMarkers = getVisibleSoulStrongholds(sh.x + 80, sh.z, [sh]);
  const nearCap = getStrongholdMinimapCaption(nearbyMarkers);
  assert.equal(nearCap.severity, 'nearby');
  assert.match(nearCap.text, /80m/);

  const dangerMarkers = getVisibleSoulStrongholds(sh.x + 10, sh.z, [sh]);
  const dangerCap = getStrongholdMinimapCaption(dangerMarkers);
  assert.equal(dangerCap.severity, 'danger');
  assert.match(dangerCap.text, /T11/);
});

test('computeStrongholdRadarPing emits rhythmic pulses that intensify monotonically toward the stronghold center', () => {
  const sh = SOUL_CLAN_STRONGHOLDS[4]; // Tier 11 tribulation, dangerRadius=48, revealRange=165

  // Outside revealRange -> inactive
  const outside = computeStrongholdRadarPing(
    {
      distance: sh.revealRange + 12,
      dangerRadius: sh.dangerRadius,
      revealRange: sh.revealRange,
      threatLevel: sh.threatLevel,
      inDangerZone: false,
    },
    1.25,
  );
  assert.equal(outside.active, false);
  assert.equal(outside.waves.length, 0);
  assert.equal(outside.intensity01, 0);

  // Outer zone -> moderate single/double rhythmic ping
  const outer = computeStrongholdRadarPing(
    {
      distance: sh.revealRange - 10,
      dangerRadius: sh.dangerRadius,
      revealRange: sh.revealRange,
      threatLevel: sh.threatLevel,
      inDangerZone: false,
    },
    2.0,
  );
  // Danger perimeter -> stronger ping with faster cadence
  const perimeter = computeStrongholdRadarPing(
    {
      distance: sh.dangerRadius,
      dangerRadius: sh.dangerRadius,
      revealRange: sh.revealRange,
      threatLevel: sh.threatLevel,
      inDangerZone: true,
    },
    2.0,
  );
  // Near stronghold center -> peak cadence, 3 concentric waves, strongest rim warning glow
  const core = computeStrongholdRadarPing(
    {
      distance: 4,
      dangerRadius: sh.dangerRadius,
      revealRange: sh.revealRange,
      threatLevel: sh.threatLevel,
      inDangerZone: true,
    },
    2.0,
  );

  assert.equal(outer.active, true);
  assert.equal(perimeter.active, true);
  assert.equal(core.active, true);

  assert.ok(outer.intensity01 < perimeter.intensity01 && perimeter.intensity01 < core.intensity01);
  assert.ok(outer.cadenceHz < perimeter.cadenceHz && perimeter.cadenceHz < core.cadenceHz);
  assert.ok(outer.maxRadiusMult < perimeter.maxRadiusMult && perimeter.maxRadiusMult < core.maxRadiusMult);
  assert.ok(core.waveCount >= perimeter.waveCount && perimeter.waveCount >= outer.waveCount);
  assert.equal(core.waveCount, 3);
  assert.ok(core.rimPulseAlpha > outer.rimPulseAlpha);

  // Verify wave progression advances rhythmically over time
  const t0 = computeStrongholdRadarPing(
    {
      distance: 10,
      dangerRadius: sh.dangerRadius,
      revealRange: sh.revealRange,
      threatLevel: sh.threatLevel,
      inDangerZone: true,
    },
    0.02,
  );
  const tMid = computeStrongholdRadarPing(
    {
      distance: 10,
      dangerRadius: sh.dangerRadius,
      revealRange: sh.revealRange,
      threatLevel: sh.threatLevel,
      inDangerZone: true,
    },
    0.22,
  );
  assert.ok(t0.beatFlash01 > tMid.beatFlash01, 'beat flash should peak right on ping emission and decay');
  assert.ok(
    computeStrongholdZoneIntensity(10, 40, 140, 'tribulation') >=
      computeStrongholdZoneIntensity(10, 40, 140, 'high'),
  );
});
