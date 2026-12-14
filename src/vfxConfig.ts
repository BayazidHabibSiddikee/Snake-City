import type {
  ElementalBurstSpawnParams,
  ElementalBurstStyle,
  QiAuraBandWeights,
  QiAuraUpdateParams,
} from './avatarQiParticles.ts';

export const VFX_CONFIG_STORAGE_KEY = 'SERPENT_PEAKS_VFX_CONFIG_V1';
export const VFX_USER_PRESETS_STORAGE_KEY = 'SERPENT_PEAKS_VFX_PRESETS_V1';
export const VFX_SHARE_CODE_PREFIX = 'VFX1|';

export interface QiAuraCustomProfile {
  enabled: boolean;
  matchRealmColors: boolean;
  primaryColorHex: number;
  secondaryColorHex: number;
  density: number; // 0.15..1.0
  auraScale: number; // 0.55..1.85
  opacity: number; // 0.1..1.0
  swirlSpeed: number; // 0.4..2.5
  particleSize: number; // 0.55..2.0
  bandWeights: QiAuraBandWeights;
}

export interface SpellBurstCustomProfile {
  enabled: boolean;
  styleOverride: 'auto' | ElementalBurstStyle;
  customColors: boolean;
  primaryColorHex: number;
  secondaryColorHex: number;
  radiusScale: number; // 0.55..2.0
  durationScale: number; // 0.55..2.0
  intensityScale: number; // 0.55..2.0
  particleSize: number; // 0.55..2.0
  petalCount: number; // 4..12 integer
  twistStrength: number; // 0.0..2.2
}

export interface ParticleVfxConfig {
  version: 1;
  activePresetId: string;
  aura: QiAuraCustomProfile;
  burst: SpellBurstCustomProfile;
}

export interface ParticleVfxPreset {
  id: string;
  name: string;
  subtitle: string;
  builtin: boolean;
  config: Omit<ParticleVfxConfig, 'version' | 'activePresetId'>;
}

export const VFX_COLOR_SWATCHES: ReadonlyArray<{ label: string; hex: number }> = [
  { label: 'Jade Spirit', hex: 0x3de095 },
  { label: 'Imperial Gold', hex: 0xf2c14e },
  { label: 'Azure Thunder', hex: 0x38e8ff },
  { label: 'Flame Lotus', hex: 0xff6b35 },
  { label: 'Solar Amber', hex: 0xffd24d },
  { label: 'Crimson Soul', hex: 0xe11d48 },
  { label: 'Soul Amethyst', hex: 0xc084fc },
  { label: 'Frost Mist', hex: 0x7dd3fc },
  { label: 'Celestial Pearl', hex: 0xf8fafc },
];

export const CURATED_VFX_PRESETS: readonly ParticleVfxPreset[] = [
  {
    id: 'emerald_sovereign',
    name: 'Emerald Sovereign',
    subtitle: 'Realm-adaptive Jade Qi ribbon & Imperial Gold runes',
    builtin: true,
    config: {
      aura: {
        enabled: true,
        matchRealmColors: true,
        primaryColorHex: 0x3de095,
        secondaryColorHex: 0xf2c14e,
        density: 1.0,
        auraScale: 1.0,
        opacity: 1.0,
        swirlSpeed: 1.0,
        particleSize: 1.0,
        bandWeights: { spine: 1.0, wisps: 1.0, runes: 1.0 },
      },
      burst: {
        enabled: true,
        styleOverride: 'auto',
        customColors: false,
        primaryColorHex: 0x3de095,
        secondaryColorHex: 0xf2c14e,
        radiusScale: 1.0,
        durationScale: 1.0,
        intensityScale: 1.0,
        particleSize: 1.0,
        petalCount: 8,
        twistStrength: 1.0,
      },
    },
  },
  {
    id: 'heavenly_flame_lotus',
    name: 'Heavenly Flame Lotus',
    subtitle: 'Blazing 10-petal lotus mandala & rising ember wisps',
    builtin: true,
    config: {
      aura: {
        enabled: true,
        matchRealmColors: false,
        primaryColorHex: 0xff6b35,
        secondaryColorHex: 0xffd24d,
        density: 1.0,
        auraScale: 1.18,
        opacity: 0.98,
        swirlSpeed: 1.32,
        particleSize: 1.15,
        bandWeights: { spine: 0.9, wisps: 1.0, runes: 0.85 },
      },
      burst: {
        enabled: true,
        styleOverride: 'flame_lotus',
        customColors: true,
        primaryColorHex: 0xff5a26,
        secondaryColorHex: 0xffde59,
        radiusScale: 1.25,
        durationScale: 1.18,
        intensityScale: 1.25,
        particleSize: 1.18,
        petalCount: 10,
        twistStrength: 1.25,
      },
    },
  },
  {
    id: 'azure_thunderlord',
    name: 'Azure Thunderlord',
    subtitle: 'High-velocity crackling lightning arcs & electric sparks',
    builtin: true,
    config: {
      aura: {
        enabled: true,
        matchRealmColors: false,
        primaryColorHex: 0x38e8ff,
        secondaryColorHex: 0xf8fafc,
        density: 0.95,
        auraScale: 1.1,
        opacity: 0.96,
        swirlSpeed: 1.75,
        particleSize: 0.95,
        bandWeights: { spine: 1.0, wisps: 0.65, runes: 1.0 },
      },
      burst: {
        enabled: true,
        styleOverride: 'azure_thunder',
        customColors: true,
        primaryColorHex: 0x38e8ff,
        secondaryColorHex: 0xe0f7ff,
        radiusScale: 1.15,
        durationScale: 0.88,
        intensityScale: 1.38,
        particleSize: 1.12,
        petalCount: 6,
        twistStrength: 0.9,
      },
    },
  },
  {
    id: 'soul_hall_eclipse',
    name: 'Hall of Soul Eclipse',
    subtitle: 'Crimson & amethyst twin-vortex wisps with rune halo',
    builtin: true,
    config: {
      aura: {
        enabled: true,
        matchRealmColors: false,
        primaryColorHex: 0xe11d48,
        secondaryColorHex: 0xc084fc,
        density: 1.0,
        auraScale: 1.16,
        opacity: 0.96,
        swirlSpeed: 1.18,
        particleSize: 1.1,
        bandWeights: { spine: 0.85, wisps: 1.0, runes: 1.0 },
      },
      burst: {
        enabled: true,
        styleOverride: 'nether_soul',
        customColors: true,
        primaryColorHex: 0xe11d48,
        secondaryColorHex: 0xc084fc,
        radiusScale: 1.18,
        durationScale: 1.22,
        intensityScale: 1.15,
        particleSize: 1.15,
        petalCount: 8,
        twistStrength: 1.65,
      },
    },
  },
  {
    id: 'glacial_frost_gale',
    name: 'Glacial Frost Gale',
    subtitle: 'Crystalline sky-turquoise wind spiral & serene aura',
    builtin: true,
    config: {
      aura: {
        enabled: true,
        matchRealmColors: false,
        primaryColorHex: 0x7dd3fc,
        secondaryColorHex: 0x38f2d8,
        density: 0.88,
        auraScale: 1.24,
        opacity: 0.88,
        swirlSpeed: 0.88,
        particleSize: 0.92,
        bandWeights: { spine: 1.0, wisps: 0.82, runes: 0.72 },
      },
      burst: {
        enabled: true,
        styleOverride: 'frost_gale',
        customColors: true,
        primaryColorHex: 0x7dd3fc,
        secondaryColorHex: 0x38f2d8,
        radiusScale: 1.32,
        durationScale: 1.15,
        intensityScale: 1.08,
        particleSize: 1.05,
        petalCount: 6,
        twistStrength: 1.45,
      },
    },
  },
  {
    id: 'dou_di_radiance',
    name: 'Dou Di Celestial',
    subtitle: 'Imperial gold & pearl halo at peak cultivation density',
    builtin: true,
    config: {
      aura: {
        enabled: true,
        matchRealmColors: false,
        primaryColorHex: 0xf2c14e,
        secondaryColorHex: 0xf8fafc,
        density: 1.0,
        auraScale: 1.32,
        opacity: 1.0,
        swirlSpeed: 1.22,
        particleSize: 1.24,
        bandWeights: { spine: 1.0, wisps: 1.0, runes: 1.0 },
      },
      burst: {
        enabled: true,
        styleOverride: 'flame_lotus',
        customColors: true,
        primaryColorHex: 0xf2c14e,
        secondaryColorHex: 0xf8fafc,
        radiusScale: 1.35,
        durationScale: 1.25,
        intensityScale: 1.35,
        particleSize: 1.22,
        petalCount: 12,
        twistStrength: 1.15,
      },
    },
  },
];

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function clampColorHex(v: unknown, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : fallback;
  return Math.max(0, Math.min(0xffffff, n));
}

export function hexNumberToCss(hex: number): string {
  const safe = clampColorHex(hex, 0x3de095);
  return `#${safe.toString(16).padStart(6, '0')}`;
}

export function cssHexToNumber(css: string, fallback = 0x3de095): number {
  const cleaned = String(css ?? '').trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return fallback;
  return parseInt(cleaned, 16) & 0xffffff;
}

const VALID_STYLES: ReadonlySet<string> = new Set([
  'auto',
  'jade_qi',
  'azure_thunder',
  'flame_lotus',
  'nether_soul',
  'frost_gale',
]);

export function createDefaultVfxConfig(): ParticleVfxConfig {
  const base = CURATED_VFX_PRESETS[0];
  return {
    version: 1,
    activePresetId: base.id,
    aura: {
      ...base.config.aura,
      bandWeights: { ...base.config.aura.bandWeights },
    },
    burst: { ...base.config.burst },
  };
}

export function sanitizeVfxConfig(raw: unknown): ParticleVfxConfig {
  const def = createDefaultVfxConfig();
  if (!raw || typeof raw !== 'object') return def;
  const obj = raw as Record<string, unknown>;
  const auraRaw = (obj.aura && typeof obj.aura === 'object' ? obj.aura : {}) as Record<string, unknown>;
  const bandsRaw = (
    auraRaw.bandWeights && typeof auraRaw.bandWeights === 'object' ? auraRaw.bandWeights : {}
  ) as Record<string, unknown>;
  const burstRaw = (obj.burst && typeof obj.burst === 'object' ? obj.burst : {}) as Record<string, unknown>;

  const styleCandidate = typeof burstRaw.styleOverride === 'string' ? burstRaw.styleOverride : 'auto';
  const styleOverride = VALID_STYLES.has(styleCandidate)
    ? (styleCandidate as 'auto' | ElementalBurstStyle)
    : 'auto';

  return {
    version: 1,
    activePresetId:
      typeof obj.activePresetId === 'string' && obj.activePresetId.trim().length > 0
        ? obj.activePresetId.trim().slice(0, 64)
        : 'custom',
    aura: {
      enabled: auraRaw.enabled !== false,
      matchRealmColors: auraRaw.matchRealmColors !== undefined ? Boolean(auraRaw.matchRealmColors) : def.aura.matchRealmColors,
      primaryColorHex: clampColorHex(auraRaw.primaryColorHex, def.aura.primaryColorHex),
      secondaryColorHex: clampColorHex(auraRaw.secondaryColorHex, def.aura.secondaryColorHex),
      density: clamp(Number(auraRaw.density ?? def.aura.density), 0.15, 1.0),
      auraScale: clamp(Number(auraRaw.auraScale ?? def.aura.auraScale), 0.55, 1.85),
      opacity: clamp(Number(auraRaw.opacity ?? def.aura.opacity), 0.1, 1.0),
      swirlSpeed: clamp(Number(auraRaw.swirlSpeed ?? def.aura.swirlSpeed), 0.4, 2.5),
      particleSize: clamp(Number(auraRaw.particleSize ?? def.aura.particleSize), 0.55, 2.0),
      bandWeights: {
        spine: clamp(Number(bandsRaw.spine ?? def.aura.bandWeights.spine), 0, 1),
        wisps: clamp(Number(bandsRaw.wisps ?? def.aura.bandWeights.wisps), 0, 1),
        runes: clamp(Number(bandsRaw.runes ?? def.aura.bandWeights.runes), 0, 1),
      },
    },
    burst: {
      enabled: burstRaw.enabled !== false,
      styleOverride,
      customColors: Boolean(burstRaw.customColors),
      primaryColorHex: clampColorHex(burstRaw.primaryColorHex, def.burst.primaryColorHex),
      secondaryColorHex: clampColorHex(burstRaw.secondaryColorHex, def.burst.secondaryColorHex),
      radiusScale: clamp(Number(burstRaw.radiusScale ?? def.burst.radiusScale), 0.55, 2.0),
      durationScale: clamp(Number(burstRaw.durationScale ?? def.burst.durationScale), 0.55, 2.0),
      intensityScale: clamp(Number(burstRaw.intensityScale ?? def.burst.intensityScale), 0.55, 2.0),
      particleSize: clamp(Number(burstRaw.particleSize ?? def.burst.particleSize), 0.55, 2.0),
      petalCount: Math.round(clamp(Number(burstRaw.petalCount ?? def.burst.petalCount), 4, 12)),
      twistStrength: clamp(Number(burstRaw.twistStrength ?? def.burst.twistStrength), 0, 2.2),
    },
  };
}

function toBase64Url(jsonText: string): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(jsonText, 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  }
  const bytes = new TextEncoder().encode(jsonText);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(encoded: string): string {
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((encoded.length + 3) % 4);
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(padded, 'base64').toString('utf8');
  }
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function encodeVfxShareCode(config: ParticleVfxConfig): string {
  const clean = sanitizeVfxConfig(config);
  const compact = [
    1,
    clean.aura.enabled ? 1 : 0,
    clean.aura.matchRealmColors ? 1 : 0,
    clean.aura.primaryColorHex,
    clean.aura.secondaryColorHex,
    Math.round(clean.aura.density * 100),
    Math.round(clean.aura.auraScale * 100),
    Math.round(clean.aura.opacity * 100),
    Math.round(clean.aura.swirlSpeed * 100),
    Math.round(clean.aura.particleSize * 100),
    Math.round(clean.aura.bandWeights.spine * 100),
    Math.round(clean.aura.bandWeights.wisps * 100),
    Math.round(clean.aura.bandWeights.runes * 100),
    clean.burst.enabled ? 1 : 0,
    clean.burst.styleOverride,
    clean.burst.customColors ? 1 : 0,
    clean.burst.primaryColorHex,
    clean.burst.secondaryColorHex,
    Math.round(clean.burst.radiusScale * 100),
    Math.round(clean.burst.durationScale * 100),
    Math.round(clean.burst.intensityScale * 100),
    Math.round(clean.burst.particleSize * 100),
    clean.burst.petalCount,
    Math.round(clean.burst.twistStrength * 100),
  ];
  return `${VFX_SHARE_CODE_PREFIX}${toBase64Url(JSON.stringify(compact))}`;
}

export function decodeVfxShareCode(code: string): ParticleVfxConfig | null {
  const trimmed = String(code ?? '').trim();
  if (!trimmed.startsWith(VFX_SHARE_CODE_PREFIX)) return null;
  const payload = trimmed.slice(VFX_SHARE_CODE_PREFIX.length).trim();
  if (!payload) return null;

  try {
    const parsed = JSON.parse(fromBase64Url(payload)) as unknown;
    if (Array.isArray(parsed) && parsed.length >= 24) {
      return sanitizeVfxConfig({
        version: 1,
        activePresetId: 'imported',
        aura: {
          enabled: Boolean(parsed[1]),
          matchRealmColors: Boolean(parsed[2]),
          primaryColorHex: Number(parsed[3]),
          secondaryColorHex: Number(parsed[4]),
          density: Number(parsed[5]) / 100,
          auraScale: Number(parsed[6]) / 100,
          opacity: Number(parsed[7]) / 100,
          swirlSpeed: Number(parsed[8]) / 100,
          particleSize: Number(parsed[9]) / 100,
          bandWeights: {
            spine: Number(parsed[10]) / 100,
            wisps: Number(parsed[11]) / 100,
            runes: Number(parsed[12]) / 100,
          },
        },
        burst: {
          enabled: Boolean(parsed[13]),
          styleOverride: parsed[14],
          customColors: Boolean(parsed[15]),
          primaryColorHex: Number(parsed[16]),
          secondaryColorHex: Number(parsed[17]),
          radiusScale: Number(parsed[18]) / 100,
          durationScale: Number(parsed[19]) / 100,
          intensityScale: Number(parsed[20]) / 100,
          particleSize: Number(parsed[21]) / 100,
          petalCount: Number(parsed[22]),
          twistStrength: Number(parsed[23]) / 100,
        },
      });
    }
    if (parsed && typeof parsed === 'object') {
      return sanitizeVfxConfig({ ...(parsed as Record<string, unknown>), activePresetId: 'imported' });
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Merges a user's ParticleVfxConfig cleanly with live gameplay/arena Qi aura parameters.
 */
export function applyVfxConfigToAuraParams(
  base: QiAuraUpdateParams,
  config: ParticleVfxConfig,
): QiAuraUpdateParams {
  const a = config.aura;
  if (!a.enabled) {
    return {
      ...base,
      opacity: 0,
      density: 0.15,
    };
  }
  const baseOpacity = base.opacity ?? 0.92;
  const baseScale = base.auraScale ?? 1.0;
  return {
    ...base,
    primaryColorHex: a.matchRealmColors ? base.primaryColorHex : a.primaryColorHex,
    secondaryColorHex: a.matchRealmColors ? base.secondaryColorHex : a.secondaryColorHex,
    density: clamp(base.density * (0.35 + a.density * 0.65) + Math.max(0, a.density - 0.5) * 0.25, 0.15, 1.0),
    auraScale: clamp(baseScale * a.auraScale, 0.4, 2.4),
    opacity: clamp(baseOpacity * a.opacity, 0, 1.0),
    speedMult: a.swirlSpeed,
    sizeMult: a.particleSize,
    bandWeights: a.bandWeights,
  };
}

/**
 * Merges a user's ParticleVfxConfig cleanly with a spawned ElementalSpellBurstSystem event.
 * Returns `null` when spell bursts are explicitly disabled by the user.
 */
export function applyVfxConfigToBurstParams(
  base: ElementalBurstSpawnParams,
  config: ParticleVfxConfig,
): ElementalBurstSpawnParams | null {
  const b = config.burst;
  if (!b.enabled) return null;
  const style = b.styleOverride === 'auto' ? base.style : b.styleOverride;
  return {
    ...base,
    style,
    radius: clamp((base.radius ?? 4.2) * b.radiusScale, 1.0, 16.0),
    durationSec: clamp((base.durationSec ?? 0.68) * b.durationScale, 0.28, 2.4),
    intensity: clamp((base.intensity ?? 1.0) * b.intensityScale, 0.45, 2.4),
    primaryColorHex: b.customColors ? b.primaryColorHex : base.primaryColorHex,
    secondaryColorHex: b.customColors ? b.secondaryColorHex : base.secondaryColorHex,
    sizeMult: b.particleSize,
    petalCount: b.petalCount,
    twistMult: b.twistStrength,
  };
}

function getSafeStorage(storage?: Pick<Storage, 'getItem' | 'setItem'> | null): Pick<Storage, 'getItem' | 'setItem'> | null {
  if (storage !== undefined) return storage;
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  return null;
}

export function loadStoredVfxConfig(storage?: Pick<Storage, 'getItem' | 'setItem'> | null): ParticleVfxConfig {
  const store = getSafeStorage(storage);
  if (!store) return createDefaultVfxConfig();
  try {
    const raw = store.getItem(VFX_CONFIG_STORAGE_KEY);
    if (!raw) return createDefaultVfxConfig();
    return sanitizeVfxConfig(JSON.parse(raw));
  } catch {
    return createDefaultVfxConfig();
  }
}

export function loadUserVfxPresets(storage?: Pick<Storage, 'getItem' | 'setItem'> | null): ParticleVfxPreset[] {
  const store = getSafeStorage(storage);
  if (!store) return [];
  try {
    const raw = store.getItem(VFX_USER_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const result: ParticleVfxPreset[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `user_${result.length + 1}`;
      const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 40) : 'Custom Qi Style';
      const clean = sanitizeVfxConfig(obj.config);
      result.push({
        id,
        name,
        subtitle: typeof obj.subtitle === 'string' ? obj.subtitle.slice(0, 80) : 'Custom saved studio profile',
        builtin: false,
        config: { aura: clean.aura, burst: clean.burst },
      });
    }
    return result.slice(0, 16);
  } catch {
    return [];
  }
}

let cachedActiveConfig: ParticleVfxConfig | null = null;
const configListeners = new Set<(cfg: ParticleVfxConfig) => void>();

export function getActiveVfxConfig(): ParticleVfxConfig {
  if (!cachedActiveConfig) {
    cachedActiveConfig = loadStoredVfxConfig();
  }
  return cachedActiveConfig;
}

function persistAndBroadcast(next: ParticleVfxConfig): ParticleVfxConfig {
  const clean = sanitizeVfxConfig(next);
  cachedActiveConfig = clean;
  const store = getSafeStorage();
  if (store) {
    try {
      store.setItem(VFX_CONFIG_STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // ignore storage quota failure
    }
  }
  for (const listener of configListeners) {
    try {
      listener(clean);
    } catch {
      // ignore listener errors
    }
  }
  return clean;
}

export function setActiveVfxConfig(next: ParticleVfxConfig): ParticleVfxConfig {
  return persistAndBroadcast(next);
}

export function patchActiveVfxConfig(
  updater: (current: ParticleVfxConfig) => ParticleVfxConfig,
): ParticleVfxConfig {
  const cur = getActiveVfxConfig();
  return persistAndBroadcast(updater(cur));
}

export function applyVfxPresetById(presetId: string): ParticleVfxConfig | null {
  const all = [...CURATED_VFX_PRESETS, ...loadUserVfxPresets()];
  const match = all.find((p) => p.id === presetId);
  if (!match) return null;
  return persistAndBroadcast({
    version: 1,
    activePresetId: match.id,
    aura: {
      ...match.config.aura,
      bandWeights: { ...match.config.aura.bandWeights },
    },
    burst: { ...match.config.burst },
  });
}

export function saveUserVfxPreset(name: string, config: ParticleVfxConfig = getActiveVfxConfig()): ParticleVfxPreset[] {
  const store = getSafeStorage();
  const cleanName = name.trim().slice(0, 40) || 'Custom Qi Style';
  const existing = loadUserVfxPresets(store);
  const cleanCfg = sanitizeVfxConfig(config);
  const newPreset: ParticleVfxPreset = {
    id: `custom_${Date.now().toString(36)}`,
    name: cleanName,
    subtitle: `${cleanCfg.burst.styleOverride === 'auto' ? 'Realm Adaptive' : cleanCfg.burst.styleOverride.replace('_', ' ')} · ${cleanCfg.burst.petalCount}-Petal`,
    builtin: false,
    config: {
      aura: { ...cleanCfg.aura, bandWeights: { ...cleanCfg.aura.bandWeights } },
      burst: { ...cleanCfg.burst },
    },
  };
  const nextList = [newPreset, ...existing].slice(0, 12);
  if (store) {
    try {
      store.setItem(VFX_USER_PRESETS_STORAGE_KEY, JSON.stringify(nextList));
    } catch {
      // ignore quota failure
    }
  }
  persistAndBroadcast({ ...cleanCfg, activePresetId: newPreset.id });
  return nextList;
}

export function deleteUserVfxPreset(presetId: string): ParticleVfxPreset[] {
  const store = getSafeStorage();
  const nextList = loadUserVfxPresets(store).filter((p) => p.id !== presetId);
  if (store) {
    try {
      store.setItem(VFX_USER_PRESETS_STORAGE_KEY, JSON.stringify(nextList));
    } catch {
      // ignore quota failure
    }
  }
  return nextList;
}

export function resetActiveVfxConfig(): ParticleVfxConfig {
  return persistAndBroadcast(createDefaultVfxConfig());
}

export function subscribeVfxConfig(listener: (cfg: ParticleVfxConfig) => void): () => void {
  configListeners.add(listener);
  return () => {
    configListeners.delete(listener);
  };
}
