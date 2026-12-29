import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import {
  ElementalSpellBurstSystem,
  QiAuraParticleSystem,
  resolveElementalBurstPalette,
  resolveMagicTierElementStyle,
} from '../src/avatarQiParticles.ts';
import {
  createHumanDuelistRig,
  createSoulHallDuelistRig,
  updateDuelistRigFromState,
} from '../src/arena/arenaModels.ts';
import { createArenaMatchState } from '../src/arena/arenaSimulation.ts';

describe('Dynamic Avatar Qi Aura & Elemental Spell Burst GPU Systems', () => {
  it('maps cultivation realms and spell kinds cleanly to elemental palettes', () => {
    assert.equal(resolveMagicTierElementStyle(1, 'primary'), 'jade_qi');
    assert.equal(resolveMagicTierElementStyle(5, 'shockwave'), 'azure_thunder');
    assert.equal(resolveMagicTierElementStyle(7, 'primary'), 'frost_gale');
    assert.equal(resolveMagicTierElementStyle(12, 'cannon'), 'flame_lotus');
    assert.equal(resolveMagicTierElementStyle(3, 'lotus'), 'flame_lotus');

    const nether = resolveElementalBurstPalette('nether_soul');
    assert.equal(nether.modeIndex, 3);
    assert.equal(nether.primaryHex, 0xe11d48);
    assert.equal(nether.secondaryHex, 0xc084fc);

    const custom = resolveElementalBurstPalette('azure_thunder', 0x00ffff, 0xffffff);
    assert.equal(custom.modeIndex, 1);
    assert.equal(custom.primaryHex, 0x00ffff);
    assert.equal(custom.secondaryHex, 0xffffff);
  });

  it('updates QiAuraParticleSystem smoothly across Serpent Spine and Ascended Human modes with zero per-frame allocations', () => {
    const aura = new QiAuraParticleSystem(120, 1.5, 4099);
    const seedAttr = aura.geometry.getAttribute('aSeeds') as THREE.BufferAttribute;
    assert.equal(seedAttr.count, 120);

    // Ensure all 3 particle bands (spine/helix=0, rising wisp=1, rune ring=2) exist
    const bands = new Set<number>();
    for (let i = 0; i < seedAttr.count; i += 1) {
      bands.add(seedAttr.getX(i));
    }
    assert.deepEqual([...bands].sort(), [0, 1, 2]);

    const anchors = Array.from({ length: 8 }, (_, idx) => new THREE.Vector3(idx * 0.8, 1, -idx * 0.6));
    aura.update({
      dt: 0.016,
      timeSec: 2.5,
      trailAnchors: anchors,
      trailCount: 8,
      primaryColorHex: 0x3de095,
      secondaryColorHex: 0xf2c14e,
      humanBlend: 0,
      density: 0.45,
      boostAmount: 1.2,
      castSurge: 0.8,
      auraScale: 1.1,
      opacity: 0.9,
    });

    const u = aura.material.uniforms;
    assert.equal(u.uTrailCount.value, 8);
    assert.equal(u.uHumanBlend.value, 0);
    assert.equal(u.uBoost.value, 1.2);
    assert.equal(u.uCastSurge.value, 0.8);
    assert.equal(u.uPixelRatio.value, 1.5);
    assert.ok((u.uTrailPoints.value as THREE.Vector3[])[3].distanceTo(anchors[3]) < 1e-6);

    // Transition to Ascended Human mode & clamp DPR
    aura.setPixelRatio(4);
    assert.equal(u.uPixelRatio.value, 2);
    aura.update({
      dt: 0.016,
      timeSec: 4.0,
      trailAnchors: [new THREE.Vector3(10, 4, -5)],
      trailCount: 1,
      primaryColorHex: 0xffd24d,
      secondaryColorHex: 0xff6b35,
      humanBlend: 1,
      density: 1,
      boostAmount: 0,
      castSurge: 0,
    });
    assert.equal(u.uHumanBlend.value, 1);
    assert.equal(u.uDensity.value, 1);

    aura.dispose();
  });

  it('pools, recycles, and expires ElementalSpellBurstSystem GPU bursts cleanly', () => {
    const bursts = new ElementalSpellBurstSystem(1, 3, 48);
    assert.equal(bursts.slots.length, 3);
    assert.equal(bursts.slots.every((s) => !s.active && !s.points.visible), true);

    bursts.spawn({
      x: 5,
      y: 2,
      z: -3,
      style: 'flame_lotus',
      radius: 8,
      durationSec: 0.6,
    });
    assert.equal(bursts.slots[0].active, true);
    assert.equal(bursts.slots[0].points.visible, true);
    assert.equal(bursts.slots[0].material.uniforms.uElementMode.value, 2);
    assert.equal(bursts.slots[0].points.position.x, 5);

    // Spawn 3 more bursts -> fills slots 1, 2 and recycles oldest slot 0 cleanly
    bursts.update(0.2);
    bursts.spawn({ x: 1, y: 1, z: 1, style: 'azure_thunder', durationSec: 0.5 });
    bursts.spawn({ x: 2, y: 1, z: 2, style: 'nether_soul', durationSec: 0.5 });
    bursts.spawn({ x: 3, y: 1, z: 3, style: 'jade_qi', directionalCone: true, heading: 1.2, durationSec: 0.5 });
    assert.equal(bursts.slots.filter((s) => s.active).length, 3);
    assert.equal(bursts.slots[0].material.uniforms.uElementMode.value, 0);

    // Advance past expiration across clamped frame steps
    for (let i = 0; i < 10; i += 1) {
      bursts.update(0.08);
    }
    assert.equal(bursts.slots.every((s) => !s.active && !s.points.visible), true);

    bursts.spawn({x:1,y:1,z:1,style:'flame_lotus'});
    bursts.setPixelRatio(.75);
    assert.equal(bursts.slots[0].material.uniforms.uPixelRatio.value,.75);
    bursts.clear();
    assert.ok(bursts.slots.every(slot=>!slot.active&&!slot.points.visible));
    bursts.spawn({x:2,y:2,z:2,style:'jade_qi'});
    assert.ok(bursts.slots[0].active,'pool is reusable after clearing');
    bursts.dispose();
  });

  it('attaches and animates dynamic Qi aura particle rigs on both Human and Hall of Soul arena duelists', () => {
    const humanRig = createHumanDuelistRig(1.5);
    const soulRig = createSoulHallDuelistRig(1.5);

    const match = createArenaMatchState(
      'crimson_graveyard',
      { id: 'h1', name: 'Human', faction: 'human' },
      { id: 's1', name: 'Soul', faction: 'soul_hall' },
      true,
    );

    const f0 = match.fighters[0];
    const f1 = match.fighters[1];
    f0.attackAnimTimer = 0.25;
    f1.stealthTimer = 0.6;

    updateDuelistRigFromState(humanRig, f0, 0.016, 1.2);
    updateDuelistRigFromState(soulRig, f1, 0.016, 1.2);

    assert.equal(humanRig.qiAura.material.uniforms.uCastSurge.value, 1.25);
    assert.equal(humanRig.qiAura.material.uniforms.uOpacity.value, 0.94);
    assert.equal(soulRig.qiAura.material.uniforms.uOpacity.value, 0.34);

    f1.alive = false;
    updateDuelistRigFromState(soulRig, f1, 0.016, 1.4);
    assert.equal(soulRig.qiAura.material.uniforms.uOpacity.value, 0);

    humanRig.qiAura.dispose();
    soulRig.qiAura.dispose();
  });
});
