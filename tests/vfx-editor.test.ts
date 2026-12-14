import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import {
  ElementalSpellBurstSystem,
  QiAuraParticleSystem,
} from '../src/avatarQiParticles.ts';
import {
  CURATED_VFX_PRESETS,
  VFX_CONFIG_STORAGE_KEY,
  VFX_SHARE_CODE_PREFIX,
  VFX_USER_PRESETS_STORAGE_KEY,
  applyVfxConfigToAuraParams,
  applyVfxConfigToBurstParams,
  createDefaultVfxConfig,
  cssHexToNumber,
  decodeVfxShareCode,
  encodeVfxShareCode,
  hexNumberToCss,
  loadStoredVfxConfig,
  loadUserVfxPresets,
  sanitizeVfxConfig,
} from '../src/vfxConfig.ts';

function createMemoryStorage(initial: Record<string, string> = {}): Pick<Storage, 'getItem' | 'setItem'> {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string): string | null {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
  };
}

describe('Interactive Particle VFX Studio Configuration & Shader Systems', () => {
  it('sanitizes malformed configs and clamps numeric bounds safely', () => {
    const def = createDefaultVfxConfig();
    assert.deepEqual(sanitizeVfxConfig(null), def);
    assert.deepEqual(sanitizeVfxConfig('bad'), def);

    const clamped = sanitizeVfxConfig({
      activePresetId: '   ',
      aura: {
        enabled: true,
        matchRealmColors: false,
        primaryColorHex: -10,
        secondaryColorHex: 0x1234567,
        density: 9.0,
        auraScale: 0.05,
        opacity: 4.0,
        swirlSpeed: 0.01,
        particleSize: 99,
        bandWeights: { spine: -2, wisps: 0.5, runes: 5 },
      },
      burst: {
        enabled: true,
        styleOverride: 'invalid_element',
        customColors: true,
        primaryColorHex: 0xff6b35,
        secondaryColorHex: 0xffd24d,
        radiusScale: 0.1,
        durationScale: 10,
        intensityScale: 0.2,
        particleSize: 8,
        petalCount: 25,
        twistStrength: -4,
      },
    });

    assert.equal(clamped.activePresetId, 'custom');
    assert.equal(clamped.aura.primaryColorHex, 0);
    assert.equal(clamped.aura.secondaryColorHex, 0xffffff);
    assert.equal(clamped.aura.density, 1.0);
    assert.equal(clamped.aura.auraScale, 0.55);
    assert.equal(clamped.aura.opacity, 1.0);
    assert.equal(clamped.aura.swirlSpeed, 0.4);
    assert.equal(clamped.aura.particleSize, 2.0);
    assert.deepEqual(clamped.aura.bandWeights, { spine: 0, wisps: 0.5, runes: 1 });

    assert.equal(clamped.burst.styleOverride, 'auto');
    assert.equal(clamped.burst.radiusScale, 0.55);
    assert.equal(clamped.burst.durationScale, 2.0);
    assert.equal(clamped.burst.intensityScale, 0.55);
    assert.equal(clamped.burst.particleSize, 2.0);
    assert.equal(clamped.burst.petalCount, 12);
    assert.equal(clamped.burst.twistStrength, 0);
  });

  it('converts color hex numbers and round-trips VFX1 share codes', () => {
    assert.equal(hexNumberToCss(0x03de09), '#03de09');
    assert.equal(cssHexToNumber('#ff6b35'), 0xff6b35);
    assert.equal(cssHexToNumber('not-a-color', 0x38e8ff), 0x38e8ff);

    const flamePreset = CURATED_VFX_PRESETS.find((p) => p.id === 'heavenly_flame_lotus');
    assert.ok(flamePreset);

    const sourceConfig = sanitizeVfxConfig({
      version: 1,
      activePresetId: flamePreset.id,
      aura: {
        ...flamePreset.config.aura,
        bandWeights: { spine: 0.9, wisps: 0.35, runes: 0.75 },
      },
      burst: {
        ...flamePreset.config.burst,
        petalCount: 11,
        twistStrength: 1.85,
      },
    });

    const shareCode = encodeVfxShareCode(sourceConfig);
    assert.ok(shareCode.startsWith(VFX_SHARE_CODE_PREFIX));

    const decoded = decodeVfxShareCode(shareCode);
    assert.ok(decoded);
    assert.equal(decoded.activePresetId, 'imported');
    assert.equal(decoded.aura.primaryColorHex, sourceConfig.aura.primaryColorHex);
    assert.equal(decoded.aura.swirlSpeed, sourceConfig.aura.swirlSpeed);
    assert.deepEqual(decoded.aura.bandWeights, { spine: 0.9, wisps: 0.35, runes: 0.75 });
    assert.equal(decoded.burst.styleOverride, 'flame_lotus');
    assert.equal(decoded.burst.petalCount, 11);
    assert.equal(decoded.burst.twistStrength, 1.85);

    assert.equal(decodeVfxShareCode('BAD|123'), null);
    assert.equal(decodeVfxShareCode(`${VFX_SHARE_CODE_PREFIX}%%%not-base64%%%`), null);
    assert.equal(decodeVfxShareCode(VFX_SHARE_CODE_PREFIX), null);
  });

  it('merges custom VFX profiles into live Qi aura and spell burst parameters', () => {
    const baseAura = {
      dt: 0.016,
      timeSec: 1.5,
      trailAnchors: [new THREE.Vector3(0, 1, 0)],
      trailCount: 1,
      primaryColorHex: 0x3de095,
      secondaryColorHex: 0xf2c14e,
      humanBlend: 0.5,
      density: 0.8,
      boostAmount: 0.4,
      castSurge: 0.2,
      auraScale: 1.1,
      opacity: 0.9,
    };

    const disabledCfg = createDefaultVfxConfig();
    disabledCfg.aura.enabled = false;
    disabledCfg.burst.enabled = false;

    const disabledAura = applyVfxConfigToAuraParams(baseAura, disabledCfg);
    assert.equal(disabledAura.opacity, 0);
    assert.equal(disabledAura.density, 0.15);
    assert.equal(
      applyVfxConfigToBurstParams({ x: 0, y: 1, z: 0, style: 'jade_qi' }, disabledCfg),
      null,
    );

    const customCfg = sanitizeVfxConfig({
      version: 1,
      activePresetId: 'custom',
      aura: {
        enabled: true,
        matchRealmColors: false,
        primaryColorHex: 0xe11d48,
        secondaryColorHex: 0xc084fc,
        density: 0.6,
        auraScale: 1.5,
        opacity: 0.8,
        swirlSpeed: 1.8,
        particleSize: 1.35,
        bandWeights: { spine: 0.4, wisps: 0.9, runes: 0.2 },
      },
      burst: {
        enabled: true,
        styleOverride: 'nether_soul',
        customColors: true,
        primaryColorHex: 0xe11d48,
        secondaryColorHex: 0xc084fc,
        radiusScale: 1.5,
        durationScale: 1.25,
        intensityScale: 1.4,
        particleSize: 1.3,
        petalCount: 10,
        twistStrength: 1.9,
      },
    });

    const mergedAura = applyVfxConfigToAuraParams(baseAura, customCfg);
    assert.equal(mergedAura.primaryColorHex, 0xe11d48);
    assert.equal(mergedAura.secondaryColorHex, 0xc084fc);
    assert.ok(Math.abs((mergedAura.auraScale ?? 0) - 1.65) < 1e-6);
    assert.ok(Math.abs((mergedAura.opacity ?? 0) - 0.72) < 1e-6);
    assert.equal(mergedAura.speedMult, 1.8);
    assert.equal(mergedAura.sizeMult, 1.35);
    assert.deepEqual(mergedAura.bandWeights, { spine: 0.4, wisps: 0.9, runes: 0.2 });

    // Realm-matched aura preserves realm colors
    customCfg.aura.matchRealmColors = true;
    const realmMergedAura = applyVfxConfigToAuraParams(baseAura, customCfg);
    assert.equal(realmMergedAura.primaryColorHex, 0x3de095);
    assert.equal(realmMergedAura.secondaryColorHex, 0xf2c14e);

    const mergedBurst = applyVfxConfigToBurstParams(
      {
        x: 2,
        y: 3,
        z: -4,
        style: 'jade_qi',
        radius: 4,
        durationSec: 0.8,
        intensity: 1.0,
      },
      customCfg,
    );
    assert.ok(mergedBurst);
    assert.equal(mergedBurst.style, 'nether_soul');
    assert.equal(mergedBurst.primaryColorHex, 0xe11d48);
    assert.equal(mergedBurst.secondaryColorHex, 0xc084fc);
    assert.ok(Math.abs((mergedBurst.radius ?? 0) - 6.0) < 1e-6);
    assert.ok(Math.abs((mergedBurst.durationSec ?? 0) - 1.0) < 1e-6);
    assert.ok(Math.abs((mergedBurst.intensity ?? 0) - 1.4) < 1e-6);
    assert.equal(mergedBurst.sizeMult, 1.3);
    assert.equal(mergedBurst.petalCount, 10);
    assert.equal(mergedBurst.twistMult, 1.9);
  });

  it('forwards custom uniforms cleanly to QiAuraParticleSystem and ElementalSpellBurstSystem', () => {
    const aura = new QiAuraParticleSystem(64, 1, 77);
    aura.update({
      dt: 0.016,
      timeSec: 1.0,
      trailAnchors: [new THREE.Vector3(0, 0, 0)],
      trailCount: 1,
      primaryColorHex: 0x38e8ff,
      secondaryColorHex: 0xf8fafc,
      humanBlend: 1,
      density: 0.9,
      boostAmount: 0.2,
      castSurge: 0.5,
      speedMult: 2.1,
      sizeMult: 1.45,
      bandWeights: { spine: 0.75, wisps: 0.25, runes: 0.9 },
    });

    assert.equal(aura.material.uniforms.uSpeedMult.value, 2.1);
    assert.equal(aura.material.uniforms.uSizeMult.value, 1.45);
    const bw = aura.material.uniforms.uBandWeights.value as THREE.Vector3;
    assert.ok(Math.abs(bw.x - 0.75) < 1e-6);
    assert.ok(Math.abs(bw.y - 0.25) < 1e-6);
    assert.ok(Math.abs(bw.z - 0.9) < 1e-6);
    aura.dispose();

    const bursts = new ElementalSpellBurstSystem(1, 2, 32);
    bursts.spawn({
      x: 0,
      y: 1,
      z: 0,
      style: 'frost_gale',
      radius: 5,
      durationSec: 0.9,
      sizeMult: 1.6,
      petalCount: 11,
      twistMult: 1.75,
    });
    const u = bursts.slots[0].material.uniforms;
    assert.equal(u.uElementMode.value, 4);
    assert.equal(u.uSizeMult.value, 1.6);
    assert.equal(u.uPetalCount.value, 11);
    assert.equal(u.uTwistMult.value, 1.75);
    bursts.dispose();
  });

  it('loads stored VFX config and user presets safely from Storage', () => {
    const corruptStore = createMemoryStorage({
      [VFX_CONFIG_STORAGE_KEY]: '{not-valid-json',
      [VFX_USER_PRESETS_STORAGE_KEY]: '{"not":"an-array"}',
    });
    assert.deepEqual(loadStoredVfxConfig(corruptStore), createDefaultVfxConfig());
    assert.deepEqual(loadUserVfxPresets(corruptStore), []);

    const validCfg = sanitizeVfxConfig({
      version: 1,
      activePresetId: 'azure_thunderlord',
      aura: { swirlSpeed: 1.9, particleSize: 1.2 },
      burst: { styleOverride: 'azure_thunder', petalCount: 6 },
    });
    const validStore = createMemoryStorage({
      [VFX_CONFIG_STORAGE_KEY]: JSON.stringify(validCfg),
      [VFX_USER_PRESETS_STORAGE_KEY]: JSON.stringify([
        {
          id: 'user_lotus',
          name: 'My Solar Lotus',
          subtitle: 'Custom',
          config: validCfg,
        },
      ]),
    });

    const loadedCfg = loadStoredVfxConfig(validStore);
    assert.equal(loadedCfg.activePresetId, 'azure_thunderlord');
    assert.equal(loadedCfg.aura.swirlSpeed, 1.9);

    const loadedPresets = loadUserVfxPresets(validStore);
    assert.equal(loadedPresets.length, 1);
    assert.equal(loadedPresets[0].id, 'user_lotus');
    assert.equal(loadedPresets[0].name, 'My Solar Lotus');
    assert.equal(loadedPresets[0].builtin, false);
  });
});
