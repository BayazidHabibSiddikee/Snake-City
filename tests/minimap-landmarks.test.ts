import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  hasNearbyPeakGuardian,
  resolvePortalIconStyle,
  resolveSoulRiftStyle,
  resolveTempleIconStyle,
} from '../src/minimapLandmarks.ts';
import { WORLD_LANDMARKS } from '../src/terrain.ts';

describe('Minimap Landmark & Soul Clan Portal Icons (src/minimapLandmarks.ts)', () => {
  it('detects active Mythic Peak Guardians stationed near Trial Peak temples', () => {
    const landmark = WORLD_LANDMARKS[2];
    assert.equal(
      hasNearbyPeakGuardian(landmark, [
        { x: landmark.x + 10, z: landmark.z - 6, kind: 'wolf' },
      ]),
      false,
    );
    assert.equal(
      hasNearbyPeakGuardian(landmark, [
        { x: landmark.x + 8, z: landmark.z + 6, kind: 'guardian' },
      ]),
      true,
    );
    assert.equal(
      hasNearbyPeakGuardian(landmark, [
        { x: landmark.x + 80, z: landmark.z, kind: 'guardian' },
      ]),
      false,
    );
  });

  it('resolves distinct Peak Guardian Temple icon styles for next, guarded, visited, and Crown peaks', () => {
    const midPeak = WORLD_LANDMARKS[4];
    const crownPeak = WORLD_LANDMARKS[11];

    const nextStyle = resolveTempleIconStyle(midPeak, {
      isNext: true,
      visited: false,
      hasActiveGuardian: true,
    });
    assert.equal(nextStyle.status, 'next');
    assert.equal(nextStyle.hasActiveGuardian, true);
    assert.ok(nextStyle.scale > 1.1);
    assert.ok(nextStyle.haloColor);

    const guardedStyle = resolveTempleIconStyle(midPeak, {
      isNext: false,
      visited: false,
      hasActiveGuardian: true,
    });
    assert.equal(guardedStyle.status, 'guarded');
    assert.equal(guardedStyle.hasActiveGuardian, true);
    assert.ok(guardedStyle.haloColor);

    const visitedStyle = resolveTempleIconStyle(midPeak, {
      isNext: false,
      visited: true,
      hasActiveGuardian: false,
    });
    assert.equal(visitedStyle.status, 'visited');
    assert.equal(visitedStyle.roofFill, '#3de095');

    const crownStyle = resolveTempleIconStyle(crownPeak, {
      isNext: true,
      visited: false,
      hasActiveGuardian: false,
    });
    assert.equal(crownStyle.isCrownSummit, true);
    assert.ok(crownStyle.scale > nextStyle.scale);
  });

  it('distinguishes dimensional portals, rank-sealed portals, and Soul-Clan-guarded/locked portals', () => {
    const openA = resolvePortalIconStyle({
      x: 10,
      z: 20,
      variant: 'A',
      unlocked: true,
      phase: 'open',
      soulGuarded: false,
      soulLocked: false,
    });
    assert.equal(openA.isOpen, true);
    assert.equal(openA.vortexCore, '#2de3ff');
    assert.equal(openA.isSoulGuarded, false);

    const guardedB = resolvePortalIconStyle({
      x: 30,
      z: -20,
      variant: 'B',
      unlocked: true,
      phase: 'sealed',
      soulGuarded: true,
      soulLocked: false,
    });
    assert.equal(guardedB.isSoulGuarded, true);
    assert.equal(guardedB.isSoulLocked, false);
    assert.equal(guardedB.archStroke, '#c084fc');
    assert.ok(guardedB.crestColor);

    const lockedPortal = resolvePortalIconStyle({
      x: 30,
      z: -20,
      variant: 'A',
      unlocked: true,
      phase: 'open',
      soulGuarded: true,
      soulLocked: true,
    });
    assert.equal(lockedPortal.isSoulLocked, true);
    assert.equal(lockedPortal.archStroke, '#fb7185');

    const rankSealed = resolvePortalIconStyle({
      x: 50,
      z: 50,
      variant: 'A',
      unlocked: false,
      phase: 'sealed',
      soulGuarded: false,
      soulLocked: false,
    });
    assert.equal(rankSealed.isUnlocked, false);
    assert.equal(rankSealed.archStroke, '#64748b');
  });

  it('resolves distinct 4-point and 6-point Soul Clan abyssal portal rift styles', () => {
    const regularRift = resolveSoulRiftStyle(false);
    assert.equal(regularRift.points, 4);
    assert.equal(regularRift.isBoss, false);

    const bossRift = resolveSoulRiftStyle(true);
    assert.equal(bossRift.points, 6);
    assert.equal(bossRift.isBoss, true);
    assert.ok(bossRift.baseRadius > regularRift.baseRadius);
  });
});
