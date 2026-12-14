import * as THREE from 'three';
import { CSM } from 'three/addons/csm/CSM.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { getLevelEnvironment, getMagicTierForLevel, getStageForLevel } from './evolution';
import {
  AscensionAvatarRig,
  BeastRig,
  GroundFissureRig,
  PlayerAuraRig,
  SoulSentryRig,
  TraversalWakeRig,
  createAscensionAvatar,
  createBeastModel,
  createBoostBlock,
  createFruitModel,
  createGlobalRankingPortal,
  createGroundFissureVisual,
  createLandmarkShrine,
  createPlayerAuraRig,
  createPortalBlock,
  createRollingBoulder,
  createSerpentHead,
  createSerpentSegment,
  createSoulSentryRig,
  createTotemBlock,
  createTraversalWakeRig,
  createWallBlock,
  ModelResources,
} from './models';
import { SENTRY_ARCHETYPES, SoulSentryEntity } from './sentries';
import {
  CombatTextBillboardSystem,
  type CombatTextSpawnOptions,
} from './combatText';
import { BreakthroughParticleSystem } from './breakthroughParticles';
import {
  ElementalSpellBurstSystem,
  QiAuraParticleSystem,
  type ElementalBurstSpawnParams,
} from './avatarQiParticles';
import {
  applyVfxConfigToAuraParams,
  applyVfxConfigToBurstParams,
  getActiveVfxConfig,
} from './vfxConfig';
import {
  PeakElementalParticleSystem,
  createPeakWeatherSample,
  samplePeakElementalWeather,
} from './game/engine/PeakElementalWeather';
import {
  computePortalActivationSnapshot,
  createInitialPortalActivation,
  getPortalLandmark,
  type PortalActivationSnapshot,
} from './portalActivation';
import {
  WORLD_LAKES,
  WORLD_LANDMARKS,
  isDeepWater,
  isNearSpawn,
  terrainHeightAt,
  terrainNormalAt,
} from './terrain';
import {
  createContactShadowTexture,
  createMistTexture,
  createSnakeScaleTexture,
  createSparkGlowTexture,
  createTerrainTexture,
} from './textures';
import {
  BeastKind,
  BiomeId,
  CameraMode,
  CollectibleOrb,
  FormationData,
  GameMode,
  GlobalRankingPortalState,
  GroundFissure,
  MagicProjectile,
  RollingBoulder,
  ShockwaveEffect,
  WATER_LEVEL,
  WORLD_PLAY_RADIUS,
  WeatherMode,
  WildBeast,
  WorldObstacle,
  WorldPoint2D,
} from './types';
import { WeatherAudioCueEvent } from './audio';
import { CameraShake, type CultivationShakeMove } from './game/engine/CameraShake';
import {
  SOUL_ECHO_ARENA_RADIUS,
  SOUL_ECHO_TRAIL_SEGMENTS,
  type SoulEchoArenaState,
} from './soulEchoArena';
import {
  computeDofShaderParams,
  computeFilterShaderParams,
  type PhotoModeState,
} from './photoMode';

export interface WeatherVfxIntensity {
  rainSplash: number;
  frostTarget: number;
  condensation: number;
  heatAsh: number;
}

/**
 * Pure intensity curve mapping active climate, live rain swell, altitude,
 * and shrine shelter status to subtle screen-space lens VFX weights (0..1).
 */
export function computeWeatherVfxIntensity(
  weather: WeatherMode,
  liveRainIntensity: number,
  altitudeNorm: number,
  isSheltered: boolean,
): WeatherVfxIntensity {
  const rain = Math.max(0, Math.min(1, liveRainIntensity));
  const alt = Math.max(0, Math.min(1, altitudeNorm));
  const shelterMul = isSheltered ? 0.28 : 1.0;

  let rainSplash = 0;
  let frostTarget = 0;
  let condensation = 0;
  let heatAsh = 0;

  switch (weather) {
    case 'clear':
      break;
    case 'mist':
      condensation = (0.28 + alt * 0.16) * shelterMul;
      break;
    case 'fog':
      condensation = (0.58 + alt * 0.22) * shelterMul;
      break;
    case 'rain':
      rainSplash = Math.min(1, (0.34 + rain * 0.56) * shelterMul);
      condensation = (0.22 + rain * 0.16) * shelterMul;
      break;
    case 'storm':
      rainSplash = Math.min(1, (0.58 + rain * 0.42 + alt * 0.12) * shelterMul);
      condensation = (0.3 + rain * 0.18) * shelterMul;
      break;
    case 'blizzard':
      frostTarget = Math.min(1, (0.52 + alt * 0.48) * (isSheltered ? 0.18 : 1.0));
      break;
    case 'ashstorm':
      heatAsh = Math.min(1, (0.52 + alt * 0.38) * shelterMul);
      break;
  }

  return { rainSplash, frostTarget, condensation, heatAsh };
}

export interface BlizzardFrostParams {
  effectiveIntensity: number;
  opacity: number;
  blurRadiusPx: number;
  edgeReach: number;
}

/**
 * Pure scaling curve mapping progressive blizzard frost intensity (0..1) and
 * ice-gust audio surges to shader opacity, frosted-glass edge-blur radius (px),
 * and inward viewport edge reach so environmental hostility reads unmistakably.
 */
export function computeBlizzardFrostParams(
  frostIntensity01: number,
  gustPulse01: number,
): BlizzardFrostParams {
  const effectiveIntensity = Math.max(0, Math.min(1, frostIntensity01 + gustPulse01 * 0.28));
  const opacity = effectiveIntensity <= 0.001 ? 0 : Math.pow(effectiveIntensity, 0.85) * 0.8;
  const blurRadiusPx = effectiveIntensity <= 0.001 ? 0 : effectiveIntensity * 14.5;
  const edgeReach = 0.14 + effectiveIntensity * 0.36;
  return { effectiveIntensity, opacity, blurRadiusPx, edgeReach };
}

export interface PortalClimateLightProfile {
  colorHex: number;
  pulseTintHex: number;
  baseIntensity: number;
  pulseAmp: number;
  pulseFreq: number;
  baseDistance: number;
}

export const PORTAL_CLIMATE_LIGHT_PROFILES: Record<WeatherMode, PortalClimateLightProfile> = {
  clear: {
    colorHex: 0xffcf48, // Warm Golden Alpine Sun
    pulseTintHex: 0xffe999,
    baseIntensity: 19.0,
    pulseAmp: 6.5,
    pulseFreq: 2.2,
    baseDistance: 34,
  },
  mist: {
    colorHex: 0x5eead4, // Highland Jade-Teal Vapor
    pulseTintHex: 0xa7f3d0,
    baseIntensity: 17.5,
    pulseAmp: 5.8,
    pulseFreq: 1.85,
    baseDistance: 32,
  },
  fog: {
    colorHex: 0x93c5fd, // Ethereal Silver-Slate Mist
    pulseTintHex: 0xe0f2fe,
    baseIntensity: 18.5,
    pulseAmp: 6.2,
    pulseFreq: 1.65,
    baseDistance: 34,
  },
  rain: {
    colorHex: 0x3b82f6, // Cobalt Downpour Azure
    pulseTintHex: 0x7dd3fc,
    baseIntensity: 20.5,
    pulseAmp: 7.4,
    pulseFreq: 2.85,
    baseDistance: 35,
  },
  storm: {
    colorHex: 0xa855f7, // Tempest Lightning Violet
    pulseTintHex: 0xf0abfc,
    baseIntensity: 23.0,
    pulseAmp: 9.8,
    pulseFreq: 3.9,
    baseDistance: 38,
  },
  blizzard: {
    colorHex: 0x22d3ee, // Glacial Frost Cyan
    pulseTintHex: 0xcffafe,
    baseIntensity: 24.5,
    pulseAmp: 9.2,
    pulseFreq: 3.25,
    baseDistance: 38,
  },
  ashstorm: {
    colorHex: 0xff6b1a, // Volcanic Magma Orange
    pulseTintHex: 0xfbbf24,
    baseIntensity: 25.0,
    pulseAmp: 9.6,
    pulseFreq: 3.45,
    baseDistance: 38,
  },
};

export interface PortalClimateLightState {
  weather: WeatherMode;
  colorHex: number;
  pulseTintHex: number;
  wave01: number;
  intensity: number;
  distance: number;
}

/**
 * Computes the dynamic pulsing PointLight state for a 3D portal center matched
 * to the active climate (e.g. golden for Clear, cyan for Blizzard, orange for Ashstorm).
 */
export function computePortalClimateLightState(
  weather: WeatherMode,
  elapsedSec: number,
  portalIndex = 0,
  lightningFlash = 0,
): PortalClimateLightState {
  const profile = PORTAL_CLIMATE_LIGHT_PROFILES[weather] ?? PORTAL_CLIMATE_LIGHT_PROFILES.clear;
  const phase = elapsedSec * profile.pulseFreq + portalIndex * 1.15;
  const primaryWave = Math.sin(phase);
  const harmonicWave = Math.sin(phase * 2.15 + 0.6) * 0.32;
  const wave01 = Math.max(0, Math.min(1, 0.5 + (primaryWave + harmonicWave) * 0.38));
  const lightningBoost = weather === 'storm' ? Math.max(0, lightningFlash) * 14.0 : 0;
  const intensity = Number(
    (profile.baseIntensity + (wave01 - 0.5) * 2 * profile.pulseAmp + lightningBoost).toFixed(3),
  );
  const distance = Number((profile.baseDistance + wave01 * 6.5).toFixed(2));

  return {
    weather,
    colorHex: profile.colorHex,
    pulseTintHex: profile.pulseTintHex,
    wave01: Number(wave01.toFixed(4)),
    intensity,
    distance,
  };
}

export interface PortalShiftRippleParams {
  active: boolean;
  progress: number;
  radius: number;
  secondaryRadius: number;
  amplitude: number;
  chromaticAberration: number;
  crestGlow: number;
  primaryColorHex: number;
  secondaryColorHex: number;
}

/**
 * Pure screen-space refractive ripple envelope solver for mission-completion portal shifts.
 * Produces an expanding primary wavefront, a delayed harmonic aftershock ring, smooth
 * attack/decay refraction amplitude, and chromatic crest glow matching DESIGN.md accents.
 */
export function computePortalShiftRippleParams(
  progress01: number,
  intensity = 1,
  soulAwarded = false,
): PortalShiftRippleParams {
  const p = Math.max(0, Math.min(1, progress01));
  const clampedIntensity = Math.max(0, Math.min(1.5, intensity));
  const primaryColorHex = soulAwarded ? 0xf2c14e : 0x58e1ff;
  const secondaryColorHex = soulAwarded ? 0xc084fc : 0x3de095;

  if (p <= 0.0001 || p >= 0.9999 || clampedIntensity <= 0.0001) {
    return {
      active: false,
      progress: p,
      radius: p >= 0.9999 ? 1.48 : 0.02,
      secondaryRadius: p >= 0.9999 ? 1.36 : 0,
      amplitude: 0,
      chromaticAberration: 0,
      crestGlow: 0,
      primaryColorHex,
      secondaryColorHex,
    };
  }

  // Smooth cubic-like ease-out expansion across the full viewport diagonal
  const eased = 1 - Math.pow(1 - p, 2.15);
  const radius = Number((0.02 + eased * 1.46).toFixed(4));

  // Delayed secondary harmonic aftershock wave trailing behind the primary front
  const secondaryP = Math.max(0, Math.min(1, (p - 0.14) / 0.86));
  const secondaryEased = secondaryP > 0 ? 1 - Math.pow(1 - secondaryP, 2.0) : 0;
  const secondaryRadius = Number((secondaryEased * 1.36).toFixed(4));

  // Fast tactile attack (0 -> 0.11) followed by graceful exponential-like decay to 0
  const attack = Math.min(1, p / 0.11);
  const decay = Math.pow(1 - p, 1.65);
  const envelope = attack * decay;

  const amplitude = Number((0.044 * clampedIntensity * envelope).toFixed(5));
  const chromaticAberration = Number((amplitude * 0.58).toFixed(5));
  const crestGlow = Number(Math.min(1, 0.94 * clampedIntensity * attack * Math.pow(1 - p, 1.25)).toFixed(4));

  return {
    active: true,
    progress: Number(p.toFixed(4)),
    radius,
    secondaryRadius,
    amplitude,
    chromaticAberration,
    crestGlow,
    primaryColorHex,
    secondaryColorHex,
  };
}

export interface FpvCameraPoseParams {
  eyeHeight: number;
  forwardOffset: number;
  lookAheadDist: number;
  headBobY: number;
  bankRollRad: number;
  fovDeg: number;
}

/**
 * Pure First-Person View (FPV) camera pose solver scaled across all 12 Serpent-to-Human
 * evolution stages. Starts at predatory serpent eye-level (~0.92m) and rises to upright
 * Naga (~1.5m) and Ascended Human eye-level (~2.02m), with speed-driven stride/slither bob,
 * subtle carving bank roll, and boost FOV expansion.
 */
export function computeFpvCameraPose(
  evolutionLevel: number,
  speedRatio: number,
  boostActive: boolean,
  elapsedSec: number,
  steerNorm = 0,
): FpvCameraPoseParams {
  const stage = getStageForLevel(evolutionLevel);
  const clampedSpeed = Math.max(0, Math.min(1.6, speedRatio));
  const clampedSteer = Math.max(-1, Math.min(1, steerNorm));

  // Eye height rises naturally as the serpent evolves upright into a Naga & Ascended Human
  const eyeHeight = Number(
    (0.92 + stage.nagaTorsoBlend * 0.56 + stage.legsBlend * 0.54).toFixed(3),
  );
  // Sit slightly forward of the head/neck pivot so the avatar's body never clips the near plane,
  // while keeping the Half-Human right-hand Runic Hand Cannon visible in the lower-right foreground
  const forwardOffset = Number((stage.humanFaceBlend > 0.25 ? 0.32 : 0.48).toFixed(3));
  const lookAheadDist = 14.5;

  // Organic slither/stride head-bob
  const bobFreq = stage.legsBlend > 0.3 ? 8.2 : 6.4;
  const bobAmp = (stage.legsBlend > 0.3 ? 0.068 : 0.045) * (0.25 + clampedSpeed * 0.75);
  const headBobY = Number((Math.sin(elapsedSec * bobFreq) * bobAmp).toFixed(4));

  // Subtle carving bank roll into mountain switchbacks
  const bankRollRad = Number((-clampedSteer * 0.068 * (0.45 + clampedSpeed * 0.55)).toFixed(4));
  const fovDeg = boostActive ? 85 : 76;

  return {
    eyeHeight,
    forwardOffset,
    lookAheadDist,
    headBobY,
    bankRollRad,
    fovDeg,
  };
}

export interface SnakePose3D {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  heading: number;
}

export interface RenderSnakeState {
  head: SnakePose3D;
  segments: SnakePose3D[];
  boostActive: boolean;
  speedRatio: number;
  traversalStrain?: number;
  steerRateNorm?: number;
  traversalClimate?: WeatherMode;
}

interface BurstParticle {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  life: number;
  scale: number;
  color: THREE.Color;
}

interface MistParticle {
  x: number;
  z: number;
  yOffset: number;
  driftX: number;
  driftZ: number;
  phase: number;
}

interface RainDrop {
  x: number;
  y: number;
  z: number;
  speed: number;
  len: number;
}

interface RainSplash {
  active: boolean;
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  age: number;
  life: number;
  maxScale: number;
}

interface WeatherAtmosphere {
  fogDensity: number;
  skyHex: number;
  fogHex: number;
  sunScale: number;
  hemiScale: number;
  rimScale: number;
  exposure: number;
  mistOpacity: number;
  mistSize: number;
  mistTint: number;
  // Dynamic GPU climate particle shader parameters
  particleOpacity: number;
  particleSize: number;
  particleWindX: number;
  particleWindZ: number;
  particleVelY: number;
  particleColorA: number;
  particleColorB: number;
  particleStyle: number; // 0 = mist/mote, 1 = blizzard snowflake, 2 = ash & ember, 3 = storm spark/spray
  overlayTint: number;
}

const WEATHER_PRESETS: Record<BiomeId, Record<WeatherMode, WeatherAtmosphere>> = {
  mountain: {
    clear: {
      fogDensity: 0.0038,
      skyHex: 0x2c5680,
      fogHex: 0x426c96,
      sunScale: 1.06,
      hemiScale: 1.0,
      rimScale: 1.0,
      exposure: 1.08,
      mistOpacity: 0.0,
      mistSize: 15,
      mistTint: 0xdbeeff,
      particleOpacity: 0.22,
      particleSize: 2.2,
      particleWindX: 0.8,
      particleWindZ: 0.3,
      particleVelY: 0.35,
      particleColorA: 0xe6f6ff,
      particleColorB: 0xfff0c2,
      particleStyle: 0,
      overlayTint: 0x8cc8ff,
    },
    mist: {
      fogDensity: 0.0084,
      skyHex: 0x4b6a82,
      fogHex: 0x6d8aa0,
      sunScale: 0.82,
      hemiScale: 1.02,
      rimScale: 0.86,
      exposure: 1.03,
      mistOpacity: 0.32,
      mistSize: 18,
      mistTint: 0xdcebf7,
      particleOpacity: 0.42,
      particleSize: 3.0,
      particleWindX: 2.2,
      particleWindZ: 0.8,
      particleVelY: -0.45,
      particleColorA: 0xdceeff,
      particleColorB: 0x9fc4de,
      particleStyle: 0,
      overlayTint: 0x9ec0d9,
    },
    fog: {
      fogDensity: 0.0215,
      skyHex: 0x718594,
      fogHex: 0x899ba8,
      sunScale: 0.38,
      hemiScale: 1.15,
      rimScale: 0.48,
      exposure: 0.96,
      mistOpacity: 0.56,
      mistSize: 26,
      mistTint: 0xd9e3eb,
      particleOpacity: 0.58,
      particleSize: 4.4,
      particleWindX: 1.5,
      particleWindZ: -0.6,
      particleVelY: -0.25,
      particleColorA: 0xd8e4ed,
      particleColorB: 0x9fb2bf,
      particleStyle: 0,
      overlayTint: 0xb7cad8,
    },
    rain: {
      fogDensity: 0.0135,
      skyHex: 0x2c4054,
      fogHex: 0x42586e,
      sunScale: 0.46,
      hemiScale: 0.9,
      rimScale: 0.68,
      exposure: 0.94,
      mistOpacity: 0.28,
      mistSize: 17,
      mistTint: 0xb7cadc,
      particleOpacity: 0.65,
      particleSize: 2.8,
      particleWindX: -5.4,
      particleWindZ: -1.8,
      particleVelY: -13.5,
      particleColorA: 0xcbe8ff,
      particleColorB: 0x7cb6e6,
      particleStyle: 3,
      overlayTint: 0x5c8ab5,
    },
    storm: {
      fogDensity: 0.0185,
      skyHex: 0x162233,
      fogHex: 0x24364d,
      sunScale: 0.3,
      hemiScale: 0.72,
      rimScale: 0.95,
      exposure: 0.9,
      mistOpacity: 0.4,
      mistSize: 21,
      mistTint: 0x8ea7c2,
      particleOpacity: 0.88,
      particleSize: 3.4,
      particleWindX: -12.5,
      particleWindZ: -4.2,
      particleVelY: -22.0,
      particleColorA: 0xc8ebff,
      particleColorB: 0x6ec3ff,
      particleStyle: 3,
      overlayTint: 0x3b6fa3,
    },
    blizzard: {
      fogDensity: 0.0255,
      skyHex: 0x9bb7cc,
      fogHex: 0xbcd4e6,
      sunScale: 0.42,
      hemiScale: 1.24,
      rimScale: 0.78,
      exposure: 1.0,
      mistOpacity: 0.58,
      mistSize: 24,
      mistTint: 0xeaf6ff,
      particleOpacity: 0.96,
      particleSize: 4.5,
      particleWindX: -15.5,
      particleWindZ: -5.5,
      particleVelY: -8.5,
      particleColorA: 0xffffff,
      particleColorB: 0xbde7ff,
      particleStyle: 1,
      overlayTint: 0xd9f2ff,
    },
    ashstorm: {
      fogDensity: 0.0235,
      skyHex: 0x3d1c16,
      fogHex: 0x5c2a1e,
      sunScale: 0.44,
      hemiScale: 0.86,
      rimScale: 1.15,
      exposure: 0.94,
      mistOpacity: 0.52,
      mistSize: 23,
      mistTint: 0x8f503c,
      particleOpacity: 0.95,
      particleSize: 4.2,
      particleWindX: 9.8,
      particleWindZ: 3.6,
      particleVelY: 4.6,
      particleColorA: 0xff8a3d,
      particleColorB: 0x3c2c28,
      particleStyle: 2,
      overlayTint: 0xff6229,
    },
  },
  jungle: {
    clear: {
      fogDensity: 0.0046,
      skyHex: 0x1a423c,
      fogHex: 0x23524b,
      sunScale: 1.05,
      hemiScale: 1.0,
      rimScale: 1.0,
      exposure: 1.08,
      mistOpacity: 0.0,
      mistSize: 15,
      mistTint: 0xd4f5ea,
      particleOpacity: 0.28,
      particleSize: 2.4,
      particleWindX: 0.6,
      particleWindZ: 0.4,
      particleVelY: 0.45,
      particleColorA: 0xaefce0,
      particleColorB: 0xffe999,
      particleStyle: 0,
      overlayTint: 0x56d9a8,
    },
    mist: {
      fogDensity: 0.0092,
      skyHex: 0x2b5752,
      fogHex: 0x41726c,
      sunScale: 0.82,
      hemiScale: 1.02,
      rimScale: 0.88,
      exposure: 1.02,
      mistOpacity: 0.34,
      mistSize: 19,
      mistTint: 0xd4f0e7,
      particleOpacity: 0.44,
      particleSize: 3.2,
      particleWindX: 2.0,
      particleWindZ: 0.9,
      particleVelY: -0.35,
      particleColorA: 0xcff7e9,
      particleColorB: 0x88c7b6,
      particleStyle: 0,
      overlayTint: 0x7ac7b4,
    },
    fog: {
      fogDensity: 0.022,
      skyHex: 0x4c6e69,
      fogHex: 0x658782,
      sunScale: 0.36,
      hemiScale: 1.16,
      rimScale: 0.48,
      exposure: 0.95,
      mistOpacity: 0.58,
      mistSize: 26,
      mistTint: 0xcce3dd,
      particleOpacity: 0.6,
      particleSize: 4.5,
      particleWindX: 1.4,
      particleWindZ: -0.5,
      particleVelY: -0.2,
      particleColorA: 0xcde6df,
      particleColorB: 0x8ab0a7,
      particleStyle: 0,
      overlayTint: 0x99bfb6,
    },
    rain: {
      fogDensity: 0.0142,
      skyHex: 0x183032,
      fogHex: 0x2b4b4d,
      sunScale: 0.45,
      hemiScale: 0.9,
      rimScale: 0.68,
      exposure: 0.93,
      mistOpacity: 0.3,
      mistSize: 17,
      mistTint: 0xaad0cc,
      particleOpacity: 0.68,
      particleSize: 2.9,
      particleWindX: -5.2,
      particleWindZ: -2.0,
      particleVelY: -14.0,
      particleColorA: 0xc4f2ee,
      particleColorB: 0x67b5b0,
      particleStyle: 3,
      overlayTint: 0x428f8b,
    },
    storm: {
      fogDensity: 0.0195,
      skyHex: 0x102126,
      fogHex: 0x1d353b,
      sunScale: 0.28,
      hemiScale: 0.72,
      rimScale: 0.96,
      exposure: 0.89,
      mistOpacity: 0.42,
      mistSize: 22,
      mistTint: 0x7ca6ab,
      particleOpacity: 0.9,
      particleSize: 3.5,
      particleWindX: -12.8,
      particleWindZ: -4.5,
      particleVelY: -22.5,
      particleColorA: 0xc2f6ff,
      particleColorB: 0x52c7d9,
      particleStyle: 3,
      overlayTint: 0x2f7d8f,
    },
    blizzard: {
      fogDensity: 0.025,
      skyHex: 0x7da3a8,
      fogHex: 0xa2c6cc,
      sunScale: 0.42,
      hemiScale: 1.22,
      rimScale: 0.8,
      exposure: 0.99,
      mistOpacity: 0.56,
      mistSize: 24,
      mistTint: 0xe3f7fa,
      particleOpacity: 0.95,
      particleSize: 4.5,
      particleWindX: -15.0,
      particleWindZ: -5.2,
      particleVelY: -8.4,
      particleColorA: 0xffffff,
      particleColorB: 0xb2ecf5,
      particleStyle: 1,
      overlayTint: 0xcbf2fa,
    },
    ashstorm: {
      fogDensity: 0.024,
      skyHex: 0x3b1a14,
      fogHex: 0x59291c,
      sunScale: 0.42,
      hemiScale: 0.85,
      rimScale: 1.15,
      exposure: 0.93,
      mistOpacity: 0.54,
      mistSize: 23,
      mistTint: 0x8f4e39,
      particleOpacity: 0.95,
      particleSize: 4.2,
      particleWindX: 9.6,
      particleWindZ: 3.4,
      particleVelY: 4.8,
      particleColorA: 0xff8533,
      particleColorB: 0x382824,
      particleStyle: 2,
      overlayTint: 0xff5e26,
    },
  },
};

const MAX_SNAKE_SEGMENTS = 120;
const MAX_BURST_PARTICLES = 180;
const MAX_COLLECTIBLES = 42;
const MAX_ROLLING_BOULDERS = 24;
const MAX_PROJECTILES = 56;
const MAX_SHOCKWAVES = 14;
const MAX_FISSURES = 10;

// Scratch objects reused per frame (zero per-frame heap allocation)
const _vec3A = new THREE.Vector3();
const _vec3B = new THREE.Vector3();
const _up = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _basisMat = new THREE.Matrix4();
const _mat4 = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _euler = new THREE.Euler();
const _color = new THREE.Color();
const _targetSkyColor = new THREE.Color();
const _targetFogColor = new THREE.Color();
const _targetMistColor = new THREE.Color();
const _targetSunColor = new THREE.Color();
const _targetHemiSkyColor = new THREE.Color();
const _targetHemiGroundColor = new THREE.Color();
const _targetRimColor = new THREE.Color();
const _levelTintColor = new THREE.Color();
const _peakTintColor = new THREE.Color();
const _yAxis = new THREE.Vector3(0, 1, 0);

export class WorldEngine {
  public readonly container: HTMLElement;
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly isSoftwareGl: boolean;

  private readonly worldRoot = new THREE.Group();
  private readonly envGroup = new THREE.Group();
  private readonly propsGroup = new THREE.Group();
  private readonly snakeGroup = new THREE.Group();
  private readonly collectiblesGroup = new THREE.Group();
  private readonly bouldersGroup = new THREE.Group();
  private readonly beastsGroup = new THREE.Group();
  private readonly combatFxGroup = new THREE.Group();
  private readonly lastSnakeHeadPos = new THREE.Vector3(0, 0, 4);
  private readonly evoExplosionGroup = new THREE.Group();
  private readonly landmarksGroup = new THREE.Group();
  private readonly weatherGroup = new THREE.Group();

  private readonly maxAnisotropy: number;
  private biome: BiomeId = 'mountain';
  private weather: WeatherMode = 'mist';
  private activeEvolutionLevel = 1;

  // Terrain mesh (also raycast target in Builder mode)
  private terrainMesh: THREE.Mesh | null = null;
  private naturalObstacles: WorldObstacle[] = [];

  // Lighting & Cascaded Shadow Maps (CSM)
  private csm: CSM | null = null;
  private fallbackSunLight: THREE.DirectionalLight | null = null;
  private lastCsmFov = 58;
  private baseSunIntensity = 2.55;
  private baseHemiIntensity = 0.9;
  private baseRimIntensity = 0.58;
  private hemiLight!: THREE.HemisphereLight;
  private rimLight!: THREE.DirectionalLight;
  private waterMeshes: THREE.Mesh[] = [];

  // Ambient floating particles (snowflakes / jungle fireflies)
  private ambientMotes: THREE.Points | null = null;
  private ambientMotePositions: Float32Array | null = null;

  // Procedural Weather System (drifting mist/fog puffs, slanted light rain, ground splashes)
  private mistTexture!: THREE.CanvasTexture;
  private mistPoints!: THREE.Points;
  private mistMat!: THREE.PointsMaterial;
  private mistPositions!: Float32Array;
  private mistParticles: MistParticle[] = [];

  private rainLines!: THREE.LineSegments;
  private rainMat!: THREE.LineBasicMaterial;
  private rainPositions!: Float32Array;
  private rainDrops: RainDrop[] = [];
  private rainCyclePhase = Math.PI * 0.45;
  private liveRainIntensity = 0;

  private splashInstanced!: THREE.InstancedMesh;
  private splashMat!: THREE.MeshBasicMaterial;
  private rainSplashes: RainSplash[] = [];
  private splashCursor = 0;
  private weatherNormalScratch = { x: 0, y: 1, z: 0 };

  // GPU-driven Dynamic Weather Particle System (snowflakes, ash/embers, storm spray, mist motes)
  private climateParticles!: THREE.Points;
  private climateParticleMat!: THREE.ShaderMaterial;
  // 12-Peak Elemental Weather Particle System (falling petals, snowflakes, embers, wisps, celestial starlight)
  private peakElementalParticles!: PeakElementalParticleSystem;
  private readonly peakWeatherScratch = createPeakWeatherSample();
  private peakLightningTimer = 4.2;

  // Fullscreen Three.js ShaderMaterial Atmospheric Climate Overlay
  private overlayScene!: THREE.Scene;
  private overlayCamera!: THREE.OrthographicCamera;
  private weatherOverlayMesh!: THREE.Mesh;
  private weatherOverlayMat!: THREE.ShaderMaterial;
  private weatherShiftPulse = 0;
  private lightningFlash = 0;
  private lightningTimer = 3.2;
  private pendingLightningStrike = 0;

  // Audio-Synchronized Weather Screen-Space VFX (lens raindrop splashes, crystalline frost, mist condensation, ash cinders)
  private weatherAltitudeNorm = 0.2;
  private weatherSheltered = false;
  private blizzardExposure = 0;
  private screenFrostLevel = 0;
  private frostGustPulse = 0;
  private frostBiasX = 0;
  private condensationLevel = 0;
  private ashCinderPulse = 0;
  private ashBiasX = 0;
  private rainSprayPulse = 0;
  private screenDropletSpawnAccum = 0;
  private screenDropletCursor = 0;
  private screenDropletUniforms: THREE.Vector4[] = Array.from({ length: 12 }, () => new THREE.Vector4(0.5, 0.5, 0.02, 0));
  private screenDropletMeta: Array<{
    active: boolean;
    age: number;
    life: number;
    slideSpeed: number;
    driftX: number;
  }> = Array.from({ length: 12 }, () => ({
    active: false,
    age: 0,
    life: 1.5,
    slideSpeed: 0.04,
    driftX: 0,
  }));

  // Dedicated Shader-Based Screen Frost Edge-Blur Overlay (uses FramebufferTexture for real frosted-glass blur)
  private frostOverlayScene!: THREE.Scene;
  private frostOverlayMesh!: THREE.Mesh;
  private frostOverlayMat!: THREE.ShaderMaterial;
  private frostFrameTexture: THREE.FramebufferTexture | null = null;
  private frostBufferSize = new THREE.Vector2(0, 0);
  private frostSizeScratch = new THREE.Vector2(0, 0);

  // Dedicated Shader-Based Dimensional Portal Shift Screen Ripple Pass (uses FramebufferTexture)
  private portalRippleOverlayScene!: THREE.Scene;
  private portalRippleOverlayMesh!: THREE.Mesh;
  private portalRippleOverlayMat!: THREE.ShaderMaterial;
  private portalRippleActive = false;
  private portalRippleElapsed = 0;
  private portalRippleDuration = 1.48;
  private portalRippleIntensity = 1.0;
  private portalRippleSoulAwarded = false;
  private portalRippleColorAScratch = new THREE.Color(0x58e1ff);
  private portalRippleColorBScratch = new THREE.Color(0x3de095);

  // Cinematic Photo Mode: Depth of Field (DepthTexture) + Color Grading Shader Pass
  private photoModeState: PhotoModeState | null = null;
  private photoPostScene!: THREE.Scene;
  private photoPostMesh!: THREE.Mesh;
  private photoPostMat!: THREE.ShaderMaterial;
  private photoRenderTarget: THREE.WebGLRenderTarget | null = null;
  private photoTargetSize = new THREE.Vector2(0, 0);

  // Soul Clan Skill VFX: temporary purple screen-space distortion + 3D vortex particle burst
  private soulSkillPulse = 0;
  private soulSkillPhase = 0;
  private soulSkillPower = 0;
  private soulVortexPoints!: THREE.Points;
  private soulVortexMat!: THREE.PointsMaterial;
  private soulVortexPositions!: Float32Array;
  private soulVortexColors!: Float32Array;
  private soulVortexParticles: Array<{
    active: boolean;
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    originX: number;
    originZ: number;
    swirlSpeed: number;
    age: number;
    life: number;
    r: number;
    g: number;
    b: number;
  }> = [];
  private soulVortexRingMesh!: THREE.Mesh;
  private soulVortexRingMat!: THREE.MeshBasicMaterial;
  private soulVortexRingAge = 0;
  private soulVortexRingLife = 0;
  private soulVortexRingMaxRadius = 6;
  private soulVortexRingOrigin = new THREE.Vector3();

  // Snake & 12-Stage Ascension Human Avatar visuals
  private snakeHeadGroup!: THREE.Group;
  private snakeTongue!: THREE.Group;
  private snakeHeadMat!: THREE.MeshStandardMaterial;
  private snakeLeftHorn!: THREE.Mesh;
  private snakeRightHorn!: THREE.Mesh;
  private snakeCrown!: THREE.Mesh;
  private snakeBodyPool: THREE.Group[] = [];
  private snakeBodyMat!: THREE.MeshStandardMaterial;
  private snakeCrestMat!: THREE.MeshStandardMaterial;
  private snakeBellyMat!: THREE.MeshStandardMaterial;
  private ascensionRig!: AscensionAvatarRig;
  private playerAuraRig!: PlayerAuraRig;
  private qiAuraParticles!: QiAuraParticleSystem;
  private readonly qiAuraTrailScratch: THREE.Vector3[] = Array.from({ length: 8 }, () => new THREE.Vector3());
  private qiAuraCastSurge = 0;
  private elementalBursts!: ElementalSpellBurstSystem;
  private traversalWakeRig!: TraversalWakeRig;
  private gaitPhase = 0;
  private snakeScaleMap!: THREE.Texture;
  private contactShadowMap!: THREE.Texture;

  // Dynamic world collectibles (14+ simultaneously across mountains)
  private collectiblePool: Array<{
    group: THREE.Group;
    golden: boolean;
    active: boolean;
  }> = [];

  // Dynamic rolling mountain boulders
  private rollingBoulderPool: THREE.Group[] = [];

  // Dynamic wild mountain beasts, Soul Clan ghosts & magical combat FX pools
  private beastPools: Record<BeastKind, BeastRig[]> = {
    wolf: [],
    boar: [],
    eagle: [],
    guardian: [],
    wraith: [],
    soul_elder: [],
  };
  private soulSentryPool: SoulSentryRig[] = [];
  private stealthCloakBlend = 0;
  private groundFissurePool: GroundFissureRig[] = [];
  private projectilePool: Array<{
    group: THREE.Group;
    coreMat: THREE.MeshBasicMaterial;
    haloMat: THREE.MeshBasicMaterial;
  }> = [];
  private shockwavePool: Array<{
    group: THREE.Group;
    ringMat: THREE.MeshBasicMaterial;
    discMat: THREE.MeshBasicMaterial;
  }> = [];

  // Landmark shrines on the 5 mountain peaks
  private landmarkVisuals: Array<{
    id: string;
    group: THREE.Group;
    crystal: THREE.Mesh;
    ring: THREE.Mesh;
    beam: THREE.Mesh;
  }> = [];

  // Animated player-placed props
  private animatedTotems: Array<{ core: THREE.Object3D; ring: THREE.Object3D; baseY: number }> = [];
  private animatedPortals: Array<{
    portalId: string;
    root: THREE.Group;
    halo: THREE.Object3D;
    innerWheel?: THREE.Object3D | null;
    orbitGroup?: THREE.Object3D | null;
    skyBeam?: THREE.Object3D | null;
    climateLight?: THREE.PointLight | null;
    climateCore?: THREE.Mesh | null;
    vortexMat?: THREE.ShaderMaterial | null;
    particleMat?: THREE.ShaderMaterial | null;
    shockwaveRing?: THREE.Mesh | null;
    ringMat?: THREE.MeshStandardMaterial | null;
    innerRingMat?: THREE.MeshStandardMaterial | null;
    s1: THREE.Object3D;
    s2: THREE.Object3D;
    screen?: THREE.Object3D | null;
    crest?: THREE.Object3D | null;
    spinAngle: number;
    innerSpinAngle: number;
    orbitAngle: number;
  }> = [];
  private portalActivations = new Map<string, PortalActivationSnapshot>();
  private animatedBoosts: Array<{ core: THREE.Object3D; ring: THREE.Object3D }> = [];
  private portalCanvasA: HTMLCanvasElement | null = null;
  private portalCanvasB: HTMLCanvasElement | null = null;
  private portalTexA: THREE.CanvasTexture | null = null;
  private portalTexB: THREE.CanvasTexture | null = null;

  // Periodic Sovereign "Global Ranking" Portal (pooled 12-part 3D archway)
  private globalRankingPortalRoot: THREE.Group | null = null;
  private globalRankingPortalParts: {
    outerHalo: THREE.Object3D | null;
    innerHalo: THREE.Object3D | null;
    orbitGroup: THREE.Object3D | null;
    crownSpire: THREE.Object3D | null;
    crownRing: THREE.Object3D | null;
    skyBeam: THREE.Mesh | null;
    auraRing: THREE.Mesh | null;
    portalLight: THREE.PointLight | null;
    pillarCapL: THREE.Object3D | null;
    pillarCapR: THREE.Object3D | null;
    screenMesh: THREE.Mesh | null;
  } | null = null;
  private globalRankingPortalScale = 0.001;
  private globalRankingCanvas: HTMLCanvasElement | null = null;
  private globalRankingTex: THREE.CanvasTexture | null = null;
  private globalRankingTexAccum = 0;

  // Spectral Soul Echo Arena Coliseum + Translucent Ghost Serpent Visual Rig
  private soulEchoArenaRig: {
    root: THREE.Group;
    arenaGroup: THREE.Group;
    floorDisc: THREE.Mesh;
    floorMat: THREE.MeshBasicMaterial;
    outerRing: THREE.Mesh;
    outerRingMat: THREE.MeshBasicMaterial;
    innerSigilRing: THREE.Mesh;
    innerSigilMat: THREE.MeshBasicMaterial;
    barrierWall: THREE.Mesh;
    barrierWallMat: THREE.MeshBasicMaterial;
    pylons: Array<{
      group: THREE.Group;
      angle: number;
      crystal: THREE.Mesh;
      crystalMat: THREE.MeshStandardMaterial;
      beam: THREE.Mesh;
      beamMat: THREE.MeshBasicMaterial;
    }>;
    ghostHeadGroup: THREE.Group;
    ghostHeadMat: THREE.MeshStandardMaterial;
    ghostHornMat: THREE.MeshStandardMaterial;
    ghostEyeMat: THREE.MeshBasicMaterial;
    ghostCrownRing: THREE.Mesh;
    ghostCrownMat: THREE.MeshBasicMaterial;
    ghostLight: THREE.PointLight;
    trailMeshes: THREE.Mesh[];
    trailMats: THREE.MeshStandardMaterial[];
    cachedCenterX: number;
    cachedCenterZ: number;
    cachedBiome: BiomeId | null;
  } | null = null;

  // Builder hover ghost & raycaster
  private hoverGhost!: THREE.Group;
  private boundaryRing!: THREE.Mesh;
  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();

  // Burst particles (pooled InstancedMesh)
  private burstInstanced!: THREE.InstancedMesh;
  private burstParticles: BurstParticle[] = [];

  // Floating 3D Combat & Qi Absorption Billboard Text (pooled THREE.Sprite)
  private combatText!: CombatTextBillboardSystem;

  // Celebratory Evolution Tier-Up WebGL Particle Explosion (single-draw-call GPU BufferGeometry)
  private sparkGlowMap!: THREE.CanvasTexture;
  private breakthroughParticles!: BreakthroughParticleSystem;

  // Camera state
  private cameraTargetPos = new THREE.Vector3(0, 14, 24);
  private cameraLookAt = new THREE.Vector3(0, 6, -24);
  private currentLookAt = new THREE.Vector3(0, 6, -24);
  private smoothHeading = Math.PI; // facing -Z toward Grand Glacier Peak
  private titleOrbitAngle = 0.25;
  private builderYaw = 0.4;
  private builderPitch = 0.92;
  private builderDist = 82;
  private builderFocus = new THREE.Vector3(0, 8, -12);
  private readonly cameraShake = new CameraShake();

  // Half-human hand cannon procedural weapon recoil & 2D screen-space camera shake state
  private gunRecoil = 0;
  private gunRecoilVel = 0;
  private gunTwist = 0;
  private gunTwistVel = 0;
  private gunBlowback = 0;
  private gunBlowbackVel = 0;
  private gunSlideKick = 0;
  private gunHammerKick = 0;
  private gunTriggerPull = 0;
  private gunFlashTimer = 0;
  private gunCamKick = 0;
  private gunScreenShakeX = 0;
  private gunScreenShakeY = 0;
  private gunScreenShakeVelX = 0;
  private gunScreenShakeVelY = 0;
  private gunScreenRoll = 0;
  private gunScreenRollVel = 0;
  private fpvBankRoll = 0;
  private gunScreenFovKick = 0;
  private gunScreenPulse = 0;
  private gunShotParity = 1;

  // Loop & XR state
  private running = false;
  private frameId = 0;
  private lastTickPerf = 0;
  private elapsed = 0;
  private onFrameCallback: ((dt: number) => void) | null = null;
  private xrActive = false;

  constructor(container: HTMLElement) {
    this.container = container;
    this.isSoftwareGl = WorldEngine.detectSoftwareWebGL();

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
      alpha: false,
    });
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(
      container.clientWidth || window.innerWidth,
      container.clientHeight || window.innerHeight,
    );
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    container.appendChild(this.renderer.domElement);

    this.maxAnisotropy = Math.min(this.renderer.capabilities.getMaxAnisotropy(), 8);

    this.scene = new THREE.Scene();

    // Procedural IBL reflection environment on all devices (guarded for restricted GPUs)
    try {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      this.scene.environmentIntensity = 0.42;
      pmrem.dispose();
    } catch {
      this.scene.environment = null;
    }

    this.camera = new THREE.PerspectiveCamera(
      58,
      (container.clientWidth || window.innerWidth) /
        Math.max(1, container.clientHeight || window.innerHeight),
      0.2,
      1500,
    );
    this.camera.position.set(0, 18, 26);

    this.scene.add(this.worldRoot);
    this.worldRoot.add(
      this.envGroup,
      this.landmarksGroup,
      this.propsGroup,
      this.collectiblesGroup,
      this.bouldersGroup,
      this.beastsGroup,
      this.combatFxGroup,
      this.evoExplosionGroup,
      this.snakeGroup,
      this.weatherGroup,
    );

    this.snakeScaleMap = createSnakeScaleTexture(this.maxAnisotropy);
    this.contactShadowMap = createContactShadowTexture();
    this.mistTexture = createMistTexture();
    this.sparkGlowMap = createSparkGlowTexture();

    this.initLighting();
    this.initSnakeVisuals();
    this.initCombatFxPools();
    this.initBuilderHelpers();
    this.initBurstParticles();
    this.combatText = new CombatTextBillboardSystem(this.maxAnisotropy);
    this.scene.add(this.combatText.group);
    this.initSoulSkillEffect();
    this.initEvolutionExplosion();
    this.initWeatherSystem();
    this.setBiome('mountain');
    this.applyWeatherImmediate();

    window.addEventListener('resize', this.handleResize);
  }

  private static detectSoftwareWebGL(): boolean {
    try {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2') || c.getContext('webgl');
      if (!gl) return true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const rendererName = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|Software|Mesa OffScreen/i.test(rendererName);
    } catch {
      return false;
    }
  }

  public getNaturalObstacles(): WorldObstacle[] {
    return this.naturalObstacles;
  }

  private getModelResources(): ModelResources {
    return {
      scaleMap: this.snakeScaleMap,
      contactShadow: this.contactShadowMap,
      biome: this.biome,
      castShadows: !this.isSoftwareGl,
    };
  }

  private initLighting(): void {
    this.hemiLight = new THREE.HemisphereLight(0xa3d4ff, 0x263544, 0.92);
    this.scene.add(this.hemiLight);

    if (!this.isSoftwareGl) {
      // High-quality 4-cascade 2048px Cascaded Shadow Maps for crisp close-up snake shadows
      // and sweeping mountain ridge, tree, and boulder shadows across the entire valley
      try {
        this.csm = new CSM({
          camera: this.camera,
          parent: this.scene,
          cascades: 4,
          maxFar: 220,
          mode: 'practical',
          shadowMapSize: 2048,
          shadowBias: -0.00022,
          lightDirection: new THREE.Vector3(-0.62, -0.68, -0.39).normalize(),
          lightIntensity: 2.5,
          lightNear: 1,
          lightFar: 520,
          lightMargin: 120,
        });
        this.csm.fade = true;
        this.configureCsmCascadeBiases();
        this.csm.updateFrustums();
        this.lastCsmFov = this.camera.fov;
      } catch {
        this.csm = null;
        this.fallbackSunLight = new THREE.DirectionalLight(0xffe7cf, 2.45);
        this.fallbackSunLight.position.set(36, 58, 28);
        this.scene.add(this.fallbackSunLight);
        this.scene.add(this.fallbackSunLight.target);
      }
    } else {
      // Lightweight fallback sun for software WebGL where shadow maps are disabled
      this.fallbackSunLight = new THREE.DirectionalLight(0xffe7cf, 2.45);
      this.fallbackSunLight.position.set(36, 58, 28);
      this.scene.add(this.fallbackSunLight);
      this.scene.add(this.fallbackSunLight.target);
    }

    this.rimLight = new THREE.DirectionalLight(0x88ccff, 0.58);
    this.rimLight.position.set(-42, 24, -36);
    this.rimLight.castShadow = false;
    this.scene.add(this.rimLight);
  }

  private configureCsmCascadeBiases(): void {
    if (!this.csm) return;
    // Progressive per-cascade bias: tight near snake for grounded contact, smooth on distant cliffs
    const biases = [-0.00016, -0.00024, -0.00034, -0.00046];
    const normalBiases = [0.022, 0.042, 0.068, 0.095];
    const radii = [1.5, 1.8, 2.1, 2.4];

    this.csm.lights.forEach((light, i) => {
      light.shadow.bias = biases[i] ?? -0.0003;
      light.shadow.normalBias = normalBiases[i] ?? 0.05;
      light.shadow.radius = radii[i] ?? 1.8;
    });
  }

  /**
   * Registers all lit PBR materials under an Object3D subtree with CSM once.
   */
  private registerCsmMaterials(root: THREE.Object3D): void {
    if (!this.csm) return;
    const csm = this.csm;
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh || !mesh.material) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) {
        if (
          (mat as THREE.MeshStandardMaterial).isMeshStandardMaterial ||
          (mat as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial
        ) {
          if (!csm.shaders.has(mat)) {
            csm.setupMaterial(mat);
          }
        }
      }
    });
  }

  /**
   * Unregisters materials from CSM shader map and disposes geometries/materials in a group.
   */
  private disposeGroupWithCsm(group: THREE.Group): void {
    group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh || (obj as THREE.Points).isPoints) {
        const m = obj as THREE.Mesh;
        m.geometry?.dispose();
        if (Array.isArray(m.material)) {
          m.material.forEach((mat) => {
            this.csm?.shaders.delete(mat);
            mat.dispose();
          });
        } else if (m.material) {
          this.csm?.shaders.delete(m.material);
          m.material.dispose();
        }
      }
    });
    group.clear();
  }

  private initSnakeVisuals(): void {
    const res = this.getModelResources();
    const head = createSerpentHead(res);
    this.snakeHeadGroup = head.group;
    this.snakeTongue = head.tongue;
    this.snakeHeadMat = head.headMat;
    this.snakeLeftHorn = head.leftHorn;
    this.snakeRightHorn = head.rightHorn;
    this.snakeCrown = head.crown;
    this.snakeHeadGroup.scale.setScalar(0.72);
    this.snakeGroup.add(this.snakeHeadGroup);

    // 12-stage Evolution & Ascended Human composite articulated rig
    this.ascensionRig = createAscensionAvatar(res);
    this.ascensionRig.group.visible = false;
    this.snakeGroup.add(this.ascensionRig.group);

    // Escalating Player Arcane Aura (orbiting rune shards + ground halo + dynamic particle Qi aura)
    this.playerAuraRig = createPlayerAuraRig();
    this.snakeGroup.add(this.playerAuraRig.group);

    this.qiAuraParticles?.dispose();
    this.qiAuraParticles = new QiAuraParticleSystem(176, this.renderer.getPixelRatio(), 4099);
    this.snakeGroup.add(this.qiAuraParticles.points);

    // 3D Blizzard / Ashstorm Difficult Traversal Wake & Flank Drift Rig
    this.traversalWakeRig = createTraversalWakeRig();
    this.snakeGroup.add(this.traversalWakeRig.group);

    const bodyGeo = new THREE.SphereGeometry(0.37, 14, 12);
    const crestGeo = new THREE.OctahedronGeometry(0.11, 0);
    crestGeo.scale(0.65, 1.0, 1.45);
    const bellyGeo = new THREE.BoxGeometry(0.42, 0.12, 0.48);

    this.snakeBodyMat = new THREE.MeshStandardMaterial({
      color: 0x1bb373,
      map: this.snakeScaleMap,
      roughness: 0.3,
      metalness: 0.12,
      transparent: true,
      opacity: 1.0,
    });
    this.snakeCrestMat = new THREE.MeshStandardMaterial({
      color: 0xf4c44e,
      roughness: 0.28,
      metalness: 0.78,
      transparent: true,
      opacity: 1.0,
    });
    this.snakeBellyMat = new THREE.MeshStandardMaterial({
      color: 0xd9c282,
      roughness: 0.65,
      metalness: 0.05,
      transparent: true,
      opacity: 1.0,
    });

    for (let i = 0; i < MAX_SNAKE_SEGMENTS; i++) {
      const seg = createSerpentSegment(
        bodyGeo,
        crestGeo,
        bellyGeo,
        this.snakeBodyMat,
        this.snakeCrestMat,
        this.snakeBellyMat,
        !this.isSoftwareGl,
      );
      seg.visible = false;
      this.snakeBodyPool.push(seg);
      this.snakeGroup.add(seg);
    }
    this.registerCsmMaterials(this.snakeGroup);
  }

  private initCollectiblePool(): void {
    this.disposeGroupWithCsm(this.collectiblesGroup);
    this.collectiblePool = [];

    const res = this.getModelResources();
    for (let i = 0; i < MAX_COLLECTIBLES; i++) {
      const golden = i < 14; // first 14 slots are golden summit crystals with tall sky beacons
      const g = createFruitModel(res, golden);
      g.scale.setScalar(golden ? 1.55 : 1.3);
      g.visible = false;
      this.collectiblesGroup.add(g);
      this.collectiblePool.push({ group: g, golden, active: false });
    }
    this.registerCsmMaterials(this.collectiblesGroup);
  }

  private initRollingBoulderPool(): void {
    this.disposeGroupWithCsm(this.bouldersGroup);
    this.rollingBoulderPool = [];

    const res = this.getModelResources();
    for (let i = 0; i < MAX_ROLLING_BOULDERS; i++) {
      const b = createRollingBoulder(res);
      b.visible = false;
      this.bouldersGroup.add(b);
      this.rollingBoulderPool.push(b);
    }
    this.registerCsmMaterials(this.bouldersGroup);
  }

  private initBeastPools(): void {
    this.disposeGroupWithCsm(this.beastsGroup);
    this.beastPools = { wolf: [], boar: [], eagle: [], guardian: [], wraith: [], soul_elder: [] };

    const res = this.getModelResources();
    const counts: Record<BeastKind, number> = {
      wolf: 9,
      boar: 8,
      eagle: 8,
      guardian: 4,
      wraith: 8,
      soul_elder: 3,
    };

    for (const kind of ['wolf', 'boar', 'eagle', 'guardian', 'wraith', 'soul_elder'] as BeastKind[]) {
      for (let i = 0; i < counts[kind]; i++) {
        const rig = createBeastModel(res, kind);
        rig.group.visible = false;
        this.beastsGroup.add(rig.group);
        this.beastPools[kind].push(rig);
      }
    }
    this.registerCsmMaterials(this.beastsGroup);
  }

  private initCombatFxPools(): void {
    this.elementalBursts?.dispose();
    this.combatFxGroup.clear();
    this.projectilePool = [];
    this.shockwavePool = [];
    this.groundFissurePool = [];

    this.elementalBursts = new ElementalSpellBurstSystem(this.renderer.getPixelRatio(), 10, 144);
    this.combatFxGroup.add(this.elementalBursts.group);

    for (let i = 0; i < MAX_FISSURES; i++) {
      const fRig = createGroundFissureVisual();
      this.combatFxGroup.add(fRig.group);
      this.groundFissurePool.push(fRig);
    }

    const coreGeo = new THREE.OctahedronGeometry(0.32, 1);
    const haloGeo = new THREE.TorusGeometry(0.46, 0.055, 6, 16);
    for (let i = 0; i < MAX_PROJECTILES; i++) {
      const group = new THREE.Group();
      const coreMat = new THREE.MeshBasicMaterial({ color: 0x3de095 });
      const haloMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.78,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const core = new THREE.Mesh(coreGeo, coreMat);
      const halo = new THREE.Mesh(haloGeo, haloMat);
      group.add(core, halo);
      group.visible = false;
      this.combatFxGroup.add(group);
      this.projectilePool.push({ group, coreMat, haloMat });
    }

    const ringGeo = new THREE.TorusGeometry(1, 0.09, 8, 36);
    ringGeo.rotateX(Math.PI / 2);
    const discGeo = new THREE.RingGeometry(0.76, 1.0, 36);
    discGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      const group = new THREE.Group();
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0x3de095,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const discMat = new THREE.MeshBasicMaterial({
        color: 0x3de095,
        transparent: true,
        opacity: 0.35,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      const disc = new THREE.Mesh(discGeo, discMat);
      group.add(ring, disc);
      group.visible = false;
      this.combatFxGroup.add(group);
      this.shockwavePool.push({ group, ringMat, discMat });
    }
  }

  private initBuilderHelpers(): void {
    // Glowing terrain placement cursor ring
    this.hoverGhost = new THREE.Group();
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(1.35, 0.12, 8, 28),
      new THREE.MeshBasicMaterial({
        color: 0x58e1ff,
        transparent: true,
        opacity: 0.88,
      }),
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.25;
    this.hoverGhost.add(ring);

    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.12, 0.3, 6.0, 8, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0x58e1ff,
        transparent: true,
        opacity: 0.35,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    beam.position.y = 3.2;
    this.hoverGhost.add(beam);
    this.hoverGhost.visible = false;
    this.worldRoot.add(this.hoverGhost);

    // Subtle playable mountain boundary ring shown ONLY in Builder mode
    this.boundaryRing = new THREE.Mesh(
      new THREE.RingGeometry(WORLD_PLAY_RADIUS - 0.5, WORLD_PLAY_RADIUS + 0.5, 96),
      new THREE.MeshBasicMaterial({
        color: 0x7be0ff,
        transparent: true,
        opacity: 0.35,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.boundaryRing.rotation.x = -Math.PI / 2;
    this.boundaryRing.position.y = 14;
    this.boundaryRing.visible = false;
    this.worldRoot.add(this.boundaryRing);
  }

  private initBurstParticles(): void {
    const geo = new THREE.OctahedronGeometry(0.18, 0);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xffffff,
      emissiveIntensity: 0.7,
      roughness: 0.2,
      metalness: 0.2,
    });
    this.burstInstanced = new THREE.InstancedMesh(geo, mat, MAX_BURST_PARTICLES);
    this.burstInstanced.frustumCulled = false;

    for (let i = 0; i < MAX_BURST_PARTICLES; i++) {
      this.burstParticles.push({
        active: false,
        pos: new THREE.Vector3(0, -200, 0),
        vel: new THREE.Vector3(),
        age: 0,
        life: 0.65,
        scale: 1,
        color: new THREE.Color(0xffd24d),
      });
      _mat4.makeScale(0, 0, 0);
      this.burstInstanced.setMatrixAt(i, _mat4);
      this.burstInstanced.setColorAt(i, _color.setHex(0xffd24d));
    }
    this.burstInstanced.instanceMatrix.needsUpdate = true;
    if (this.burstInstanced.instanceColor) {
      this.burstInstanced.instanceColor.needsUpdate = true;
    }
    this.worldRoot.add(this.burstInstanced);
    this.registerCsmMaterials(this.burstInstanced);
  }

  public spawnBurst(x: number, y: number, z: number, colorHex: number, count = 20): void {
    let spawned = 0;
    for (let i = 0; i < MAX_BURST_PARTICLES && spawned < count; i++) {
      const p = this.burstParticles[i];
      if (!p.active) {
        p.active = true;
        p.pos.set(x, y, z);
        const angle = Math.random() * Math.PI * 2;
        const speed = 2.2 + Math.random() * 5.2;
        p.vel.set(Math.cos(angle) * speed, 2.8 + Math.random() * 4.8, Math.sin(angle) * speed);
        p.age = 0;
        p.life = 0.48 + Math.random() * 0.4;
        p.scale = 0.75 + Math.random() * 0.95;
        p.color.setHex(colorHex);
        spawned++;
      }
    }
  }

  public spawnCombatText(options: CombatTextSpawnOptions): void {
    this.combatText?.spawn(options);
  }

  public clearCombatText(): void {
    this.combatText?.clear();
  }

  private initSoulSkillEffect(): void {
    const count = 96;
    this.soulVortexPositions = new Float32Array(count * 3);
    this.soulVortexColors = new Float32Array(count * 3);
    this.soulVortexParticles = [];
    for (let i = 0; i < count; i++) {
      this.soulVortexPositions[i * 3 + 1] = -400;
      this.soulVortexColors[i * 3] = 0.72;
      this.soulVortexColors[i * 3 + 1] = 0.28;
      this.soulVortexColors[i * 3 + 2] = 1.0;
      this.soulVortexParticles.push({
        active: false,
        x: 0,
        y: -400,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        originX: 0,
        originZ: 0,
        swirlSpeed: 0,
        age: 0,
        life: 0.7,
        r: 0.72,
        g: 0.28,
        b: 1.0,
      });
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.soulVortexPositions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.soulVortexColors, 3));
    this.soulVortexMat = new THREE.PointsMaterial({
      size: 1.15,
      map: this.sparkGlowMap,
      vertexColors: true,
      transparent: true,
      opacity: 0.94,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true,
    });
    this.soulVortexPoints = new THREE.Points(geo, this.soulVortexMat);
    this.soulVortexPoints.frustumCulled = false;
    this.soulVortexPoints.visible = false;
    this.soulVortexPoints.renderOrder = 5;
    this.combatFxGroup.add(this.soulVortexPoints);

    const ringGeo = new THREE.TorusGeometry(1, 0.085, 8, 40);
    ringGeo.rotateX(Math.PI / 2);
    this.soulVortexRingMat = new THREE.MeshBasicMaterial({
      color: 0xc084fc,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.soulVortexRingMesh = new THREE.Mesh(ringGeo, this.soulVortexRingMat);
    this.soulVortexRingMesh.visible = false;
    this.soulVortexRingMesh.renderOrder = 5;
    this.combatFxGroup.add(this.soulVortexRingMesh);
  }

  /**
   * Triggers a dramatic Three.js Soul Clan skill visual effect:
   * 1) Temporary purple screen-space concentric distortion & arcane violet vignette pulse.
   * 2) 3D spiraling purple/magenta/indigo particle burst & expanding arcane torus ring.
   */
  public triggerSoulSkillEffect(x: number, y: number, z: number, intensity = 0.8): void {
    const clamped = Math.max(0.25, Math.min(1.0, intensity));
    this.soulSkillPulse = Math.max(this.soulSkillPulse, clamped);
    this.soulSkillPower = Math.max(this.soulSkillPower, clamped);
    this.soulSkillPhase = 0;

    // Expanding 3D violet arcane ring
    this.soulVortexRingOrigin.set(x, y + 0.55, z);
    this.soulVortexRingAge = 0;
    this.soulVortexRingLife = 0.48 + clamped * 0.34;
    this.soulVortexRingMaxRadius = 3.2 + clamped * 7.5;
    this.soulVortexRingMesh.visible = true;
    this.soulVortexRingMesh.position.copy(this.soulVortexRingOrigin);
    this.soulVortexRingMesh.scale.setScalar(0.5);

    // Spiraling 3D Soul Clan violet/magenta particle burst
    const palette = [
      [0.49, 0.23, 0.93], // Deep indigo-purple (#7c3aed)
      [0.75, 0.52, 0.99], // Luminous spectral violet (#c084fc)
      [0.91, 0.30, 0.96], // Soul Clan magenta-orchid (#e879f9)
    ];
    const desired = Math.round(24 + clamped * 56);
    let spawned = 0;
    for (let i = 0; i < this.soulVortexParticles.length && spawned < desired; i++) {
      const p = this.soulVortexParticles[i];
      if (p.active && spawned < desired * 0.65) continue;
      const ang = (spawned / desired) * Math.PI * 2 + Math.random() * 0.45;
      const startRad = 0.35 + Math.random() * 0.85;
      const outSpeed = (2.8 + Math.random() * 5.6) * (0.65 + clamped * 0.65);
      const col = palette[spawned % palette.length];
      p.active = true;
      p.originX = x;
      p.originZ = z;
      p.x = x + Math.cos(ang) * startRad;
      p.y = y + 0.35 + Math.random() * 0.9;
      p.z = z + Math.sin(ang) * startRad;
      p.vx = Math.cos(ang) * outSpeed;
      p.vy = 2.2 + Math.random() * (3.6 + clamped * 3.4);
      p.vz = Math.sin(ang) * outSpeed;
      p.swirlSpeed = (spawned % 2 === 0 ? 1 : -1) * (3.2 + Math.random() * 3.4);
      p.age = 0;
      p.life = 0.46 + Math.random() * (0.38 + clamped * 0.25);
      p.r = col[0];
      p.g = col[1];
      p.b = col[2];
      spawned++;
    }
    this.soulVortexPoints.visible = true;

    // Layer crisp faceted violet burst shards for extra 3D depth
    this.spawnBurst(x, y + 0.9, z, clamped >= 0.8 ? 0xd946ef : 0xa855f7, Math.round(10 + clamped * 16));
  }

  private updateSoulSkillEffect(dt: number): void {
    // Update 3D violet vortex particles
    let anyActive = false;
    const posArr = this.soulVortexPositions;
    const colArr = this.soulVortexColors;
    for (let i = 0; i < this.soulVortexParticles.length; i++) {
      const p = this.soulVortexParticles[i];
      const idx = i * 3;
      if (!p.active) {
        posArr[idx + 1] = -400;
        continue;
      }
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        posArr[idx + 1] = -400;
        continue;
      }
      anyActive = true;
      // Tangential vortex swirl around cast origin + buoyant upward drift
      const rx = p.x - p.originX;
      const rz = p.z - p.originZ;
      const swirl = p.swirlSpeed * dt;
      const cosS = Math.cos(swirl);
      const sinS = Math.sin(swirl);
      const rotX = rx * cosS - rz * sinS;
      const rotZ = rx * sinS + rz * cosS;
      p.x = p.originX + rotX + p.vx * dt;
      p.z = p.originZ + rotZ + p.vz * dt;
      p.y += p.vy * dt;
      p.vx *= Math.max(0, 1 - dt * 1.9);
      p.vz *= Math.max(0, 1 - dt * 1.9);
      p.vy -= 3.2 * dt;

      const fade = Math.max(0, 1 - p.age / p.life);
      const bright = fade * fade;
      posArr[idx] = p.x;
      posArr[idx + 1] = p.y;
      posArr[idx + 2] = p.z;
      colArr[idx] = p.r * bright;
      colArr[idx + 1] = p.g * bright;
      colArr[idx + 2] = p.b * bright;
    }
    this.soulVortexPoints.visible = anyActive;
    if (anyActive) {
      (this.soulVortexPoints.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (this.soulVortexPoints.geometry.attributes.color as THREE.BufferAttribute).needsUpdate = true;
    }

    // Update expanding 3D purple arcane torus ring
    if (this.soulVortexRingMesh.visible) {
      this.soulVortexRingAge += dt;
      if (this.soulVortexRingAge >= this.soulVortexRingLife) {
        this.soulVortexRingMesh.visible = false;
        this.soulVortexRingMat.opacity = 0;
      } else {
        const u = this.soulVortexRingAge / this.soulVortexRingLife;
        const easeOut = 1 - Math.pow(1 - u, 3);
        const radius = 0.5 + easeOut * this.soulVortexRingMaxRadius;
        this.soulVortexRingMesh.position.set(
          this.soulVortexRingOrigin.x,
          this.soulVortexRingOrigin.y + easeOut * 1.35,
          this.soulVortexRingOrigin.z,
        );
        this.soulVortexRingMesh.scale.set(radius, 1 + (1 - u) * 1.2, radius);
        this.soulVortexRingMesh.rotation.y += dt * 5.2;
        this.soulVortexRingMat.opacity = (1 - u) * 0.82;
      }
    }
  }

  private initEvolutionExplosion(): void {
    this.breakthroughParticles = new BreakthroughParticleSystem(this.renderer.getPixelRatio());
    this.evoExplosionGroup.add(this.breakthroughParticles.group);
    this.evoExplosionGroup.visible = true;
  }

  /**
   * Triggers a celebratory multi-layered WebGL particle explosion at the snake's location
   * whenever a new Evolution Tier is reached (scaled up for Tier 12 Ascended Human).
   * Rendered in a single GPU BufferGeometry draw call.
   */
  public spawnEvolutionExplosion(
    x: number,
    y: number,
    z: number,
    scaleColorHex: number,
    manaColorHex: number,
    level: number,
    isHuman: boolean,
    bodyTrail?: Array<{ x: number; y: number; z: number }>,
  ): void {
    this.breakthroughParticles.spawn({
      x,
      y,
      z,
      scaleColorHex,
      manaColorHex,
      level,
      isHuman,
      bodyTrail,
      pixelRatio: this.renderer.getPixelRatio(),
    });
  }

  private updateEvolutionExplosion(dt: number): void {
    this.breakthroughParticles?.update(dt);
  }

  public spawnElementalSpellBurst(params: ElementalBurstSpawnParams): void {
    const customized = applyVfxConfigToBurstParams(params, getActiveVfxConfig());
    if (!customized) return;
    this.elementalBursts?.spawn(customized);
    this.qiAuraCastSurge = Math.min(1.5, this.qiAuraCastSurge + (customized.intensity ?? 1.0) * 0.65);
  }

  public triggerShake(amount: number): void {
    this.cameraShake.triggerRaw(amount);
  }

  public triggerDamageShake(damageRatio = 0.35, pushX = 0, pushZ = 0): void {
    this.cameraShake.triggerDamage(damageRatio, pushX, pushZ);
  }

  public triggerCultivationMoveShake(move: CultivationShakeMove, powerScale = 1.0): void {
    this.cameraShake.triggerCultivationMove(move, powerScale);
  }

  /**
   * Fires multi-DOF procedural weapon recoil (muzzle climb pitch, rifling torque twist,
   * axial blowback, short-recoil barrel tilt, reciprocating slide, skeletonized hammer snap,
   * and trigger squeeze) paired with 2D screen-space camera projection shake, roll punch,
   * FOV kick, and ballistic shockwave shader pulse.
   */
  public triggerGunRecoil(strength = 1.0): void {
    const s = Math.max(0.4, Math.min(1.8, strength));
    this.gunShotParity = -this.gunShotParity;
    const parity = this.gunShotParity;

    // 1. Multi-DOF Procedural Weapon Model Spring-Damper Impulses
    this.gunRecoil = Math.min(1.65, this.gunRecoil + 0.85 * s);
    this.gunRecoilVel = Math.min(18, this.gunRecoilVel + 7.6 * s);
    this.gunTwist = Math.max(-1.2, Math.min(1.2, this.gunTwist + parity * 0.62 * s));
    this.gunTwistVel = Math.max(-14, Math.min(14, this.gunTwistVel + parity * 5.8 * s));
    this.gunBlowback = Math.min(1.4, this.gunBlowback + 0.92 * s);
    this.gunBlowbackVel = Math.min(16, this.gunBlowbackVel + 6.4 * s);
    this.gunSlideKick = 1.0;
    this.gunHammerKick = 1.0;
    this.gunTriggerPull = 1.0;
    this.gunFlashTimer = 0.078;

    // 2. 2D Screen-Space Camera Projection Shake, Roll, FOV Punch & Shader Concussion Pulse
    this.gunCamKick = Math.min(0.75, this.gunCamKick + 0.38 * s);
    this.gunScreenShakeY = Math.min(0.055, this.gunScreenShakeY + 0.022 * s);
    this.gunScreenShakeVelY = Math.min(0.85, this.gunScreenShakeVelY + 0.36 * s);
    this.gunScreenShakeX = Math.max(-0.04, Math.min(0.04, this.gunScreenShakeX + parity * 0.014 * s));
    this.gunScreenShakeVelX = Math.max(-0.65, Math.min(0.65, this.gunScreenShakeVelX + parity * 0.24 * s));
    this.gunScreenRoll = Math.max(-0.045, Math.min(0.045, this.gunScreenRoll + parity * 0.018 * s));
    this.gunScreenRollVel = Math.max(-0.7, Math.min(0.7, this.gunScreenRollVel + parity * 0.28 * s));
    this.gunScreenFovKick = Math.min(2.8, this.gunScreenFovKick + 1.55 * s);
    this.gunScreenPulse = Math.min(1.0, this.gunScreenPulse + 0.85 * s);
    this.triggerShake(0.32 * s);

    const rig = this.ascensionRig;
    rig.gunMuzzleFlash.rotation.z = Math.random() * Math.PI * 2;
    if (rig.group.visible && rig.gunGroup.visible) {
      rig.group.updateMatrixWorld(true);
      rig.gunMuzzleAnchor.getWorldPosition(_vec3A);
      this.spawnBurst(_vec3A.x, _vec3A.y, _vec3A.z, 0xffd166, 14);
      this.spawnBurst(_vec3A.x, _vec3A.y, _vec3A.z, 0xcbd5e1, 6);

      rig.gunEjectAnchor.getWorldPosition(_vec3B);
      this.spawnBurst(_vec3B.x, _vec3B.y, _vec3B.z, 0xfbbf24, 5);
    }
  }

  /**
   * Returns current world-space coordinates of the half-human hand cannon muzzle when equipped.
   */
  public getGunMuzzleWorldPosition(): { x: number; y: number; z: number } | null {
    const rig = this.ascensionRig;
    if (!rig.group.visible || !rig.gunGroup.visible) return null;
    rig.group.updateMatrixWorld(true);
    rig.gunMuzzleAnchor.getWorldPosition(_vec3A);
    return { x: _vec3A.x, y: _vec3A.y, z: _vec3A.z };
  }

  private initWeatherSystem(): void {
    // 1. Drifting Mountain Mist & Dense Fog Billows (soft translucent sprites hugging terrain)
    const mistCount = this.isSoftwareGl ? 84 : 168;
    this.mistPositions = new Float32Array(mistCount * 3);
    this.mistParticles = [];

    for (let i = 0; i < mistCount; i++) {
      const ang = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * 64;
      const x = Math.cos(ang) * r;
      const z = Math.sin(ang) * r;
      const yOffset = 1.6 + Math.random() * 8.5;
      this.mistParticles.push({
        x,
        z,
        yOffset,
        driftX: 1.0 + Math.random() * 1.4,
        driftZ: (Math.random() - 0.5) * 0.9,
        phase: Math.random() * Math.PI * 2,
      });
      this.mistPositions[i * 3] = x;
      this.mistPositions[i * 3 + 1] = terrainHeightAt(x, z, this.biome) + yOffset;
      this.mistPositions[i * 3 + 2] = z;
    }

    const mistGeo = new THREE.BufferGeometry();
    mistGeo.setAttribute('position', new THREE.BufferAttribute(this.mistPositions, 3));
    this.mistMat = new THREE.PointsMaterial({
      map: this.mistTexture,
      color: 0xdcebf7,
      size: 17,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.mistPoints = new THREE.Points(mistGeo, this.mistMat);
    this.mistPoints.frustumCulled = false;
    this.mistPoints.renderOrder = 2;
    this.weatherGroup.add(this.mistPoints);

    // 2. Slanted Wind-Blown Mountain Rain Streaks
    const rainCount = this.isSoftwareGl ? 220 : 520;
    this.rainPositions = new Float32Array(rainCount * 6); // 2 vertices per streak
    this.rainDrops = [];
    for (let i = 0; i < rainCount; i++) {
      const rx = (Math.random() - 0.5) * 58;
      const ry = Math.random() * 32;
      const rz = (Math.random() - 0.5) * 58;
      this.rainDrops.push({
        x: rx,
        y: ry,
        z: rz,
        speed: 25 + Math.random() * 11,
        len: 1.05 + Math.random() * 0.65,
      });
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPositions, 3));
    this.rainMat = new THREE.LineBasicMaterial({
      color: 0xd4ecff,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
    });
    this.rainLines = new THREE.LineSegments(rainGeo, this.rainMat);
    this.rainLines.frustumCulled = false;
    this.rainLines.visible = false;
    this.rainLines.renderOrder = 3;
    this.weatherGroup.add(this.rainLines);

    // 3. Pooled Terrain-Aligned Rain Splash Rings
    const splashCount = this.isSoftwareGl ? 24 : 48;
    const splashGeo = new THREE.RingGeometry(0.14, 0.26, 12);
    splashGeo.rotateX(-Math.PI / 2);
    this.splashMat = new THREE.MeshBasicMaterial({
      color: 0xd9f0ff,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.splashInstanced = new THREE.InstancedMesh(splashGeo, this.splashMat, splashCount);
    this.splashInstanced.frustumCulled = false;
    this.splashInstanced.visible = false;
    this.splashInstanced.renderOrder = 3;

    this.rainSplashes = [];
    for (let i = 0; i < splashCount; i++) {
      this.rainSplashes.push({
        active: false,
        x: 0,
        y: -200,
        z: 0,
        nx: 0,
        ny: 1,
        nz: 0,
        age: 0,
        life: 0.28,
        maxScale: 1.1,
      });
      _mat4.makeScale(0, 0, 0);
      this.splashInstanced.setMatrixAt(i, _mat4);
    }
    this.splashInstanced.instanceMatrix.needsUpdate = true;
    this.weatherGroup.add(this.splashInstanced);

    // 4. GPU-Driven Dynamic Climate Particle System (ShaderMaterial: snow, embers/ash, storm sparks, mist)
    const climateCount = this.isSoftwareGl ? 360 : 820;
    const climatePos = new Float32Array(climateCount * 3);
    const climateSeeds = new Float32Array(climateCount * 4);
    for (let i = 0; i < climateCount; i++) {
      climatePos[i * 3] = (Math.random() - 0.5) * 64;
      climatePos[i * 3 + 1] = Math.random() * 30;
      climatePos[i * 3 + 2] = (Math.random() - 0.5) * 64;

      climateSeeds[i * 4] = Math.random() * Math.PI * 2; // phase
      climateSeeds[i * 4 + 1] = 0.65 + Math.random() * 0.85; // speed scale
      climateSeeds[i * 4 + 2] = 0.6 + Math.random() * 1.15; // size scale
      climateSeeds[i * 4 + 3] = Math.random(); // color mix
    }
    const climateGeo = new THREE.BufferGeometry();
    climateGeo.setAttribute('position', new THREE.BufferAttribute(climatePos, 3));
    climateGeo.setAttribute('aSeed', new THREE.BufferAttribute(climateSeeds, 4));

    this.climateParticleMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uFocus: { value: new THREE.Vector3(0, 8, 0) },
        uWind: { value: new THREE.Vector3(1.5, -0.4, 0.5) },
        uSize: { value: 3.0 },
        uOpacity: { value: 0.4 },
        uColorA: { value: new THREE.Color(0xdceeff) },
        uColorB: { value: new THREE.Color(0x9fc4de) },
        uStyle: { value: 0.0 },
        uPixelRatio: { value: this.renderer.getPixelRatio() },
      },
      vertexShader: `
        attribute vec4 aSeed;
        uniform float uTime;
        uniform vec3 uFocus;
        uniform vec3 uWind;
        uniform float uSize;
        uniform float uStyle;
        uniform float uPixelRatio;

        varying float vMix;
        varying float vAlpha;
        varying float vPhase;
        varying float vStyle;

        void main() {
          vec3 box = vec3(64.0, 30.0, 64.0);
          float phase = aSeed.x;
          float spd = aSeed.y;
          float sizeMul = aSeed.z;

          vec3 drift = uWind * (uTime * spd);
          float swirlAmp = mix(0.85, 2.6, clamp(uStyle, 0.0, 1.0));
          drift.x += sin(uTime * 1.35 + phase) * swirlAmp;
          drift.z += cos(uTime * 1.1 + phase * 1.3) * swirlAmp;
          drift.y += sin(uTime * 0.9 + phase * 0.7) * 0.7;

          vec3 rel = mod(position + drift - uFocus + box * 0.5, box) - box * 0.5;
          vec3 worldPos = uFocus + rel;

          vec4 mvPos = modelViewMatrix * vec4(worldPos, 1.0);
          gl_Position = projectionMatrix * mvPos;

          float radial = length(rel.xz) / 32.0;
          float edgeFade = 1.0 - smoothstep(0.68, 1.0, radial);
          float vertFade = smoothstep(-15.0, -9.0, rel.y) * (1.0 - smoothstep(10.0, 15.0, rel.y));
          vAlpha = edgeFade * vertFade;
          vMix = aSeed.w;
          vPhase = phase + uTime * (1.8 + spd);
          vStyle = uStyle;

          float depthScale = 235.0 / max(2.0, -mvPos.z);
          gl_PointSize = clamp(uSize * sizeMul * uPixelRatio * depthScale * 0.14, 1.5, 26.0);
        }
      `,
      fragmentShader: `
        uniform float uOpacity;
        uniform vec3 uColorA;
        uniform vec3 uColorB;

        varying float vMix;
        varying float vAlpha;
        varying float vPhase;
        varying float vStyle;

        void main() {
          vec2 uv = gl_PointCoord - vec2(0.5);
          float d = length(uv);
          if (d > 0.5) discard;

          vec3 col = mix(uColorA, uColorB, vMix);
          float shape = smoothstep(0.5, 0.05, d);

          if (vStyle > 0.5 && vStyle < 1.5) {
            // Blizzard crystalline 6-point snowflake
            float ang = atan(uv.y, uv.x) + vPhase * 0.35;
            float arms = pow(abs(cos(ang * 3.0)), 3.0);
            float crystal = smoothstep(0.5, 0.08, d) * (0.55 + 0.45 * arms);
            float core = smoothstep(0.22, 0.0, d);
            shape = clamp(crystal + core * 0.65, 0.0, 1.0);
          } else if (vStyle >= 1.5 && vStyle < 2.5) {
            // Volcanic ash & glowing embers (hot flicker on embers, smoky soot on ash)
            float emberFlag = step(0.42, vMix);
            float flicker = 0.65 + 0.35 * sin(vPhase * 3.8);
            vec3 emberCol = mix(vec3(1.0, 0.32, 0.08), vec3(1.0, 0.88, 0.42), flicker);
            vec3 ashCol = vec3(0.2, 0.16, 0.15);
            col = mix(emberCol, ashCol, emberFlag);
            shape = mix(smoothstep(0.46, 0.02, d) * (0.75 + 0.25 * flicker), smoothstep(0.48, 0.14, d) * 0.82, emberFlag);
          } else if (vStyle >= 2.5) {
            // Storm wind-driven spray / electric glint
            float stretch = length(vec2(uv.x * 1.9, uv.y * 0.7));
            shape = smoothstep(0.5, 0.04, stretch);
          }

          float alpha = shape * vAlpha * uOpacity;
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });

    this.climateParticles = new THREE.Points(climateGeo, this.climateParticleMat);
    this.climateParticles.frustumCulled = false;
    this.climateParticles.renderOrder = 4;
    this.weatherGroup.add(this.climateParticles);

    // 4b. 12-Peak Elemental Weather Particle System (petals, snow, embers, wisps, storm sparks, celestial starlight)
    this.peakElementalParticles = new PeakElementalParticleSystem(
      this.isSoftwareGl ? 280 : 620,
      this.renderer.getPixelRatio(),
    );
    this.weatherGroup.add(this.peakElementalParticles.points);

    // 5. Fullscreen Three.js ShaderMaterial Atmospheric Climate Overlay
    this.overlayScene = new THREE.Scene();
    this.overlayCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);

    this.weatherOverlayMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uAspect: { value: w / h },
        uMistAmt: { value: 0 },
        uFogAmt: { value: 0 },
        uRainAmt: { value: 0 },
        uStormAmt: { value: 0 },
        uBlizzardAmt: { value: 0 },
        uAshAmt: { value: 0 },
        uLightning: { value: 0 },
        uShiftPulse: { value: 0 },
        uTint: { value: new THREE.Color(0x9ec0d9) },
        uSoulPulse: { value: 0 },
        uSoulPhase: { value: 0 },
        uSoulPower: { value: 0 },
        uDroplets: { value: this.screenDropletUniforms },
        uRainVfx: { value: 0 },
        uFrostLevel: { value: 0 },
        uFrostPulse: { value: 0 },
        uFrostBiasX: { value: 0 },
        uCondensation: { value: 0 },
        uAshCinderPulse: { value: 0 },
        uAshBiasX: { value: 0 },
        uGunRecoilPulse: { value: 0 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uAspect;
        uniform float uMistAmt;
        uniform float uFogAmt;
        uniform float uRainAmt;
        uniform float uStormAmt;
        uniform float uBlizzardAmt;
        uniform float uAshAmt;
        uniform float uLightning;
        uniform float uShiftPulse;
        uniform vec3 uTint;
        uniform float uSoulPulse;
        uniform float uSoulPhase;
        uniform float uSoulPower;
        uniform vec4 uDroplets[12];
        uniform float uRainVfx;
        uniform float uFrostLevel;
        uniform float uFrostPulse;
        uniform float uFrostBiasX;
        uniform float uCondensation;
        uniform float uAshCinderPulse;
        uniform float uAshBiasX;
        uniform float uGunRecoilPulse;

        varying vec2 vUv;

        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        float vnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          float a = hash21(i);
          float b = hash21(i + vec2(1.0, 0.0));
          float c = hash21(i + vec2(0.0, 1.0));
          float d = hash21(i + vec2(1.0, 1.0));
          return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
        }

        float fbm(vec2 p) {
          float v = 0.0;
          v += 0.55 * vnoise(p);
          v += 0.30 * vnoise(p * 2.07 + vec2(1.7, 9.2));
          v += 0.15 * vnoise(p * 4.13 + vec2(8.3, 2.8));
          return v;
        }

        void main() {
          vec2 centered = (vUv - 0.5) * vec2(uAspect, 1.0);
          float rad = length(centered);
          float edge = smoothstep(0.36, 0.96, rad);
          float outerEdge = smoothstep(0.52, 1.06, rad);

          vec3 col = vec3(0.0);
          float alpha = 0.0;

          // 1. Mist & Dense Fog creeping perimeter veil
          float fogWeight = uMistAmt * 0.42 + uFogAmt;
          if (fogWeight > 0.005) {
            float wisp = fbm(vec2(vUv.x * 3.2 * uAspect + uTime * 0.08, vUv.y * 2.8 - uTime * 0.03));
            float topFog = smoothstep(0.45, 1.0, vUv.y) * 0.45;
            float fogMask = clamp((edge * 0.85 + topFog) * (0.55 + 0.65 * wisp), 0.0, 1.0) * fogWeight * 0.52;
            col = mix(col, mix(vec3(0.78, 0.86, 0.91), uTint, 0.45), clamp(fogMask / max(0.001, alpha + fogMask), 0.0, 1.0));
            alpha += fogMask;
          }

          // 2. Rain & Thunder Tempest diagonal rain-sheen + storm gloom + lightning flash
          float wetWeight = max(uRainAmt, uStormAmt);
          if (wetWeight > 0.005) {
            vec2 rainUv = vec2(vUv.x * uAspect * 14.0 + vUv.y * 4.5, vUv.y * 4.0 + uTime * (2.8 + uStormAmt * 2.2));
            float streak = pow(vnoise(rainUv), 4.0);
            float rainMask = streak * (0.12 + edge * 0.24) * (uRainAmt * 0.55 + uStormAmt * 0.9);
            float gloom = outerEdge * uStormAmt * 0.34;
            col += vec3(0.55, 0.78, 0.96) * rainMask + vec3(0.05, 0.10, 0.18) * gloom;
            alpha += rainMask * 0.75 + gloom;
          }

          // 3. Whiteout Blizzard crystalline frost vignette + howling horizontal squall bands
          if (uBlizzardAmt > 0.005) {
            float frostNoise = fbm(vec2(vUv.x * 7.5 * uAspect, vUv.y * 7.5));
            float frostRim = smoothstep(0.42, 0.98, rad + (frostNoise - 0.5) * 0.32) * uBlizzardAmt;
            float squall = fbm(vec2(vUv.x * 2.6 * uAspect + uTime * 1.85, vUv.y * 8.5 + uTime * 0.55));
            float squallMask = smoothstep(0.48, 0.9, squall) * (0.14 + edge * 0.26) * uBlizzardAmt;
            float bAlpha = frostRim * 0.52 + squallMask * 0.45;
            vec3 iceCol = mix(vec3(0.76, 0.91, 1.0), vec3(0.95, 0.99, 1.0), squall);
            col += iceCol * bAlpha;
            alpha += bAlpha;
          }

          // 4. Volcanic Ash Storm scorching soot vignette + fiery rising ember shimmer
          if (uAshAmt > 0.005) {
            float smoke = fbm(vec2(vUv.x * 3.4 * uAspect - uTime * 0.38, vUv.y * 3.4 - uTime * 0.28));
            float sootRim = edge * (0.55 + 0.55 * smoke) * uAshAmt * 0.58;
            float emberGlow = pow(vnoise(vec2(vUv.x * 16.0 * uAspect - uTime * 1.4, vUv.y * 12.0 - uTime * 2.2)), 6.0) * uAshAmt;
            vec3 ashCol = mix(vec3(0.16, 0.07, 0.05), vec3(1.0, 0.36, 0.08), clamp(smoke * 0.75, 0.0, 1.0));
            col += ashCol * sootRim + vec3(1.0, 0.58, 0.18) * emberGlow * 0.85;
            alpha += sootRim + emberGlow * 0.55;
          }

          // 5. Storm Lightning Flash
          if (uLightning > 0.005) {
            float skyBias = mix(0.45, 1.0, vUv.y);
            float flashAmt = uLightning * skyBias * 0.42;
            col += vec3(0.82, 0.92, 1.0) * flashAmt;
            alpha += flashAmt;
          }

          // 6. Climate Shift Atmospheric Front Sweep (visual feedback whenever climate changes)
          if (uShiftPulse > 0.005) {
            float wavePos = 1.15 - uShiftPulse * 1.3;
            float band = exp(-pow((vUv.y - wavePos) * 5.2, 2.0)) * uShiftPulse;
            float rimPulse = edge * uShiftPulse * 0.24;
            float pulseAmt = band * 0.26 + rimPulse;
            col += uTint * pulseAmt;
            alpha += pulseAmt;
          }

          // 6b. Audio-Synced Screen-Space Raindrop Splashes & Gravity Trickle Beads
          if (uRainVfx > 0.004) {
            float dropLight = 0.0;
            float dropAlpha = 0.0;
            for (int i = 0; i < 12; i++) {
              vec4 d = uDroplets[i];
              if (d.w <= 0.002) continue;
              vec2 dp = (vUv - d.xy) * vec2(uAspect, 1.0);
              float r = d.z;
              // Teardrop bead body
              float beadDist = length(vec2(dp.x, dp.y * 0.78));
              float beadMask = smoothstep(r, r * 0.42, beadDist);
              float rimRing = smoothstep(r * 1.15, r * 0.85, beadDist) * smoothstep(r * 0.55, r * 0.82, beadDist);
              // Upper-left crisp specular glint on water bead
              float specDist = length(dp - vec2(-r * 0.28, r * 0.30));
              float spec = smoothstep(r * 0.42, 0.0, specDist);
              // Initial contact splash ring right as the raindrop hits the lens
              float splashRing = 0.0;
              if (d.w > 0.70) {
                float sp = (1.0 - d.w) / 0.30;
                float sRad = r * (0.95 + sp * 2.35);
                splashRing = exp(-pow((length(dp) - sRad) / max(0.003, r * 0.26), 2.0)) * (1.0 - sp) * 0.85;
              }
              // Delicate trailing wet trickle above sliding droplet
              float trailMask = 0.0;
              if (dp.y > 0.0 && dp.y < r * 3.6) {
                float ty = dp.y / (r * 3.6);
                float tWidth = r * mix(0.45, 0.08, ty);
                trailMask = smoothstep(tWidth, 0.0, abs(dp.x)) * (1.0 - ty) * 0.38;
              }
              float lifeFade = smoothstep(0.0, 0.28, d.w);
              float wScale = lifeFade * (0.45 + 0.55 * uRainVfx);
              dropLight += (spec * 0.92 + rimRing * 0.42 + splashRing * 0.78 + trailMask * 0.35) * wScale;
              dropAlpha += (beadMask * 0.16 + rimRing * 0.24 + spec * 0.36 + splashRing * 0.34 + trailMask * 0.16) * wScale;
            }
            if (dropAlpha > 0.002) {
              vec3 waterCol = mix(vec3(0.68, 0.86, 0.98), vec3(0.94, 0.99, 1.0), clamp(dropLight, 0.0, 1.0));
              col += waterCol * min(0.85, dropAlpha + dropLight * 0.35);
              alpha += min(0.42, dropAlpha);
            }
          }

          // 6d. Subtle Mist / Fog Corner Lens Condensation
          if (uCondensation > 0.004) {
            float dewNoise = fbm(vec2(vUv.x * 5.2 * uAspect + uTime * 0.04, vUv.y * 5.2));
            float dewMask = outerEdge * (0.5 + 0.5 * dewNoise) * uCondensation * 0.22;
            col += vec3(0.84, 0.92, 0.96) * dewMask;
            alpha += dewMask;
          }

          // 6e. Volcanic Ash Audio-Synced Cinder Sparks & Scorching Rim Pulse
          if (uAshCinderPulse > 0.004) {
            float sideHeat = clamp(0.65 + (vUv.x - 0.5) * uAshBiasX * 1.4, 0.2, 1.35);
            float cinder = pow(vnoise(vec2(vUv.x * 22.0 * uAspect - uTime * 1.9, vUv.y * 16.0 - uTime * 3.1)), 7.0);
            float heatRim = outerEdge * sideHeat * uAshCinderPulse * 0.24;
            float sparkAmt = cinder * (0.35 + edge * 0.65) * sideHeat * uAshCinderPulse * 0.65;
            col += vec3(1.0, 0.42, 0.12) * heatRim + vec3(1.0, 0.78, 0.34) * sparkAmt;
            alpha += heatRim * 0.65 + sparkAmt * 0.55;
          }

          // 7. Soul Clan Skill Temporary Purple Screen-Space Distortion & Arcane Ripple Wave
          if (uSoulPulse > 0.004) {
            float ang = atan(centered.y, centered.x);
            float waveRad = mix(0.06, 1.12, uSoulPhase);
            float ringDist = abs(rad - waveRad);
            float shockRing = exp(-pow(ringDist * 11.5, 2.0));
            // Swirling screen-space void warp & concentric purple interference ripples
            vec2 warpUv = vec2(ang * 2.2 + rad * 4.5 - uTime * 3.8, rad * 6.5 - uSoulPhase * 5.0);
            float vortexNoise = fbm(warpUv);
            float ripple = 0.5 + 0.5 * sin((rad - waveRad) * 38.0 + vortexNoise * 5.2 - uTime * 15.0);
            // Prismatic chromatic split bands around the expanding shock ring
            float chromaOuter = exp(-pow(abs(rad - (waveRad + 0.032)) * 18.0, 2.0));
            float chromaInner = exp(-pow(abs(rad - max(0.0, waveRad - 0.028)) * 18.0, 2.0));
            float soulVignette = smoothstep(0.28, 1.02, rad + (vortexNoise - 0.5) * 0.22);

            float power = uSoulPulse * (0.55 + 0.45 * uSoulPower);
            float ringStrength = shockRing * (0.45 + 0.55 * ripple) * power * 0.72;
            float vigStrength = soulVignette * (0.42 + 0.58 * vortexNoise) * power * 0.54;

            vec3 deepViolet = vec3(0.42, 0.14, 0.85);
            vec3 brightOrchid = vec3(0.86, 0.34, 1.0);
            vec3 coreLavender = vec3(0.95, 0.76, 1.0);

            vec3 soulCol =
              deepViolet * (vigStrength + chromaOuter * power * 0.38) +
              brightOrchid * (ringStrength + chromaInner * power * 0.34) +
              coreLavender * (shockRing * ripple * power * 0.28);

            float soulAlpha = ringStrength * 0.82 + vigStrength * 0.78 + (chromaOuter + chromaInner) * power * 0.22;
            col += soulCol;
            alpha += soulAlpha;
          }

          // 8. Half-Human Hand Cannon Screen-Space Ballistic Concussion Ring & Muzzle Perimeter Flash
          if (uGunRecoilPulse > 0.004) {
            float shockRad = mix(0.18, 0.92, 1.0 - uGunRecoilPulse);
            float shockBand = exp(-pow((rad - shockRad) * 16.0, 2.0)) * uGunRecoilPulse;
            float muzzleRim = outerEdge * uGunRecoilPulse * 0.34;
            vec3 brassFlash = vec3(1.0, 0.76, 0.32);
            vec3 hotCore = vec3(1.0, 0.94, 0.78);
            col += brassFlash * muzzleRim + hotCore * shockBand * 0.52;
            alpha += muzzleRim * 0.75 + shockBand * 0.38;
          }

          alpha = clamp(alpha, 0.0, 0.76);
          if (alpha < 0.004) discard;
          gl_FragColor = vec4(col / max(0.25, alpha + 0.35), alpha);
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });

    const overlayGeo = new THREE.PlaneGeometry(2, 2);
    this.weatherOverlayMesh = new THREE.Mesh(overlayGeo, this.weatherOverlayMat);
    this.weatherOverlayMesh.frustumCulled = false;
    this.overlayScene.add(this.weatherOverlayMesh);

    // 6. Dedicated Shader-Based Screen Frost Edge-Blur Overlay (frosted-glass blur + progressive rime opacity)
    this.frostOverlayScene = new THREE.Scene();
    this.frostOverlayMat = new THREE.ShaderMaterial({
      uniforms: {
        tScene: { value: null },
        uHasSceneTex: { value: 0 },
        uTime: { value: 0 },
        uAspect: { value: w / h },
        uTexelSize: { value: new THREE.Vector2(1 / Math.max(1, w), 1 / Math.max(1, h)) },
        uFrostIntensity: { value: 0 },
        uFrostOpacity: { value: 0 },
        uFrostBlurPx: { value: 0 },
        uFrostReach: { value: 0.14 },
        uFrostPulse: { value: 0 },
        uFrostBiasX: { value: 0 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D tScene;
        uniform float uHasSceneTex;
        uniform float uTime;
        uniform float uAspect;
        uniform vec2 uTexelSize;
        uniform float uFrostIntensity;
        uniform float uFrostOpacity;
        uniform float uFrostBlurPx;
        uniform float uFrostReach;
        uniform float uFrostPulse;
        uniform float uFrostBiasX;

        varying vec2 vUv;

        float fHash21(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.23);
          return fract(p.x * p.y);
        }

        float fNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(fHash21(i), fHash21(i + vec2(1.0, 0.0)), u.x),
            mix(fHash21(i + vec2(0.0, 1.0)), fHash21(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }

        // Anisotropic crystalline ice-fern veins & faceted frost shards
        float iceCrystalField(vec2 uv) {
          vec2 a = vec2(uv.x * 0.80 - uv.y * 0.60, uv.x * 0.60 + uv.y * 0.80);
          vec2 b = vec2(uv.x * 0.56 + uv.y * 0.83, -uv.x * 0.83 + uv.y * 0.56);
          float n1 = 1.0 - abs(fNoise(a * 11.5) * 2.0 - 1.0);
          float n2 = 1.0 - abs(fNoise(b * 21.0 + vec2(4.2, 8.7)) * 2.0 - 1.0);
          float n3 = fNoise(uv * 34.0 - vec2(1.9, 5.3));
          return clamp(n1 * 0.48 + n2 * 0.36 + n3 * 0.16, 0.0, 1.0);
        }

        void main() {
          if (uFrostIntensity <= 0.003) discard;

          vec2 fUv = vUv * vec2(uAspect, 1.0);
          float crystals = iceCrystalField(fUv);
          float coarse = fNoise(fUv * 5.2 + vec2(0.6, 2.1));

          // Elliptical + corner-weighted distance from viewport center so frost frames the screen naturally
          vec2 p = vUv - 0.5;
          float boxEdge = max(abs(p.x) * 1.12, abs(p.y) * 1.08);
          float radEdge = length(vec2(p.x * 1.06, p.y * 1.04));
          float edgeDist = mix(radEdge, boxEdge, 0.55);

          // Stereo-panned blizzard gust biases frost slightly toward the windward edge
          float windBias = 1.0 + clamp(p.x * uFrostBiasX * 1.5, -0.28, 0.55) * uFrostPulse;

          // Progressive inward frost creep controlled by uFrostReach (0.14 -> 0.50)
          float innerStart = clamp(0.66 - uFrostReach * 0.78, 0.24, 0.58);
          float jagged = (crystals - 0.45) * 0.19 + (coarse - 0.5) * 0.12;
          float frostMask = smoothstep(innerStart, 0.74, edgeDist + jagged) * windBias;
          frostMask = clamp(frostMask * (0.72 + 0.48 * crystals), 0.0, 1.0);

          if (frostMask <= 0.004) discard;

          // Subtle cold rim tint & sparkling specular ice needles
          float veinSpark = pow(crystals, 4.2) * (0.45 + 0.55 * sin(uTime * 3.1 + fUv.x * 12.0 + fUv.y * 9.0));
          float gustGlint = veinSpark * (0.4 + 0.6 * uFrostPulse);
          vec3 iceRimeCol = mix(vec3(0.72, 0.89, 0.99), vec3(0.95, 0.99, 1.0), clamp(crystals * 0.85 + gustGlint * 0.45, 0.0, 1.0));
          vec3 glacialEdgeTint = vec3(0.56, 0.80, 0.96);

          if (uHasSceneTex > 0.5) {
            // Compute crystal refraction gradient + 12-tap Vogel-disk frosted-glass edge blur
            float eps = 0.004;
            float cx = iceCrystalField(fUv + vec2(eps, 0.0)) - crystals;
            float cy = iceCrystalField(fUv + vec2(0.0, eps)) - crystals;
            vec2 refractOffset = vec2(cx, cy) * (0.016 * frostMask * (0.4 + 0.6 * uFrostIntensity));
            vec2 blurStep = uTexelSize * uFrostBlurPx * frostMask;

            vec3 blurred = vec3(0.0);
            float totalW = 0.0;
            // Golden-angle Vogel spiral taps for smooth, artifact-free frosted glass diffusion
            const float GOLDEN_ANGLE = 2.39996323;
            for (int i = 0; i < 12; i++) {
              float fi = float(i);
              float r = sqrt((fi + 0.5) / 12.0);
              float theta = fi * GOLDEN_ANGLE + coarse * 6.2831;
              vec2 tapUv = clamp(vUv + refractOffset + vec2(cos(theta), sin(theta)) * r * blurStep, vec2(0.002), vec2(0.998));
              float w = 1.0 - r * 0.35;
              blurred += texture2D(tScene, tapUv).rgb * w;
              totalW += w;
            }
            blurred /= max(0.001, totalW);

            // Desaturate and chill the blurred background through frosted ice
            float lum = dot(blurred, vec3(0.299, 0.587, 0.114));
            vec3 chilledScene = mix(blurred, vec3(lum) * glacialEdgeTint * 1.18, 0.32 * uFrostIntensity);

            // Blend progressively opaque crystalline ice rime over the frosted blurred edge
            float rimeBlend = clamp(uFrostOpacity * (0.36 + 0.64 * crystals) * frostMask, 0.0, 0.86);
            vec3 finalRgb = mix(chilledScene, iceRimeCol, rimeBlend) + vec3(0.92, 0.98, 1.0) * gustGlint * frostMask * 0.28;

            // Smooth alpha transition so the blurred glass fades seamlessly into the crisp central scene
            float edgeAlpha = clamp(smoothstep(0.0, 0.32, frostMask) * (0.38 + 0.62 * uFrostIntensity), 0.0, 0.96);
            gl_FragColor = vec4(finalRgb, edgeAlpha);
          } else {
            // Software WebGL fallback: clean procedural milky frosted glass + crystalline rime
            float milkyAlpha = clamp(frostMask * uFrostOpacity * (0.62 + 0.48 * crystals), 0.0, 0.72);
            vec3 finalRgb = mix(glacialEdgeTint, iceRimeCol, clamp(crystals + gustGlint * 0.4, 0.0, 1.0));
            gl_FragColor = vec4(finalRgb, milkyAlpha);
          }
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });

    const frostGeo = new THREE.PlaneGeometry(2, 2);
    this.frostOverlayMesh = new THREE.Mesh(frostGeo, this.frostOverlayMat);
    this.frostOverlayMesh.frustumCulled = false;
    this.frostOverlayScene.add(this.frostOverlayMesh);

    // 7. Dedicated Shader-Based Dimensional Portal Shift Screen Ripple Pass
    this.portalRippleOverlayScene = new THREE.Scene();
    this.portalRippleOverlayMat = new THREE.ShaderMaterial({
      uniforms: {
        tScene: { value: null },
        uHasSceneTex: { value: 0 },
        uTime: { value: 0 },
        uAspect: { value: w / h },
        uCenter: { value: new THREE.Vector2(0.5, 0.5) },
        uProgress: { value: 0 },
        uRadius: { value: 0.02 },
        uSecondaryRadius: { value: 0 },
        uAmplitude: { value: 0 },
        uChromatic: { value: 0 },
        uCrestGlow: { value: 0 },
        uColorA: { value: new THREE.Color(0x58e1ff) },
        uColorB: { value: new THREE.Color(0x3de095) },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D tScene;
        uniform float uHasSceneTex;
        uniform float uTime;
        uniform float uAspect;
        uniform vec2 uCenter;
        uniform float uProgress;
        uniform float uRadius;
        uniform float uSecondaryRadius;
        uniform float uAmplitude;
        uniform float uChromatic;
        uniform float uCrestGlow;
        uniform vec3 uColorA;
        uniform vec3 uColorB;

        varying vec2 vUv;

        void main() {
          if (uAmplitude <= 0.00015 && uCrestGlow <= 0.001) discard;

          vec2 delta = vUv - uCenter;
          vec2 aspectDelta = vec2(delta.x * uAspect, delta.y);
          float dist = length(aspectDelta);
          float angle = atan(aspectDelta.y, aspectDelta.x);
          vec2 dir = dist > 0.0005 ? normalize(delta) : vec2(0.0, 0.0);

          // Subtle organic angular modulation so the shockwave feels like liquid starlight
          float angularShimmer = 0.86 + 0.14 * sin(angle * 7.0 + uTime * 5.2) * cos(angle * 3.0 - uTime * 3.1);

          // Primary concentric refractive wave ring
          float d1 = dist - uRadius;
          float env1 = exp(-(d1 * d1) / 0.0125);
          float wave1 = sin(d1 * 44.0 - uProgress * 7.5) * env1;
          float crest1 = exp(-(d1 * d1) / 0.0019) * angularShimmer;

          // Secondary harmonic aftershock wave ring trailing behind the primary front
          float d2 = dist - uSecondaryRadius;
          float secGate = smoothstep(0.01, 0.09, uSecondaryRadius);
          float env2 = exp(-(d2 * d2) / 0.0095) * secGate;
          float wave2 = sin(d2 * 56.0 - uProgress * 10.0) * env2 * 0.56;
          float crest2 = exp(-(d2 * d2) / 0.0015) * secGate * 0.62 * angularShimmer;

          float combinedWave = wave1 + wave2;
          float combinedCrest = clamp(crest1 + crest2, 0.0, 1.0);
          float bandMask = clamp(env1 + env2 * 0.72, 0.0, 1.0);

          if (bandMask <= 0.004 && combinedCrest <= 0.004) discard;

          vec3 iridescent = mix(uColorA, uColorB, 0.5 + 0.5 * sin(angle * 2.0 + dist * 14.0 - uTime * 4.5));

          if (uHasSceneTex > 0.5) {
            // Physical radial lens displacement + subtle prismatic RGB dispersion along the wave crest
            vec2 offset = dir * combinedWave * uAmplitude * vec2(1.0 / max(0.5, uAspect), 1.0);
            vec2 caOffset = dir * (crest1 + crest2 * 0.7) * uChromatic * vec2(1.0 / max(0.5, uAspect), 1.0);

            vec2 uvR = clamp(vUv + offset + caOffset, vec2(0.002), vec2(0.998));
            vec2 uvG = clamp(vUv + offset, vec2(0.002), vec2(0.998));
            vec2 uvB = clamp(vUv + offset - caOffset, vec2(0.002), vec2(0.998));

            vec3 refracted = vec3(
              texture2D(tScene, uvR).r,
              texture2D(tScene, uvG).g,
              texture2D(tScene, uvB).b
            );

            // Specular luminous shimmer hugging the wavefront crest
            float highlight = combinedCrest * uCrestGlow * 0.52;
            float specularEdge = pow(combinedCrest, 2.4) * uCrestGlow * 0.35;
            vec3 finalRgb = refracted + iridescent * highlight + vec3(1.0, 0.98, 0.94) * specularEdge;
            float alpha = clamp(smoothstep(0.004, 0.22, bandMask) * 0.98, 0.0, 1.0);
            gl_FragColor = vec4(finalRgb, alpha);
          } else {
            // Software WebGL fallback: crisp translucent concentric dimensional wavefront rings
            float ringAlpha = clamp((combinedCrest * 0.56 + bandMask * 0.14) * uCrestGlow, 0.0, 0.72);
            vec3 ringCol = mix(iridescent, vec3(1.0, 0.99, 0.95), pow(combinedCrest, 2.2) * 0.45);
            gl_FragColor = vec4(ringCol, ringAlpha);
          }
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });

    const portalRippleGeo = new THREE.PlaneGeometry(2, 2);
    this.portalRippleOverlayMesh = new THREE.Mesh(portalRippleGeo, this.portalRippleOverlayMat);
    this.portalRippleOverlayMesh.frustumCulled = false;
    this.portalRippleOverlayScene.add(this.portalRippleOverlayMesh);

    // 8. Cinematic Photo Mode Post-Processing Pass (True Z-Buffer DOF + Film Color Grading + Scope Bars)
    this.photoPostScene = new THREE.Scene();
    this.photoPostMat = new THREE.ShaderMaterial({
      uniforms: {
        tScene: { value: null },
        tDepth: { value: null },
        uHasDepth: { value: 0 },
        uIsLinearHdr: { value: 0 },
        uTime: { value: 0 },
        uAspect: { value: w / h },
        uTexelSize: { value: new THREE.Vector2(1 / Math.max(1, w), 1 / Math.max(1, h)) },
        uNear: { value: 0.2 },
        uFar: { value: 1500.0 },
        uDofEnabled: { value: 0 },
        uFocusDist: { value: 12.0 },
        uFocalRange: { value: 8.5 },
        uMaxBlurPx: { value: 0.0 },
        uTintRgb: { value: new THREE.Vector3(1, 1, 1) },
        uTintStrength: { value: 0 },
        uContrast: { value: 1.0 },
        uSaturation: { value: 1.0 },
        uWarmth: { value: 0.0 },
        uShadowsTint: { value: new THREE.Vector3(1, 1, 1) },
        uHighlightsTint: { value: new THREE.Vector3(1, 1, 1) },
        uExposure: { value: 1.04 },
        uVignette: { value: 0.2 },
        uGrain: { value: 0.03 },
        uLetterbox: { value: 0.0 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D tScene;
        uniform sampler2D tDepth;
        uniform float uHasDepth;
        uniform float uIsLinearHdr;
        uniform float uTime;
        uniform float uAspect;
        uniform vec2 uTexelSize;
        uniform float uNear;
        uniform float uFar;
        uniform float uDofEnabled;
        uniform float uFocusDist;
        uniform float uFocalRange;
        uniform float uMaxBlurPx;
        uniform vec3 uTintRgb;
        uniform float uTintStrength;
        uniform float uContrast;
        uniform float uSaturation;
        uniform float uWarmth;
        uniform vec3 uShadowsTint;
        uniform vec3 uHighlightsTint;
        uniform float uExposure;
        uniform float uVignette;
        uniform float uGrain;
        uniform float uLetterbox;

        varying vec2 vUv;

        float photoHash(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        float getLinearViewZ(vec2 uv) {
          float d = texture2D(tDepth, uv).x;
          float zNdc = d * 2.0 - 1.0;
          return (2.0 * uNear * uFar) / max(0.001, (uFar + uNear - zNdc * (uFar - uNear)));
        }

        float computeCoc(float viewZ, vec2 uv) {
          if (uHasDepth > 0.5) {
            float dist = abs(viewZ - uFocusDist);
            float deadband = uFocalRange * 0.5;
            float ramp = max(2.2, uFocusDist * 0.52 + uFocalRange * 0.65);
            return smoothstep(0.0, 1.0, clamp((dist - deadband) / ramp, 0.0, 1.0));
          }
          float radial = length((uv - 0.5) * vec2(uAspect, 1.0));
          return smoothstep(0.22, 0.68, radial);
        }

        vec3 sampleLinearScene(vec2 uv) {
          vec3 c = texture2D(tScene, uv).rgb;
          return uIsLinearHdr > 0.5 ? c : pow(max(c, vec3(0.0)), vec3(2.2));
        }

        void main() {
          // 2.39:1 Anamorphic Cinematic Letterbox Bars
          if (uLetterbox > 0.5) {
            float barH = 0.115;
            if (vUv.y < barH || vUv.y > 1.0 - barH) {
              gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
              return;
            }
          }

          float centerZ = uHasDepth > 0.5 ? getLinearViewZ(vUv) : uFocusDist;
          float centerCoc = computeCoc(centerZ, vUv);
          vec3 col = sampleLinearScene(vUv);

          if (uDofEnabled > 0.5 && uMaxBlurPx > 0.25) {
            float blurScale = uMaxBlurPx * mix(0.14, 1.0, centerCoc);
            if (blurScale > 0.3) {
              vec2 stepSize = uTexelSize * blurScale;
              vec3 accum = col * 0.65;
              float weightSum = 0.65;
              const float GOLDEN_ANGLE = 2.39996323;
              float spin = photoHash(vUv * 512.0 + fract(uTime * 0.13)) * 0.4;

              for (int i = 0; i < 16; i++) {
                float fi = float(i);
                float r = sqrt((fi + 0.5) / 16.0);
                float theta = fi * GOLDEN_ANGLE + spin;
                vec2 tapUv = clamp(vUv + vec2(cos(theta), sin(theta)) * r * stepSize, vec2(0.002), vec2(0.998));

                float tapZ = uHasDepth > 0.5 ? getLinearViewZ(tapUv) : uFocusDist;
                float tapCoc = computeCoc(tapZ, tapUv);

                // Suppress crisp foreground silhouette bleed when blurring distant sky/peaks
                float w = 0.4 + 0.6 * tapCoc;
                if (uHasDepth > 0.5 && tapZ < centerZ - 1.2 && tapCoc < centerCoc * 0.55) {
                  w *= 0.22;
                }

                vec3 tapCol = sampleLinearScene(tapUv);
                accum += tapCol * w;
                weightSum += w;
              }
              col = mix(col, accum / max(0.001, weightSum), smoothstep(0.02, 0.24, centerCoc));
            }
          }

          // Linear HDR Exposure + Color Grading Filters
          col *= uExposure;
          col.r *= (1.0 + uWarmth * 0.18);
          col.b *= (1.0 - uWarmth * 0.18);

          float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
          float shadowMask = 1.0 - smoothstep(0.02, 0.35, lum);
          float highMask = smoothstep(0.28, 0.95, lum);
          col *= mix(vec3(1.0), uShadowsTint, shadowMask * 0.72);
          col *= mix(vec3(1.0), uHighlightsTint, highMask * 0.72);

          col = mix(col, col * uTintRgb, uTintStrength);

          float gradedLum = dot(col, vec3(0.2126, 0.7152, 0.0722));
          col = mix(vec3(gradedLum), col, uSaturation);
          col = max(vec3(0.0), (col - 0.18) * uContrast + 0.18);

          // Apply ACES Filmic Tone Mapping for GPU HDR render target (software GL already tone-mapped)
          if (uIsLinearHdr > 0.5) {
            #if defined( TONE_MAPPING )
              col = toneMapping(col);
            #endif
          }

          // Optical Lens Vignette & Film Grain
          if (uVignette > 0.005) {
            vec2 p = (vUv - 0.5) * vec2(uAspect * 0.85, 1.0);
            float vig = smoothstep(0.32, 0.96, length(p));
            col *= (1.0 - vig * uVignette * 0.68);
          }

          if (uGrain > 0.002) {
            float n = (photoHash(vUv * 947.0 + vec2(fract(uTime * 7.1), fract(uTime * 3.7))) - 0.5);
            col = max(vec3(0.0), col + n * uGrain * 0.14);
          }

          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
        }
      `,
      toneMapped: true,
      depthTest: false,
      depthWrite: false,
    });

    const photoPostGeo = new THREE.PlaneGeometry(2, 2);
    this.photoPostMesh = new THREE.Mesh(photoPostGeo, this.photoPostMat);
    this.photoPostMesh.frustumCulled = false;
    this.photoPostScene.add(this.photoPostMesh);
  }

  private ensureFrostFrameTexture(): THREE.FramebufferTexture {
    this.renderer.getDrawingBufferSize(this.frostSizeScratch);
    const w = Math.max(1, Math.floor(this.frostSizeScratch.x));
    const h = Math.max(1, Math.floor(this.frostSizeScratch.y));
    if (!this.frostFrameTexture || this.frostBufferSize.x !== w || this.frostBufferSize.y !== h) {
      this.frostFrameTexture?.dispose();
      const tex = new THREE.FramebufferTexture(w, h);
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.generateMipmaps = false;
      this.frostFrameTexture = tex;
      this.frostBufferSize.set(w, h);
      (this.frostOverlayMat.uniforms.uTexelSize.value as THREE.Vector2).set(1 / w, 1 / h);
    }
    return this.frostFrameTexture;
  }

  public setWeather(weather: WeatherMode): void {
    if (this.weather === weather) return;
    this.weather = weather;
    this.weatherShiftPulse = 1.0;
    if (weather === 'rain' || weather === 'storm') {
      // Begin near an active shower/tempest peak so rainfall is immediately visible on transition
      this.rainCyclePhase = Math.PI * 0.42;
    }
    if (weather === 'storm') {
      this.lightningFlash = 0.85;
      this.pendingLightningStrike = 0.9;
      this.lightningTimer = 2.6 + Math.random() * 3.0;
    }
  }

  public getWeather(): WeatherMode {
    return this.weather;
  }

  public getLiveRainIntensity(): number {
    return this.liveRainIntensity;
  }

  /**
   * Updates environmental context used by screen-space weather VFX
   * (altitude boosts blizzard frost/storm spray; Shrine shelter warms & thaws frost).
   */
  public setWeatherContext(altitudeNorm: number, isSheltered: boolean): void {
    this.weatherAltitudeNorm = Math.max(0, Math.min(1, altitudeNorm));
    this.weatherSheltered = isSheltered;
  }

  /**
   * Synchronizes subtle screen-space lens VFX directly with real-time Web Audio weather cues.
   */
  public triggerWeatherAudioCue(cue: WeatherAudioCueEvent): void {
    const intensity = Math.max(0.15, Math.min(1.2, cue.intensity));
    const biasX = Math.max(-1, Math.min(1, cue.pan));

    switch (cue.kind) {
      case 'rain_splash': {
        if (this.weatherSheltered && Math.random() < 0.65) return;
        const count = intensity > 0.72 ? 2 : 1;
        for (let i = 0; i < count; i++) {
          this.spawnScreenDroplet(intensity, biasX);
        }
        this.rainSprayPulse = Math.max(this.rainSprayPulse, 0.25 + intensity * 0.45);
        break;
      }
      case 'thunder_jolt': {
        if (this.weather === 'rain' || this.weather === 'storm') {
          const count = this.weatherSheltered ? 1 : intensity > 0.75 ? 3 : 2;
          for (let i = 0; i < count; i++) {
            this.spawnScreenDroplet(Math.min(1, intensity), biasX);
          }
          this.rainSprayPulse = Math.max(this.rainSprayPulse, Math.min(1, 0.45 + intensity * 0.55));
        } else if (this.weather === 'ashstorm') {
          this.ashCinderPulse = Math.max(this.ashCinderPulse, 0.45 + intensity * 0.4);
          this.ashBiasX = biasX;
        }
        break;
      }
      case 'blizzard_gust': {
        const shelterScale = this.weatherSheltered ? 0.25 : 1.0;
        this.frostGustPulse = Math.max(this.frostGustPulse, intensity * shelterScale);
        this.frostBiasX = biasX;
        if (!this.weatherSheltered) {
          this.screenFrostLevel = Math.min(1, this.screenFrostLevel + 0.08 * intensity);
        }
        break;
      }
      case 'ash_cinder': {
        const shelterScale = this.weatherSheltered ? 0.3 : 1.0;
        this.ashCinderPulse = Math.max(this.ashCinderPulse, intensity * shelterScale);
        this.ashBiasX = biasX;
        break;
      }
      case 'wind_surge': {
        if (this.weather === 'storm' && !this.weatherSheltered) {
          this.spawnScreenDroplet(intensity * 0.8, biasX);
        } else if (this.weather === 'blizzard' && !this.weatherSheltered) {
          this.frostGustPulse = Math.max(this.frostGustPulse, intensity * 0.6);
          this.frostBiasX = biasX;
        }
        break;
      }
    }
  }

  private spawnScreenDroplet(intensity: number, panBiasX?: number): void {
    const idx = this.screenDropletCursor;
    this.screenDropletCursor = (this.screenDropletCursor + 1) % this.screenDropletUniforms.length;

    const u = this.screenDropletUniforms[idx];
    const m = this.screenDropletMeta[idx];

    // Bias slightly toward outer viewing regions so the center gameplay crosshair stays clear
    let uvX: number;
    if (typeof panBiasX === 'number') {
      uvX = Math.max(0.06, Math.min(0.94, 0.5 + panBiasX * 0.36 + (Math.random() - 0.5) * 0.22));
    } else {
      uvX = 0.06 + Math.random() * 0.88;
    }
    let uvY = 0.16 + Math.random() * 0.78;
    // Nudge away from dead-center focal region so droplets stay subtle and unobtrusive
    if (Math.abs(uvX - 0.5) < 0.14 && Math.abs(uvY - 0.5) < 0.14) {
      uvY = uvY >= 0.5 ? Math.min(0.92, uvY + 0.2) : Math.max(0.14, uvY - 0.18);
    }

    const radius = (0.011 + Math.random() * 0.015) * (0.78 + intensity * 0.38);
    u.set(uvX, uvY, radius, 1.0);
    m.active = true;
    m.age = 0;
    m.life = 1.15 + Math.random() * 1.45;
    m.slideSpeed = (0.022 + Math.random() * 0.055) * (0.7 + intensity * 0.65);
    m.driftX = (this.weather === 'storm' ? 0.028 : 0.008) * (Math.random() * 0.6 + 0.4);
  }

  public consumeLightningStrike(): number {
    const val = this.pendingLightningStrike;
    this.pendingLightningStrike = 0;
    return val;
  }

  private applyWeatherImmediate(): void {
    const preset = WEATHER_PRESETS[this.biome][this.weather];
    if (!this.xrActive) {
      if (this.scene.background instanceof THREE.Color) {
        this.scene.background.setHex(preset.skyHex);
      } else {
        this.scene.background = new THREE.Color(preset.skyHex);
      }
    }
    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.color.setHex(preset.fogHex);
      this.scene.fog.density = preset.fogDensity;
    } else {
      this.scene.fog = new THREE.FogExp2(preset.fogHex, preset.fogDensity);
    }
    this.mistMat.opacity = preset.mistOpacity;
    this.mistMat.size = preset.mistSize;
    this.mistMat.color.setHex(preset.mistTint);
    this.mistPoints.visible = preset.mistOpacity > 0.01;
    this.renderer.toneMappingExposure = preset.exposure;
    this.applyWeatherLightIntensities(preset.sunScale, preset.hemiScale, preset.rimScale);
  }

  private applyWeatherLightIntensities(sunScale: number, hemiScale: number, rimScale: number): void {
    const sunVal = this.baseSunIntensity * sunScale;
    if (this.csm) {
      this.csm.lightIntensity = sunVal;
      for (const light of this.csm.lights) {
        light.intensity = sunVal;
      }
    } else if (this.fallbackSunLight) {
      this.fallbackSunLight.intensity = sunVal;
    }
    this.hemiLight.intensity = this.baseHemiIntensity * hemiScale;
    this.rimLight.intensity = this.baseRimIntensity * rimScale;
  }

  private updateWeather(dt: number, focusX: number, focusY: number, focusZ: number): void {
    const preset = WEATHER_PRESETS[this.biome][this.weather];
    const lvlEnv = getLevelEnvironment(this.activeEvolutionLevel);
    const wBlend = lvlEnv.blendWeight;
    const dampT = 1 - Math.exp(-2.2 * dt);
    const t = this.elapsed;

    // Sample spatial 12-Peak Elemental Weather around the player's live world position
    const peakEnv = samplePeakElementalWeather(focusX, focusZ, this.peakWeatherScratch);
    const isExtremeWeather =
      this.weather === 'storm' || this.weather === 'blizzard' || this.weather === 'ashstorm';
    // Blend peak elemental atmosphere harmoniously with difficulty weather presets
    const peakBlend = peakEnv.influence * (isExtremeWeather ? 0.52 : 0.76);

    // 0. Storm & Peak Tempest Lightning Flash Oscillator & Climate Transition Sweep Pulse
    if (this.weather === 'storm') {
      this.lightningTimer -= dt;
      if (this.lightningTimer <= 0) {
        this.lightningFlash = 0.78 + Math.random() * 0.35;
        this.pendingLightningStrike = this.lightningFlash;
        this.lightningTimer = 3.2 + Math.random() * 5.2;
      }
    } else if (peakEnv.ambientLightningRate > 0.05) {
      this.peakLightningTimer -= dt * (0.6 + peakEnv.ambientLightningRate * 2.2);
      if (this.peakLightningTimer <= 0) {
        this.lightningFlash = Math.max(this.lightningFlash, 0.35 + Math.random() * 0.28);
        this.peakLightningTimer = 4.0 + Math.random() * 5.5;
      }
    }
    this.lightningFlash = THREE.MathUtils.damp(this.lightningFlash, 0, 7.5, dt);
    this.weatherShiftPulse = Math.max(0, this.weatherShiftPulse - dt * 0.82);
    if (this.soulSkillPulse > 0.002) {
      this.soulSkillPulse = Math.max(0, this.soulSkillPulse - dt * (1.28 - this.soulSkillPower * 0.32));
      this.soulSkillPhase = Math.min(1.15, this.soulSkillPhase + dt * 1.48);
      if (this.soulSkillPulse <= 0.002) {
        this.soulSkillPulse = 0;
        this.soulSkillPower = 0;
      }
    }

    // 1. Smoothly blend Weather Preset + Cultivation Level Environment + 12-Peak Elemental Theme
    const lightningSkyBoost = this.lightningFlash * 0.38;
    if (!this.xrActive) {
      if (!(this.scene.background instanceof THREE.Color)) {
        this.scene.background = new THREE.Color(preset.skyHex);
      }
      _targetSkyColor.setHex(preset.skyHex).lerp(_levelTintColor.setHex(lvlEnv.skyHex), wBlend * 0.45);
      if (peakBlend > 0.005) {
        _targetSkyColor.lerp(_peakTintColor.setHex(peakEnv.skyHex), peakBlend);
      }
      if (lightningSkyBoost > 0.01) {
        _targetSkyColor.lerp(_color.setHex(0xd8ecff), lightningSkyBoost);
      }
      this.scene.background.lerp(_targetSkyColor, dampT);
    }

    if (this.scene.fog instanceof THREE.FogExp2) {
      _targetFogColor.setHex(preset.fogHex).lerp(_levelTintColor.setHex(lvlEnv.fogHex), wBlend * 0.45);
      if (peakBlend > 0.005) {
        _targetFogColor.lerp(_peakTintColor.setHex(peakEnv.fogHex), peakBlend);
      }
      if (lightningSkyBoost > 0.01) {
        _targetFogColor.lerp(_color.setHex(0xd8ecff), lightningSkyBoost * 0.75);
      }
      this.scene.fog.color.lerp(_targetFogColor, dampT);
      const targetDensity = Math.max(
        0.0022,
        preset.fogDensity + lvlEnv.fogDensityBoost + peakEnv.fogDensityOffset * peakEnv.influence,
      );
      this.scene.fog.density = THREE.MathUtils.damp(this.scene.fog.density, targetDensity, 2.2, dt);
    }

    this.renderer.toneMappingExposure = THREE.MathUtils.damp(
      this.renderer.toneMappingExposure,
      preset.exposure + peakEnv.exposureOffset * peakEnv.influence + this.lightningFlash * 0.24,
      2.4,
      dt,
    );

    const peakSunScale = THREE.MathUtils.lerp(1.0, peakEnv.sunScale, peakBlend);
    const curSun = this.csm
      ? this.csm.lightIntensity
      : (this.fallbackSunLight?.intensity ?? this.baseSunIntensity);
    const nextSun = THREE.MathUtils.damp(
      curSun,
      this.baseSunIntensity * (preset.sunScale * peakSunScale + this.lightningFlash * 1.15),
      2.4,
      dt,
    );
    _targetSunColor.setHex(0xffffff).lerp(_levelTintColor.setHex(lvlEnv.sunHex), Math.min(0.7, wBlend + 0.12));
    if (peakBlend > 0.005) {
      _targetSunColor.lerp(_peakTintColor.setHex(peakEnv.sunHex), peakBlend);
    }
    if (this.csm) {
      this.csm.lightIntensity = nextSun;
      for (const light of this.csm.lights) {
        light.intensity = nextSun;
        light.color.lerp(_targetSunColor, dampT);
      }
    } else if (this.fallbackSunLight) {
      this.fallbackSunLight.intensity = nextSun;
      this.fallbackSunLight.color.lerp(_targetSunColor, dampT);
    }

    const peakHemiScale = THREE.MathUtils.lerp(1.0, peakEnv.hemiScale, peakBlend);
    this.hemiLight.intensity = THREE.MathUtils.damp(
      this.hemiLight.intensity,
      this.baseHemiIntensity * (preset.hemiScale * peakHemiScale + this.lightningFlash * 0.55),
      2.4,
      dt,
    );
    _targetHemiSkyColor.setHex(lvlEnv.hemiSkyHex);
    _targetHemiGroundColor.setHex(lvlEnv.hemiGroundHex);
    if (peakBlend > 0.005) {
      _targetHemiSkyColor.lerp(_peakTintColor.setHex(peakEnv.hemiSkyHex), peakBlend);
      _targetHemiGroundColor.lerp(_peakTintColor.setHex(peakEnv.hemiGroundHex), peakBlend);
    }
    this.hemiLight.color.lerp(_targetHemiSkyColor, dampT);
    this.hemiLight.groundColor.lerp(_targetHemiGroundColor, dampT);

    const peakRimScale = THREE.MathUtils.lerp(1.0, peakEnv.rimScale, peakBlend);
    this.rimLight.intensity = THREE.MathUtils.damp(
      this.rimLight.intensity,
      this.baseRimIntensity * (preset.rimScale * peakRimScale + (this.activeEvolutionLevel >= 5 ? 0.35 : 0)),
      2.4,
      dt,
    );
    _targetRimColor.setHex(lvlEnv.rimHex);
    if (peakBlend > 0.005) {
      _targetRimColor.lerp(_peakTintColor.setHex(peakEnv.rimHex), peakBlend);
    }
    this.rimLight.color.lerp(_targetRimColor, dampT);

    if (this.ambientMotes) {
      const moteMat = this.ambientMotes.material as THREE.PointsMaterial;
      _levelTintColor.setHex(lvlEnv.moteHex);
      if (peakBlend > 0.005) {
        _levelTintColor.lerp(_peakTintColor.setHex(peakEnv.particleColorAHex), peakBlend * 0.8);
      }
      moteMat.color.lerp(_levelTintColor, dampT);
    }

    // 2. Drifting 3D Valley Mist, Blizzard Squalls & Volcanic Smoke Puffs
    const envMistBoost = this.activeEvolutionLevel >= 5 ? 0.08 : 0;
    const peakMistBoost = Math.max(0, peakEnv.fogDensityOffset * 18) * peakEnv.influence;
    this.mistMat.opacity = THREE.MathUtils.damp(
      this.mistMat.opacity,
      Math.min(0.68, preset.mistOpacity + envMistBoost + peakMistBoost),
      2.6,
      dt,
    );
    this.mistMat.size = THREE.MathUtils.damp(this.mistMat.size, preset.mistSize, 2.6, dt);
    _targetMistColor.setHex(preset.mistTint).lerp(_levelTintColor.setHex(lvlEnv.fogHex), wBlend * 0.25);
    if (peakBlend > 0.005) {
      _targetMistColor.lerp(_peakTintColor.setHex(peakEnv.mistTintHex), peakBlend * 0.85);
    }
    this.mistMat.color.lerp(_targetMistColor, 1 - Math.exp(-2.6 * dt));

    const mistVisible = this.mistMat.opacity > 0.008;
    this.mistPoints.visible = mistVisible;
    if (mistVisible) {
      const mistRadius = 64;
      const windSpeedMul =
        this.weather === 'blizzard'
          ? 2.85
          : this.weather === 'storm'
            ? 2.4
            : this.weather === 'ashstorm'
              ? 2.1
              : this.weather === 'rain'
                ? 1.55
                : this.weather === 'fog'
                  ? 0.72
                  : 1.0;
      const posAttr = this.mistPoints.geometry.attributes.position as THREE.BufferAttribute;

      for (let i = 0; i < this.mistParticles.length; i++) {
        const p = this.mistParticles[i];
        p.x += p.driftX * windSpeedMul * dt;
        p.z += (p.driftZ + Math.sin(t * 0.25 + p.phase) * 0.45) * windSpeedMul * dt;

        // Wrap puffs inside a moving volume around the active focal point
        let dx = p.x - focusX;
        let dz = p.z - focusZ;
        if (dx > mistRadius) p.x -= mistRadius * 2;
        else if (dx < -mistRadius) p.x += mistRadius * 2;
        if (dz > mistRadius) p.z -= mistRadius * 2;
        else if (dz < -mistRadius) p.z += mistRadius * 2;

        dx = p.x - focusX;
        dz = p.z - focusZ;
        if (dx * dx + dz * dz > mistRadius * mistRadius * 1.2) {
          const ang = Math.random() * Math.PI * 2;
          const rad = (0.35 + Math.random() * 0.65) * mistRadius;
          p.x = focusX + Math.cos(ang) * rad;
          p.z = focusZ + Math.sin(ang) * rad;
        }

        const groundY = terrainHeightAt(p.x, p.z, this.biome);
        const bob = Math.sin(t * 0.42 + p.phase) * 0.75;
        this.mistPositions[i * 3] = p.x;
        this.mistPositions[i * 3 + 1] = groundY + p.yOffset + bob;
        this.mistPositions[i * 3 + 2] = p.z;
      }
      posAttr.needsUpdate = true;
    }

    // 3. Driving Rain & Thunder Tempest Oscillator, Slanted Rain Streaks & Ground Splashes
    let targetRain = 0;
    if (this.weather === 'rain') {
      this.rainCyclePhase += dt * 0.26;
      const showerWave =
        0.68 +
        0.24 * Math.sin(this.rainCyclePhase) +
        0.08 * Math.sin(this.rainCyclePhase * 2.3 + 0.7);
      targetRain = THREE.MathUtils.clamp(showerWave, 0.36, 0.96);
    } else if (this.weather === 'storm') {
      this.rainCyclePhase += dt * 0.42;
      targetRain = THREE.MathUtils.clamp(0.92 + 0.08 * Math.sin(this.rainCyclePhase * 1.9), 0.85, 1.0);
    }
    this.liveRainIntensity = THREE.MathUtils.damp(this.liveRainIntensity, targetRain, 2.2, dt);

    const rainActive = this.liveRainIntensity > 0.02;
    this.rainLines.visible = rainActive;
    if (rainActive) {
      const isStorm = this.weather === 'storm';
      this.rainMat.opacity = (isStorm ? 0.32 : 0.18) + this.liveRainIntensity * (isStorm ? 0.52 : 0.42);
      const halfSpan = 28;
      const boxHeight = 30;
      const windX = isStorm ? -9.5 : -3.8;
      const windZ = isStorm ? -3.4 : -1.4;
      const speedMul = isStorm ? 1.45 : 1.05;
      const activeCount = Math.floor(
        this.rainDrops.length * (isStorm ? 1.0 : 0.3 + this.liveRainIntensity * 0.7),
      );
      const rainAttr = this.rainLines.geometry.attributes.position as THREE.BufferAttribute;

      for (let i = 0; i < this.rainDrops.length; i++) {
        const d = this.rainDrops[i];
        const base = i * 6;

        if (i >= activeCount) {
          this.rainPositions[base] = 0;
          this.rainPositions[base + 1] = -300;
          this.rainPositions[base + 2] = 0;
          this.rainPositions[base + 3] = 0;
          this.rainPositions[base + 4] = -300;
          this.rainPositions[base + 5] = 0;
          continue;
        }

        d.x += windX * dt;
        d.y -= d.speed * speedMul * dt;
        d.z += windZ * dt;

        // Wrap horizontally around focal point
        if (d.x - focusX > halfSpan) d.x -= halfSpan * 2;
        else if (d.x - focusX < -halfSpan) d.x += halfSpan * 2;
        if (d.z - focusZ > halfSpan) d.z -= halfSpan * 2;
        else if (d.z - focusZ < -halfSpan) d.z += halfSpan * 2;

        const groundY = Math.max(WATER_LEVEL, terrainHeightAt(d.x, d.z, this.biome));
        if (d.y < groundY) {
          // Spawn a subtle ground splash ring if drop hits near the player/camera
          const distSq = (d.x - focusX) * (d.x - focusX) + (d.z - focusZ) * (d.z - focusZ);
          if (distSq < 26 * 26 && Math.random() < (isStorm ? 0.38 : 0.24) * this.liveRainIntensity) {
            this.spawnRainSplash(d.x, groundY, d.z);
          }
          d.x = focusX + (Math.random() - 0.5) * halfSpan * 2;
          d.z = focusZ + (Math.random() - 0.5) * halfSpan * 2;
          const spawnGround = Math.max(WATER_LEVEL, terrainHeightAt(d.x, d.z, this.biome));
          d.y = Math.max(focusY + 14, spawnGround + 16) + Math.random() * boxHeight * 0.5;
        }

        const slantScale = (d.len * (isStorm ? 1.35 : 1.0)) / (d.speed * speedMul);
        this.rainPositions[base] = d.x;
        this.rainPositions[base + 1] = d.y;
        this.rainPositions[base + 2] = d.z;
        this.rainPositions[base + 3] = d.x - windX * slantScale;
        this.rainPositions[base + 4] = d.y + d.len * (isStorm ? 1.35 : 1.0);
        this.rainPositions[base + 5] = d.z - windZ * slantScale;
      }
      rainAttr.needsUpdate = true;
    }

    // 5. Update Dynamic GPU Climate Particle System (snowflakes, ash/embers, storm spray, mist motes)
    const pUniforms = this.climateParticleMat.uniforms;
    pUniforms.uTime.value = t;
    (pUniforms.uFocus.value as THREE.Vector3).set(focusX, focusY + 6.5, focusZ);
    const windVec = pUniforms.uWind.value as THREE.Vector3;
    windVec.x = THREE.MathUtils.damp(windVec.x, preset.particleWindX, 2.4, dt);
    windVec.y = THREE.MathUtils.damp(windVec.y, preset.particleVelY, 2.4, dt);
    windVec.z = THREE.MathUtils.damp(windVec.z, preset.particleWindZ, 2.4, dt);
    pUniforms.uSize.value = THREE.MathUtils.damp(pUniforms.uSize.value as number, preset.particleSize, 2.6, dt);
    pUniforms.uOpacity.value = THREE.MathUtils.damp(
      pUniforms.uOpacity.value as number,
      preset.particleOpacity,
      2.6,
      dt,
    );
    (pUniforms.uColorA.value as THREE.Color).lerp(_color.setHex(preset.particleColorA), dampT);
    (pUniforms.uColorB.value as THREE.Color).lerp(_levelTintColor.setHex(preset.particleColorB), dampT);
    pUniforms.uStyle.value = preset.particleStyle;
    pUniforms.uPixelRatio.value = this.renderer.getPixelRatio();
    this.climateParticles.visible = (pUniforms.uOpacity.value as number) > 0.02;

    // 5b. Update 12-Peak Elemental Weather Particle System (falling petals, snowflakes, embers, sparks, starlight)
    this.peakElementalParticles.update(
      dt,
      t,
      focusX,
      focusY,
      focusZ,
      peakEnv,
      this.renderer.getPixelRatio(),
      isExtremeWeather ? 0.72 : 1.0,
    );

    // 6. Update Fullscreen Atmospheric Climate Shader Overlay uniforms
    const oUniforms = this.weatherOverlayMat.uniforms;
    oUniforms.uTime.value = t;
    oUniforms.uMistAmt.value = THREE.MathUtils.damp(
      oUniforms.uMistAmt.value as number,
      this.weather === 'mist' ? 1.0 : 0.0,
      2.5,
      dt,
    );
    oUniforms.uFogAmt.value = THREE.MathUtils.damp(
      oUniforms.uFogAmt.value as number,
      this.weather === 'fog' ? 1.0 : 0.0,
      2.5,
      dt,
    );
    oUniforms.uRainAmt.value = THREE.MathUtils.damp(
      oUniforms.uRainAmt.value as number,
      this.weather === 'rain' ? 1.0 : 0.0,
      2.5,
      dt,
    );
    oUniforms.uStormAmt.value = THREE.MathUtils.damp(
      oUniforms.uStormAmt.value as number,
      this.weather === 'storm' ? 1.0 : 0.0,
      2.5,
      dt,
    );
    oUniforms.uBlizzardAmt.value = THREE.MathUtils.damp(
      oUniforms.uBlizzardAmt.value as number,
      this.weather === 'blizzard' ? 1.0 : 0.0,
      2.5,
      dt,
    );
    oUniforms.uAshAmt.value = THREE.MathUtils.damp(
      oUniforms.uAshAmt.value as number,
      this.weather === 'ashstorm' ? 1.0 : 0.0,
      2.5,
      dt,
    );
    oUniforms.uLightning.value = this.lightningFlash;
    oUniforms.uShiftPulse.value = this.weatherShiftPulse;
    _color.setHex(preset.overlayTint);
    if (peakBlend > 0.005) {
      _color.lerp(_peakTintColor.setHex(peakEnv.fogHex), peakBlend * 0.65);
    }
    (oUniforms.uTint.value as THREE.Color).lerp(_color, dampT);
    oUniforms.uSoulPulse.value = this.soulSkillPulse;
    oUniforms.uSoulPhase.value = this.soulSkillPhase;
    oUniforms.uSoulPower.value = this.soulSkillPower;
    this.gunScreenPulse = THREE.MathUtils.damp(this.gunScreenPulse, 0, 18, dt);
    if (this.gunScreenPulse < 0.002) this.gunScreenPulse = 0;
    oUniforms.uGunRecoilPulse.value = this.gunScreenPulse;

    // 6b. Update Intensity-Scaled & Audio-Synced Screen-Space Weather VFX (droplets, frost, condensation, cinders)
    const vfx = computeWeatherVfxIntensity(
      this.weather,
      this.liveRainIntensity,
      this.weatherAltitudeNorm,
      this.weatherSheltered,
    );

    // Spawn continuous ambient lens droplets during rain/storm proportional to weather intensity
    if (vfx.rainSplash > 0.04) {
      const dropletsPerSec = 0.65 + vfx.rainSplash * (this.weather === 'storm' ? 5.2 : 2.9);
      this.screenDropletSpawnAccum += dt * dropletsPerSec;
      while (this.screenDropletSpawnAccum >= 1) {
        this.screenDropletSpawnAccum -= 1;
        this.spawnScreenDroplet(vfx.rainSplash);
      }
    } else {
      this.screenDropletSpawnAccum = 0;
    }

    // Advance sliding screen droplets & decay splash pulses
    let anyActiveDroplet = false;
    for (let i = 0; i < this.screenDropletUniforms.length; i++) {
      const m = this.screenDropletMeta[i];
      const u = this.screenDropletUniforms[i];
      if (!m.active) {
        u.w = 0;
        continue;
      }
      m.age += dt;
      if (m.age >= m.life) {
        m.active = false;
        u.w = 0;
        continue;
      }
      anyActiveDroplet = true;
      const life01 = Math.max(0, 1 - m.age / m.life);
      // Droplets pause briefly on impact then trickle downward under gravity
      const slideFactor = m.age > 0.16 ? 1.0 : 0.15;
      u.x = Math.max(0.02, Math.min(0.98, u.x + m.driftX * slideFactor * dt));
      u.y -= m.slideSpeed * slideFactor * dt;
      u.w = life01;
      if (u.y < -0.05) {
        m.active = false;
        u.w = 0;
      }
    }

    // Progressive blizzard exposure & hostility buildup: frost gradually thickens & blurs edges
    // the longer the player endures exposed blizzard conditions (faster at high altitude, thawing in Shrine Shelter)
    if (this.weather === 'blizzard' && !this.weatherSheltered) {
      const climbAccel = 0.048 + this.weatherAltitudeNorm * 0.045;
      this.blizzardExposure = Math.min(1, this.blizzardExposure + dt * climbAccel);
    } else {
      const thawSpeed = this.weatherSheltered ? 0.34 : 0.24;
      this.blizzardExposure = Math.max(0, this.blizzardExposure - dt * thawSpeed);
    }
    const squallWave = 0.88 + 0.12 * Math.sin(t * 0.45);
    const progressiveFrostTarget =
      this.weather === 'blizzard'
        ? Math.min(1, vfx.frostTarget * (0.28 + 0.72 * this.blizzardExposure) * squallWave)
        : 0;

    // Smoothly creep or thaw screen frost, mist condensation, and decay audio-triggered weather pulses
    const frostRate = progressiveFrostTarget > this.screenFrostLevel ? 0.65 : 1.25;
    this.screenFrostLevel = THREE.MathUtils.damp(this.screenFrostLevel, progressiveFrostTarget, frostRate, dt);
    this.frostGustPulse = THREE.MathUtils.damp(this.frostGustPulse, 0, 2.2, dt);
    this.condensationLevel = THREE.MathUtils.damp(this.condensationLevel, vfx.condensation, 1.8, dt);
    this.ashCinderPulse = THREE.MathUtils.damp(
      this.ashCinderPulse,
      vfx.heatAsh * 0.24,
      2.6,
      dt,
    );
    this.rainSprayPulse = THREE.MathUtils.damp(this.rainSprayPulse, 0, 3.2, dt);

    oUniforms.uRainVfx.value = anyActiveDroplet
      ? Math.max(vfx.rainSplash, this.rainSprayPulse, 0.22)
      : 0;
    oUniforms.uFrostLevel.value = this.screenFrostLevel;
    oUniforms.uFrostPulse.value = this.frostGustPulse;
    oUniforms.uFrostBiasX.value = this.frostBiasX;
    oUniforms.uCondensation.value = this.condensationLevel;
    oUniforms.uAshCinderPulse.value = this.ashCinderPulse;
    oUniforms.uAshBiasX.value = this.ashBiasX;

    // Update dedicated Shader-Based Screen Frost Edge-Blur Overlay uniforms
    const frostParams = computeBlizzardFrostParams(this.screenFrostLevel, this.frostGustPulse);
    const fUniforms = this.frostOverlayMat.uniforms;
    fUniforms.uTime.value = t;
    fUniforms.uFrostIntensity.value = frostParams.effectiveIntensity;
    fUniforms.uFrostOpacity.value = frostParams.opacity;
    fUniforms.uFrostBlurPx.value = frostParams.blurRadiusPx;
    fUniforms.uFrostReach.value = frostParams.edgeReach;
    fUniforms.uFrostPulse.value = this.frostGustPulse;
    fUniforms.uFrostBiasX.value = this.frostBiasX;

    // 4. Update Expanding Ground Rain Splash Rings
    let anySplash = false;
    for (let i = 0; i < this.rainSplashes.length; i++) {
      const sp = this.rainSplashes[i];
      if (!sp.active) continue;
      sp.age += dt;
      if (sp.age >= sp.life) {
        sp.active = false;
        _mat4.makeScale(0, 0, 0);
        this.splashInstanced.setMatrixAt(i, _mat4);
        continue;
      }
      anySplash = true;
      const u = sp.age / sp.life;
      // Quick outward ring expansion then soft shrink-out
      const ringScale = u < 0.72 ? (0.25 + (u / 0.72) * 0.95) * sp.maxScale : (1 - (u - 0.72) / 0.28) * 1.2 * sp.maxScale;
      _up.set(sp.nx, sp.ny, sp.nz);
      _quat.setFromUnitVectors(_yAxis, _up);
      _scale.set(Math.max(0.001, ringScale), 1, Math.max(0.001, ringScale));
      _mat4.compose(_vec3A.set(sp.x, sp.y + 0.06, sp.z), _quat, _scale);
      this.splashInstanced.setMatrixAt(i, _mat4);
    }
    this.splashInstanced.visible = anySplash;
    if (anySplash) {
      this.splashMat.opacity = 0.22 + this.liveRainIntensity * 0.34;
      this.splashInstanced.instanceMatrix.needsUpdate = true;
    }
  }

  private spawnRainSplash(x: number, groundY: number, z: number): void {
    const sp = this.rainSplashes[this.splashCursor];
    this.splashCursor = (this.splashCursor + 1) % this.rainSplashes.length;
    sp.active = true;
    sp.x = x;
    sp.y = groundY;
    sp.z = z;
    if (groundY <= WATER_LEVEL + 0.05) {
      sp.nx = 0;
      sp.ny = 1;
      sp.nz = 0;
    } else {
      terrainNormalAt(x, z, this.biome, this.weatherNormalScratch);
      sp.nx = this.weatherNormalScratch.x;
      sp.ny = this.weatherNormalScratch.y;
      sp.nz = this.weatherNormalScratch.z;
    }
    sp.age = 0;
    sp.life = 0.24 + Math.random() * 0.14;
    sp.maxScale = 0.85 + Math.random() * 0.75;
  }

  public setBiome(biome: BiomeId): void {
    this.biome = biome;
    const isJungle = biome === 'jungle';

    const sunColor = isJungle ? 0xffebc2 : 0xffe8cf;
    this.baseSunIntensity = isJungle ? 2.4 : 2.55;
    this.baseHemiIntensity = isJungle ? 0.88 : 0.9;
    this.baseRimIntensity = 0.58;

    if (this.csm) {
      this.csm.lightDirection
        .set(isJungle ? -0.54 : -0.62, isJungle ? -0.76 : -0.68, isJungle ? -0.36 : -0.39)
        .normalize();
      for (const light of this.csm.lights) {
        light.color.setHex(sunColor);
      }
    } else if (this.fallbackSunLight) {
      this.fallbackSunLight.color.setHex(sunColor);
    }

    if (isJungle) {
      this.hemiLight.color.setHex(0x88e5d0);
      this.hemiLight.groundColor.setHex(0x1f3822);
      this.rimLight.color.setHex(0x52d6a6);
    } else {
      this.hemiLight.color.setHex(0xa8d8ff);
      this.hemiLight.groundColor.setHex(0x283645);
      this.rimLight.color.setHex(0x8cc8ff);
    }

    this.applyWeatherImmediate();
    this.rebuildMountainWorld();
    this.initCollectiblePool();
    this.initRollingBoulderPool();
    this.initBeastPools();
    this.rebuildLandmarks();
  }

  private rebuildLandmarks(): void {
    this.disposeGroupWithCsm(this.landmarksGroup);
    this.landmarkVisuals = [];

    const res = this.getModelResources();
    for (const lm of WORLD_LANDMARKS) {
      const y = terrainHeightAt(lm.x, lm.z, this.biome);
      const shrine = createLandmarkShrine(res, lm.accentHex);
      shrine.group.position.set(lm.x, y - 0.15, lm.z);
      // Orient summit gateway facing center of valley
      shrine.group.rotation.y = Math.atan2(-lm.x, -lm.z);
      this.landmarksGroup.add(shrine.group);
      this.landmarkVisuals.push({
        id: lm.id,
        ...shrine,
      });
    }
    this.registerCsmMaterials(this.landmarksGroup);
  }

  private rebuildMountainWorld(): void {
    this.disposeGroupWithCsm(this.envGroup);
    this.terrainMesh = null;
    this.waterMeshes = [];
    this.ambientMotes = null;
    this.naturalObstacles = [];

    const isJungle = this.biome === 'jungle';

    // 1. Colossal Explorable 3D Mountain Continent (960 x 960 units covering 720m playable diameter)
    const terrainSize = WORLD_PLAY_RADIUS * 2 + 240;
    const terrainSegs = this.isSoftwareGl ? 136 : 244;
    const terrainGeo = new THREE.PlaneGeometry(terrainSize, terrainSize, terrainSegs, terrainSegs);
    terrainGeo.rotateX(-Math.PI / 2);

    const pos = terrainGeo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const nScratch = { x: 0, y: 1, z: 0 };

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const y = terrainHeightAt(x, z, this.biome);
      pos.setY(i, y);

      terrainNormalAt(x, z, this.biome, nScratch);
      const steepness = 1 - nScratch.y;

      if (isJungle) {
        if (y < WATER_LEVEL + 0.7) {
          _color.setHex(0x2d4a3a); // lagoon shore
        } else if (steepness > 0.25) {
          _color.setHex(0x4c584e); // mossy granite cliff rock
        } else if (y < 11) {
          _color.setHex(0x2a6b3b); // lush valley grass
        } else if (y < 24) {
          _color.setHex(0x3a8243); // highland foliage slopes
        } else if (y < 38) {
          _color.setHex(0x638853); // misty cloud forest
        } else {
          _color.setHex(0xc8dcc4); // sunlit celestial mist summit
        }
      } else {
        if (y < WATER_LEVEL + 0.7) {
          _color.setHex(0x384d5e); // glacial lake pebbles
        } else if (steepness > 0.24 && y < 34) {
          _color.setHex(0x5b6a78); // exposed alpine granite cliffs
        } else if (y < 9.5) {
          _color.setHex(0x3a6448); // alpine meadow & pine valley floor
        } else if (y < 18.5) {
          _color.setHex(0x556e5c); // rocky sub-alpine ridge
        } else if (y < 28.0) {
          _color.setHex(0x7d8c9a); // high mountain scree
        } else {
          _color.setHex(0xeef6ff); // gleaming snow-capped colossal peaks
        }
      }
      colors[i * 3] = _color.r;
      colors[i * 3 + 1] = _color.g;
      colors[i * 3 + 2] = _color.b;
    }

    terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    terrainGeo.computeVertexNormals();

    const terrainTex = createTerrainTexture(this.biome, this.maxAnisotropy);
    terrainTex.repeat.set(92, 92);
    const terrainMat = new THREE.MeshStandardMaterial({
      map: terrainTex,
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.02,
      flatShading: false,
    });

    this.terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
    this.terrainMesh.castShadow = !this.isSoftwareGl;
    this.terrainMesh.receiveShadow = true;
    this.envGroup.add(this.terrainMesh);

    // 2. Alpine Glacial Lakes / Emerald Lagoons nestled in continental basins
    const waterMat = new THREE.MeshStandardMaterial({
      color: isJungle ? 0x16948c : 0x3b8ec4,
      emissive: isJungle ? 0x063d3b : 0x0d3254,
      emissiveIntensity: 0.35,
      roughness: 0.12,
      metalness: 0.35,
      transparent: true,
      opacity: 0.85,
    });
    for (const lake of WORLD_LAKES) {
      const waterGeo = new THREE.CircleGeometry(lake.radius * 1.45, 36);
      waterGeo.rotateX(-Math.PI / 2);
      const wm = new THREE.Mesh(waterGeo, waterMat);
      wm.position.set(lake.x, WATER_LEVEL, lake.z);
      wm.receiveShadow = true;
      this.envGroup.add(wm);
      this.waterMeshes.push(wm);
    }

    // 3. Instanced Continental Mountain Forest (~740 towering pines/jungle trees across the 480-unit world!)
    let seed = isJungle ? 4219 : 7331;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    const treePlacements: Array<{ x: number; y: number; z: number; s: number; rot: number; tint: number }> = [];
    const targetTrees = this.isSoftwareGl ? 460 : 960;

    let attempts = 0;
    while (treePlacements.length < targetTrees && attempts < 18000) {
      attempts++;
      const angle = rand() * Math.PI * 2;
      const dist = 14 + Math.sqrt(rand()) * (WORLD_PLAY_RADIUS + 26);
      const x = Math.cos(angle) * dist;
      const z = Math.sin(angle) * dist;

      // Keep spawn meadow and initial northern sightline open
      if (isNearSpawn(x, z, 13.5)) continue;
      if (Math.abs(x) < 6.5 && z < 0 && z > -28) continue;
      if (isDeepWater(x, z, this.biome)) continue;

      // Keep all 12 Peak Shrines clear
      if (WORLD_LANDMARKS.some((lm) => Math.hypot(x - lm.x, z - lm.z) < lm.radius + 2.2)) continue;

      const y = terrainHeightAt(x, z, this.biome);
      if (y < WATER_LEVEL + 1.2) continue;
      if (!isJungle && y > 27.5) continue; // Alpine treeline stops below high glacial peaks!
      if (isJungle && y > 39.0) continue;

      terrainNormalAt(x, z, this.biome, nScratch);
      if (nScratch.y < 0.8) continue;

      if (treePlacements.some((tp) => Math.hypot(tp.x - x, tp.z - z) < 5.0)) continue;

      const s = 1.7 + rand() * 2.2;
      treePlacements.push({ x, y, z, s, rot: rand() * Math.PI * 2, tint: 0.88 + rand() * 0.24 });

      if (dist <= WORLD_PLAY_RADIUS + 3) {
        this.naturalObstacles.push({
          x,
          z,
          radius: 0.44 * s,
          kind: 'tree',
        });
      }
    }

    const trunkGeo = isJungle
      ? new THREE.CylinderGeometry(0.18, 0.34, 3.2, 7)
      : new THREE.CylinderGeometry(0.15, 0.3, 2.4, 7);
    trunkGeo.translate(0, isJungle ? 1.5 : 1.1, 0);

    const canopyLowGeo = isJungle
      ? new THREE.DodecahedronGeometry(1.5, 1)
      : new THREE.ConeGeometry(1.45, 3.2, 7);
    canopyLowGeo.translate(0, isJungle ? 3.2 : 3.0, 0);

    const canopyHighGeo = isJungle
      ? new THREE.DodecahedronGeometry(1.08, 1)
      : new THREE.ConeGeometry(1.0, 2.5, 7);
    canopyHighGeo.translate(0, isJungle ? 4.35 : 4.75, 0);

    const trunkMat = new THREE.MeshStandardMaterial({
      color: isJungle ? 0x563924 : 0x4b382a,
      roughness: 0.92,
      metalness: 0.02,
    });
    const canopyLowMat = new THREE.MeshStandardMaterial({
      color: isJungle ? 0x25783c : 0x1f5446,
      roughness: 0.78,
      metalness: 0.02,
      flatShading: true,
    });
    const canopyHighMat = new THREE.MeshStandardMaterial({
      color: isJungle ? 0x47a84d : 0xddeeff,
      roughness: isJungle ? 0.72 : 0.45,
      metalness: 0.02,
      flatShading: true,
    });

    const tCount = treePlacements.length;
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, tCount);
    const canopiesLow = new THREE.InstancedMesh(canopyLowGeo, canopyLowMat, tCount);
    const canopiesHigh = new THREE.InstancedMesh(canopyHighGeo, canopyHighMat, tCount);

    for (let i = 0; i < tCount; i++) {
      const p = treePlacements[i];
      _euler.set(0, p.rot, 0);
      _quat.setFromEuler(_euler);
      _scale.set(p.s, p.s * (0.92 + (i % 5) * 0.05), p.s);
      _mat4.compose(_vec3A.set(p.x, p.y - 0.35, p.z), _quat, _scale);
      trunks.setMatrixAt(i, _mat4);
      canopiesLow.setMatrixAt(i, _mat4);
      canopiesHigh.setMatrixAt(i, _mat4);
      _color.setRGB(p.tint, p.tint, p.tint);
      canopiesLow.setColorAt(i, _color);
    }
    trunks.instanceMatrix.needsUpdate = true;
    canopiesLow.instanceMatrix.needsUpdate = true;
    canopiesHigh.instanceMatrix.needsUpdate = true;
    if (canopiesLow.instanceColor) canopiesLow.instanceColor.needsUpdate = true;

    trunks.computeBoundingSphere();
    canopiesLow.computeBoundingSphere();
    canopiesHigh.computeBoundingSphere();

    if (!this.isSoftwareGl) {
      trunks.castShadow = true;
      trunks.receiveShadow = true;
      canopiesLow.castShadow = true;
      canopiesLow.receiveShadow = true;
      canopiesHigh.castShadow = true;
      canopiesHigh.receiveShadow = true;
    }
    this.envGroup.add(trunks, canopiesLow, canopiesHigh);

    // 4. Instanced Natural Continental Boulders & Crags (~310 collidable rock hazards!)
    const rockCount = this.isSoftwareGl ? 170 : 310;
    const rockPlacements: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; rot: number; tint: number }> = [];
    let rAttempts = 0;
    while (rockPlacements.length < rockCount && rAttempts < 6000) {
      rAttempts++;
      const angle = rand() * Math.PI * 2;
      const dist = 16 + Math.sqrt(rand()) * (WORLD_PLAY_RADIUS + 18);
      const x = Math.cos(angle) * dist;
      const z = Math.sin(angle) * dist;
      if (isNearSpawn(x, z, 14)) continue;
      if (Math.abs(x) < 6 && z < 0 && z > -26) continue;
      if (isDeepWater(x, z, this.biome)) continue;
      if (WORLD_LANDMARKS.some((lm) => Math.hypot(x - lm.x, z - lm.z) < lm.radius + 2.0)) continue;
      if (rockPlacements.some((rp) => Math.hypot(rp.x - x, rp.z - z) < 5.5)) continue;

      const y = terrainHeightAt(x, z, this.biome);
      const sx = 1.3 + rand() * 2.2;
      const sy = 1.2 + rand() * 2.8;
      const sz = 1.3 + rand() * 2.2;
      rockPlacements.push({ x, y, z, sx, sy, sz, rot: rand() * Math.PI * 2, tint: 0.85 + rand() * 0.28 });

      if (dist <= WORLD_PLAY_RADIUS + 2) {
        this.naturalObstacles.push({
          x,
          z,
          radius: Math.max(sx, sz) * 0.72,
          kind: 'rock',
        });
      }
    }

    const rockGeo = new THREE.DodecahedronGeometry(1.0, 0);
    const rockMat = new THREE.MeshStandardMaterial({
      color: isJungle ? 0x536358 : 0x67788a,
      roughness: 0.88,
      metalness: 0.05,
      flatShading: true,
    });
    const rocks = new THREE.InstancedMesh(rockGeo, rockMat, rockPlacements.length);
    for (let i = 0; i < rockPlacements.length; i++) {
      const r = rockPlacements[i];
      _euler.set(rand() * 0.35, r.rot, rand() * 0.35);
      _quat.setFromEuler(_euler);
      _scale.set(r.sx, r.sy, r.sz);
      _mat4.compose(_vec3A.set(r.x, r.y + r.sy * 0.35, r.z), _quat, _scale);
      rocks.setMatrixAt(i, _mat4);
      _color.setRGB(r.tint, r.tint, r.tint);
      rocks.setColorAt(i, _color);
    }
    rocks.instanceMatrix.needsUpdate = true;
    if (rocks.instanceColor) rocks.instanceColor.needsUpdate = true;
    rocks.computeBoundingSphere();
    rocks.receiveShadow = true;
    if (!this.isSoftwareGl) rocks.castShadow = true;
    this.envGroup.add(rocks);

    // 5. Atmospheric Mountain Snowdrifts / Jungle Fireflies (wrapping smoothly around the player)
    const moteCount = 320;
    const motePositions = new Float32Array(moteCount * 3);
    for (let i = 0; i < moteCount; i++) {
      const mx = (rand() - 0.5) * 140;
      const mz = (rand() - 0.5) * 140;
      const my = terrainHeightAt(mx, mz, this.biome) + 2 + rand() * 26;
      motePositions[i * 3] = mx;
      motePositions[i * 3 + 1] = my;
      motePositions[i * 3 + 2] = mz;
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute('position', new THREE.BufferAttribute(motePositions, 3));
    const moteMat = new THREE.PointsMaterial({
      color: isJungle ? 0xe6ff7a : 0xeef8ff,
      size: isJungle ? 0.36 : 0.28,
      transparent: true,
      opacity: isJungle ? 0.82 : 0.65,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.ambientMotePositions = motePositions;
    this.ambientMotes = new THREE.Points(moteGeo, moteMat);
    this.ambientMotes.frustumCulled = false;
    this.envGroup.add(this.ambientMotes);

    // Register terrain, water, instanced trees, and instanced boulders with CSM
    this.registerCsmMaterials(this.envGroup);
  }

  /**
   * Rebuilds all player-placed or preset mountain course props flush onto the 3D mountain terrain.
   */
  public syncFormation(formation: FormationData): void {
    this.disposeGroupWithCsm(this.propsGroup);
    this.animatedTotems = [];
    this.animatedPortals = [];
    this.animatedBoosts = [];

    const res = this.getModelResources();
    const nScratch = { x: 0, y: 1, z: 0 };

    for (const prop of formation.props) {
      let block: THREE.Group | null = null;
      const y = terrainHeightAt(prop.x, prop.z, this.biome);
      terrainNormalAt(prop.x, prop.z, this.biome, nScratch);

      if (prop.type === 'wall') {
        block = createWallBlock(res);
        block.scale.setScalar(1.95);
        block.rotation.y = ((Math.abs(prop.x * 7 + prop.z * 13) % 4) * Math.PI) / 2;
      } else if (prop.type === 'totem') {
        block = createTotemBlock(res);
        block.scale.setScalar(1.75);
        const core = block.getObjectByName('totemCore');
        const ring = block.getObjectByName('totemRing');
        if (core && ring) {
          this.animatedTotems.push({ core, ring, baseY: 2.75 });
        }
      } else if (prop.type === 'portalA' || prop.type === 'portalB') {
        const variant = prop.type === 'portalA' ? 'A' : 'B';
        const peakLm = getPortalLandmark(prop.id);
        block = createPortalBlock(res, variant, peakLm?.accentHex);
        block.scale.setScalar(4.2);
        const halo = block.getObjectByName('portalHalo') as THREE.Mesh | undefined;
        const innerWheel = block.getObjectByName('portalInnerWheel') as THREE.Mesh | undefined;
        const orbitGroup = block.getObjectByName('portalOrbitGroup');
        const skyBeam = block.getObjectByName('portalSkyBeam');
        const climateLight = block.getObjectByName('portalClimateLight') as THREE.PointLight | undefined;
        const climateCore = block.getObjectByName('portalClimateCore') as THREE.Mesh | undefined;
        const vortexMesh = block.getObjectByName('portalVortexShader') as THREE.Mesh | undefined;
        const particlePoints = block.getObjectByName('portalParticleVortex') as THREE.Points | undefined;
        const shockwaveRing = block.getObjectByName('portalShockwaveRing') as THREE.Mesh | undefined;
        const s1 = block.getObjectByName('portalShard1');
        const s2 = block.getObjectByName('portalShard2');
        const screen = block.getObjectByName(
          variant === 'A' ? 'portalBrowserScreenA' : 'portalBrowserScreenB',
        ) as THREE.Mesh | undefined;
        const crest = block.getObjectByName('portalTabCrest');
        if (screen) {
          const tex = this.ensurePortalBrowserTexture(variant);
          if (tex && screen.material instanceof THREE.MeshBasicMaterial) {
            screen.material.map = tex;
            screen.material.needsUpdate = true;
          }
        }
        if (halo && s1 && s2) {
          this.animatedPortals.push({
            portalId: prop.id,
            root: block,
            halo,
            innerWheel,
            orbitGroup,
            skyBeam,
            climateLight,
            climateCore,
            vortexMat:
              vortexMesh && vortexMesh.material instanceof THREE.ShaderMaterial
                ? vortexMesh.material
                : null,
            particleMat:
              particlePoints && particlePoints.material instanceof THREE.ShaderMaterial
                ? particlePoints.material
                : null,
            shockwaveRing: shockwaveRing ?? null,
            ringMat: halo.material instanceof THREE.MeshStandardMaterial ? halo.material : null,
            innerRingMat:
              innerWheel && innerWheel.material instanceof THREE.MeshStandardMaterial
                ? innerWheel.material
                : null,
            s1,
            s2,
            screen,
            crest,
            spinAngle: 0,
            innerSpinAngle: 0,
            orbitAngle: 0,
          });
        }
      } else if (prop.type === 'boost') {
        block = createBoostBlock(res);
        block.scale.setScalar(2.35);
        // Align boost pad cleanly to mountain slope normal!
        _up.set(nScratch.x, nScratch.y, nScratch.z);
        block.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), _up);
        const core = block.getObjectByName('boostCore');
        const ring = block.getObjectByName('boostRing');
        if (core && ring) {
          this.animatedBoosts.push({ core, ring });
        }
      }

      if (block) {
        block.position.set(prop.x, y - (prop.type === 'boost' ? 0.02 : 0.15), prop.z);
        this.propsGroup.add(block);
      }
    }
    this.registerCsmMaterials(this.propsGroup);
  }

  public setBuilderOverlayVisible(visible: boolean): void {
    this.boundaryRing.visible = visible;
    if (!visible) {
      this.hoverGhost.visible = false;
    }
  }

  public resetBuilderCamera(): void {
    this.builderYaw = 0.28;
    this.builderPitch = 0.94;
    this.builderDist = 175;
    this.builderFocus.set(0, 12, -30);
  }

  public adjustBuilderOrbit(dx: number, dy: number): void {
    this.builderYaw -= dx * 0.007;
    this.builderPitch = THREE.MathUtils.clamp(this.builderPitch + dy * 0.006, 0.35, 1.48);
  }

  public adjustBuilderZoom(deltaY: number): void {
    this.builderDist = THREE.MathUtils.clamp(this.builderDist + deltaY * 0.14, 34, 340);
  }

  /**
   * Raycasts pointer directly onto the 3D sculpted mountain terrain for placing props anywhere!
   */
  public pickMountainPoint(clientX: number, clientY: number): WorldPoint2D | null {
    if (!this.terrainMesh) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObject(this.terrainMesh, false);
    if (hits.length > 0) {
      const pt = hits[0].point;
      if (Math.hypot(pt.x, pt.z) <= WORLD_PLAY_RADIUS - 2) {
        this.hoverGhost.visible = true;
        this.hoverGhost.position.set(pt.x, pt.y + 0.1, pt.z);
        return { x: pt.x, z: pt.z };
      }
    }
    this.hoverGhost.visible = false;
    return null;
  }

  public hideHoverGhost(): void {
    this.hoverGhost.visible = false;
  }

  public snapCameraHeading(heading: number): void {
    this.smoothHeading = heading;
  }

  /**
   * Builds a surface-hugging 3D orientation quaternion from terrain normal + heading.
   */
  private applyTerrainPose(obj: THREE.Object3D, pose: SnakePose3D, yLift = 0.04): void {
    obj.position.set(pose.x, pose.y + yLift, pose.z);

    _up.set(pose.nx, pose.ny, pose.nz).normalize();
    _fwd.set(Math.sin(pose.heading), 0, Math.cos(pose.heading));
    // Project forward tangent onto slope plane
    _fwd.addScaledVector(_up, -_fwd.dot(_up));
    if (_fwd.lengthSq() < 0.0001) {
      _fwd.set(0, 0, 1);
    } else {
      _fwd.normalize();
    }
    _right.crossVectors(_up, _fwd).normalize();
    _basisMat.makeBasis(_right, _up, _fwd);
    obj.quaternion.setFromRotationMatrix(_basisMat);
  }

  public updateVisuals(
    dt: number,
    snake: RenderSnakeState,
    orbs: CollectibleOrb[],
    boulders: RollingBoulder[],
    beasts: WildBeast[],
    projectiles: MagicProjectile[],
    shockwaves: ShockwaveEffect[],
    visitedLandmarkIds: Set<string>,
    gameMode: GameMode,
    cameraMode: CameraMode,
    evolutionLevel = 1,
    nextLandmarkId: string | null = null,
    fissures: GroundFissure[] = [],
    globalRankingPortal: GlobalRankingPortalState | null = null,
    soulEchoArena: SoulEchoArenaState | null = null,
  ): void {
    this.elapsed += dt;
    this.activeEvolutionLevel = evolutionLevel;
    this.lastSnakeHeadPos.set(snake.head.x, snake.head.y, snake.head.z);
    const t = this.elapsed;
    const stage = getStageForLevel(evolutionLevel);
    const magic = getMagicTierForLevel(evolutionLevel);

    // 1. Update fallback directional light position if running without CSM
    if (this.fallbackSunLight) {
      this.fallbackSunLight.position.set(snake.head.x + 36, snake.head.y + 52, snake.head.z + 28);
      this.fallbackSunLight.target.position.set(snake.head.x, snake.head.y, snake.head.z);
      this.fallbackSunLight.target.updateMatrixWorld();
    }

    // 2. Update 12-Stage Morphing Serpent -> Naga -> Ascended Human Avatar!
    const traversalStrain = Math.max(0, Math.min(1, snake.traversalStrain ?? 0));
    const steerNorm = Math.max(-1, Math.min(1, snake.steerRateNorm ?? 0));
    const isAshTraversal =
      (snake.traversalClimate ?? this.weather) === 'ashstorm';

    const isFpvActive =
      cameraMode === 'fpv' && gameMode === 'playing' && !this.photoModeState?.active;
    const showSerpentHead = !isFpvActive && stage.humanFaceBlend < 0.85 && stage.serpentScale > 0.05;
    this.snakeHeadGroup.visible = showSerpentHead;
    if (showSerpentHead) {
      const headScale = stage.serpentScale * (1 - stage.humanFaceBlend * 0.45);
      this.applyTerrainPose(this.snakeHeadGroup, snake.head, 0.03);
      if (traversalStrain > 0.01) {
        // Bank head against heavy snowdrift/ash resistance when turning & buffet slightly in headwind
        this.snakeHeadGroup.rotateZ(steerNorm * traversalStrain * 0.28);
        this.snakeHeadGroup.rotateY(Math.sin(t * 9.5) * 0.055 * traversalStrain);
      }
      this.snakeHeadGroup.scale.setScalar(headScale);
      const hornS = Math.max(0.001, stage.hornScale);
      this.snakeLeftHorn.scale.setScalar(hornS);
      this.snakeRightHorn.scale.setScalar(hornS);
      this.snakeCrown.scale.set(0.8 * hornS, 0.45 * hornS, 1.5 * hornS);

      // Tongue flick
      const flick = Math.max(0, Math.sin(t * 7.2) * Math.sin(t * 2.1));
      this.snakeTongue.scale.z = 0.25 + flick * 1.1;
      this.snakeTongue.rotation.y = Math.sin(t * 20) * 0.16 * flick;
    }

    // Scale color progression + sprint boost glow + blizzard frost rime / ashstorm cinder coating
    _color.setHex(stage.scaleColorHex);
    if (traversalStrain > 0.02) {
      const weatherTintHex = isAshTraversal ? 0xf97316 : 0xbae6fd;
      const rT = ((weatherTintHex >> 16) & 255) / 255;
      const gT = ((weatherTintHex >> 8) & 255) / 255;
      const bT = (weatherTintHex & 255) / 255;
      const blend = traversalStrain * 0.26;
      _color.r = _color.r * (1 - blend) + rT * blend;
      _color.g = _color.g * (1 - blend) + gT * blend;
      _color.b = _color.b * (1 - blend) + bT * blend;
    }
    this.snakeHeadMat.color.lerp(_color, 1 - Math.exp(-3 * dt));
    this.snakeBodyMat.color.lerp(_color, 1 - Math.exp(-3 * dt));

    const targetEmissive = snake.boostActive ? 0.55 : stage.auraIntensity * 0.18;
    this.snakeHeadMat.emissive.setHex(0xffe066);
    this.snakeHeadMat.emissiveIntensity = THREE.MathUtils.damp(
      this.snakeHeadMat.emissiveIntensity,
      targetEmissive,
      8,
      dt,
    );
    this.snakeBodyMat.emissive.setHex(stage.level >= 10 ? 0xffe066 : 0x28c78a);
    this.snakeBodyMat.emissiveIntensity = THREE.MathUtils.damp(
      this.snakeBodyMat.emissiveIntensity,
      snake.boostActive ? 0.38 : stage.level >= 11 ? 0.5 : 0.0,
      8,
      dt,
    );

    // Serpent body segments (fade into ethereal spirit trail at Lv 11, completely gone at Lv 12 Ascended Human!)
    const showTail = stage.tailOpacity > 0.02;
    this.snakeBodyMat.opacity = stage.tailOpacity;
    this.snakeCrestMat.opacity = stage.tailOpacity;
    this.snakeBellyMat.opacity = stage.tailOpacity;

    const segCount = showTail ? Math.min(snake.segments.length, MAX_SNAKE_SEGMENTS) : 0;
    const bodyScaleBase = Math.max(0.55, stage.serpentScale);
    for (let i = 0; i < MAX_SNAKE_SEGMENTS; i++) {
      const segMesh = this.snakeBodyPool[i];
      if (i >= segCount || (isFpvActive && i < 2)) {
        segMesh.visible = false;
        continue;
      }
      segMesh.visible = true;
      const pose = snake.segments[i];
      this.applyTerrainPose(segMesh, pose, 0.03);
      if (traversalStrain > 0.02) {
        // Labored lateral coil heave as the serpent pushes through deep snowdrifts or volcanic ash
        const lateralStrain =
          Math.sin(t * 7.2 - i * 0.55) * 0.085 * traversalStrain * (1 + Math.abs(steerNorm) * 0.7);
        segMesh.translateX(lateralStrain);
      }

      const ratio = segCount > 1 ? i / (segCount - 1) : 0;
      const taper = THREE.MathUtils.lerp(0.92, 0.42, Math.pow(ratio, 1.35)) * bodyScaleBase;
      const pulse = 1 + Math.sin(t * 8.0 - i * 0.48) * 0.04;
      segMesh.scale.setScalar(taper * pulse);
    }

    // 2a-ii. 3D Difficult Traversal Wake & Turning Resistance VFX ('blizzard' snowplow / 'ashstorm' cinder wake)
    const wakeRig = this.traversalWakeRig;
    const showWake = traversalStrain > 0.015 && gameMode === 'playing';
    wakeRig.group.visible = showWake;
    if (showWake) {
      this.applyTerrainPose(wakeRig.group, snake.head, 0.02);
      const primaryHex = isAshTraversal ? 0xfb923c : 0xdbeafe;
      const secondaryHex = isAshTraversal ? 0xfacc15 : 0x38bdf8;
      const moteHex = isAshTraversal ? 0xfdba74 : 0xe0f2fe;
      const moteEmissiveHex = isAshTraversal ? 0xea580c : 0x0284c7;

      wakeRig.primaryMat.color.setHex(primaryHex);
      wakeRig.secondaryMat.color.setHex(secondaryHex);
      wakeRig.moteMat.color.setHex(moteHex);
      wakeRig.moteMat.emissive.setHex(moteEmissiveHex);

      const speedFactor = Math.max(0.45, Math.min(1.4, snake.speedRatio));
      const turnEffort = Math.abs(steerNorm);
      wakeRig.primaryMat.opacity = Math.min(0.82, traversalStrain * (0.44 + speedFactor * 0.22 + turnEffort * 0.16));
      wakeRig.secondaryMat.opacity = Math.min(0.74, traversalStrain * (0.34 + turnEffort * 0.28));
      wakeRig.moteMat.opacity = Math.min(0.92, traversalStrain * 0.88);

      // Forward snowplow / ash-drift crescent bow wave pulses and banks with steering
      const bowScale = (0.82 + speedFactor * 0.28 + Math.sin(t * 9.0) * 0.06) * (0.75 + traversalStrain * 0.35);
      wakeRig.bowWaveMesh.scale.set(bowScale + turnEffort * 0.18, bowScale, 1 + traversalStrain * 0.4);
      wakeRig.bowWaveMesh.rotation.z = Math.PI * 0.025 - steerNorm * 0.32;

      // Asymmetric flank V-wake ribbons: turning left (steerNorm > 0) flares the outside right wake & vice versa!
      const leftFlare = 1 + Math.max(0, -steerNorm) * 0.85 + turnEffort * 0.2;
      const rightFlare = 1 + Math.max(0, steerNorm) * 0.85 + turnEffort * 0.2;
      wakeRig.leftWakeMesh.scale.set(leftFlare, 1, 0.78 + speedFactor * 0.34);
      wakeRig.rightWakeMesh.scale.set(rightFlare, 1, 0.78 + speedFactor * 0.34);
      wakeRig.leftWakeMesh.rotation.y = -0.34 - Math.max(0, -steerNorm) * 0.26;
      wakeRig.rightWakeMesh.rotation.y = 0.34 + Math.max(0, steerNorm) * 0.26;

      // Swirling ground traction eddy ring
      wakeRig.eddyRingMesh.rotation.z = t * (2.6 + turnEffort * 3.2) * (steerNorm >= 0 ? 1 : -1);
      const eddyScale = 0.88 + traversalStrain * 0.32 + Math.sin(t * 7.5) * 0.07;
      wakeRig.eddyRingMesh.scale.setScalar(eddyScale);

      // 8 faceted drift motes streaming backward from the bow wave along both flanks
      const moteCount = wakeRig.driftMotes.length;
      for (let i = 0; i < moteCount; i++) {
        const mote = wakeRig.driftMotes[i];
        const side = i % 2 === 0 ? 1 : -1;
        const phase = (t * (1.85 + speedFactor * 0.95) + i / moteCount) % 1;
        const zPos = 0.58 - phase * 2.45;
        const sideBoost = side * steerNorm < 0 ? 1.35 : 0.85;
        const xPos =
          side * (0.42 + phase * 0.92 * sideBoost) - steerNorm * phase * 0.48;
        const yPos = 0.12 + Math.sin(phase * Math.PI) * (0.46 + turnEffort * 0.28);
        mote.position.set(xPos, yPos, zPos);
        mote.rotation.set(t * 5.2 + i, t * 6.4 - i, t * 4.1);
        const s = Math.sin(phase * Math.PI) * (0.75 + traversalStrain * 0.55);
        mote.scale.setScalar(Math.max(0.01, s));
      }
    }

    // Articulated Evolution & Ascended Human Rig (Lv 5+ forelimbs/wings -> Lv 8+ Naga -> Lv 11-12 Full Human!)
    const showAscensionRig = stage.nagaTorsoBlend > 0.05 || stage.wingBlend > 0.05 || stage.legsBlend > 0.05;
    this.ascensionRig.group.visible = showAscensionRig;
    if (showAscensionRig) {
      const rig = this.ascensionRig;
      // Keep human/naga standing mostly upright on slopes with gentle lean into terrain
      rig.group.position.set(snake.head.x, snake.head.y + 0.02, snake.head.z);
      _up.set(snake.head.nx * 0.25, 1.0, snake.head.nz * 0.25).normalize();
      _fwd.set(Math.sin(snake.head.heading), 0, Math.cos(snake.head.heading));
      _fwd.addScaledVector(_up, -_fwd.dot(_up)).normalize();
      _right.crossVectors(_up, _fwd).normalize();
      _basisMat.makeBasis(_right, _up, _fwd);
      rig.group.quaternion.setFromRotationMatrix(_basisMat);

      // Advance running gait phase proportional to speed (held still when Photo Mode freezes time)
      const gaitDrag = 1 - traversalStrain * 0.14;
      if (!this.photoModeState?.active) {
        this.gaitPhase += dt * (4.2 + snake.speedRatio * 4.8) * gaitDrag;
      }
      const stride = Math.sin(this.gaitPhase);

      // Scale whole human rig cleanly (1.05 height at Ascended Human so mountains still feel monumental!)
      const rigScale = THREE.MathUtils.lerp(0.76, 1.08, stage.nagaTorsoBlend);
      rig.group.scale.setScalar(rigScale);

      // Legs emerge at Lv 10-12
      const hasLegs = stage.legsBlend > 0.05;
      rig.legsGroup.visible = hasLegs;
      if (hasLegs) {
        rig.legsGroup.scale.set(1, stage.legsBlend, 1);
        const legSwing = stride * 0.68 * stage.legsBlend;
        rig.leftLegPivot.rotation.x = legSwing;
        rig.rightLegPivot.rotation.x = -legSwing;
        rig.upperBody.position.y = 0.26 + stage.legsBlend * 0.68 + Math.abs(Math.cos(this.gaitPhase)) * 0.05;
      } else {
        // Seated upright atop the front serpent coils (Naga / Wyrm form)
        rig.upperBody.position.y = 0.22 + stage.nagaTorsoBlend * 0.16;
      }

      // Multi-DOF spring-damped hand cannon recoil, blowback slide, tilting barrel, hammer & trigger kinematics
      const recoilAccel = -175 * this.gunRecoil - 19 * this.gunRecoilVel;
      this.gunRecoilVel += recoilAccel * dt;
      this.gunRecoil = Math.max(-0.18, this.gunRecoil + this.gunRecoilVel * dt);
      if (Math.abs(this.gunRecoil) < 0.002 && Math.abs(this.gunRecoilVel) < 0.01) {
        this.gunRecoil = 0;
        this.gunRecoilVel = 0;
      }

      const twistAccel = -210 * this.gunTwist - 22 * this.gunTwistVel;
      this.gunTwistVel += twistAccel * dt;
      this.gunTwist += this.gunTwistVel * dt;
      if (Math.abs(this.gunTwist) < 0.002 && Math.abs(this.gunTwistVel) < 0.01) {
        this.gunTwist = 0;
        this.gunTwistVel = 0;
      }

      const blowbackAccel = -230 * this.gunBlowback - 24 * this.gunBlowbackVel;
      this.gunBlowbackVel += blowbackAccel * dt;
      this.gunBlowback = Math.max(-0.08, this.gunBlowback + this.gunBlowbackVel * dt);
      if (Math.abs(this.gunBlowback) < 0.002 && Math.abs(this.gunBlowbackVel) < 0.01) {
        this.gunBlowback = 0;
        this.gunBlowbackVel = 0;
      }

      this.gunSlideKick = THREE.MathUtils.damp(this.gunSlideKick, 0, 26, dt);
      this.gunHammerKick = THREE.MathUtils.damp(this.gunHammerKick, 0, 22, dt);
      this.gunTriggerPull = THREE.MathUtils.damp(this.gunTriggerPull, 0, 30, dt);
      this.gunFlashTimer = Math.max(0, this.gunFlashTimer - dt);

      // Forelimbs / Arms + Half-Human Mounted Hand Cannon (Lv 8+)
      const armScale = Math.max(0.01, stage.nagaTorsoBlend);
      rig.leftArmPivot.scale.setScalar(armScale);
      rig.rightArmPivot.scale.setScalar(armScale);
      rig.leftArmPivot.rotation.x = -stride * 0.58 - Math.max(0, this.gunRecoil) * 0.18;
      rig.leftArmPivot.rotation.z = 0.14 + Math.sin(t * 2.5) * 0.04 + Math.max(0, this.gunRecoil) * 0.14;

      const showGun = evolutionLevel >= 8;
      rig.gunGroup.visible = showGun;
      if (showGun) {
        // Right arm locks into forward firing stance with vertical recoil flip, rifling twist & axial blowback
        const kick = Math.max(0, this.gunRecoil);
        const blowback = Math.max(0, this.gunBlowback);
        rig.rightArmPivot.rotation.x = -Math.PI * 0.46 + stride * 0.07 - kick * 0.62;
        rig.rightArmPivot.rotation.z = -0.07 - kick * 0.11 + this.gunTwist * 0.09;
        rig.rightArmPivot.rotation.y = -0.05 + this.gunTwist * 0.07;

        rig.gunGroup.position.set(
          this.gunTwist * 0.016,
          -0.68 + kick * 0.115 - blowback * 0.045,
          0.11 - blowback * 0.088,
        );
        rig.gunGroup.rotation.x = Math.PI * 0.46 - kick * 0.34;
        rig.gunGroup.rotation.y = this.gunTwist * 0.12;
        rig.gunGroup.rotation.z = this.gunTwist * 0.25;

        // Reciprocating blowback slide, short-recoil tilting barrel, skeletonized hammer & trigger squeeze
        rig.gunSlide.position.z = -this.gunSlideKick * 0.165;
        rig.gunBarrelGroup.position.z = -this.gunSlideKick * 0.042;
        rig.gunBarrelGroup.rotation.x = -this.gunSlideKick * 0.068;
        rig.gunHammerPivot.rotation.x = -this.gunHammerKick * 0.92;
        rig.gunTrigger.rotation.x = 0.28 + this.gunTriggerPull * 0.42;
        rig.gunTrigger.position.z = 0.072 - this.gunTriggerPull * 0.014;

        // Full upper-body fallback recoil rock on firing + forward headwind lean in blizzard/ashstorm
        rig.upperBody.rotation.x = traversalStrain * 0.16 - kick * 0.26;
        rig.upperBody.rotation.y = this.gunTwist * 0.08;
        rig.upperBody.rotation.z = -steerNorm * traversalStrain * 0.2;
        rig.upperBody.position.z = -kick * 0.21;

        const flashFrac = this.gunFlashTimer / 0.078;
        rig.gunMuzzleFlash.visible = flashFrac > 0;
        if (flashFrac > 0) {
          rig.gunMuzzleFlash.scale.setScalar(0.76 + flashFrac * 0.74);
          rig.gunMuzzleLight.intensity = 8.2 * flashFrac;
        } else {
          rig.gunMuzzleLight.intensity = 0;
        }
        rig.gunCoreMat.emissiveIntensity = 1.25 + kick * 3.1;
      } else {
        rig.rightArmPivot.rotation.x = stride * 0.58;
        rig.rightArmPivot.rotation.z = -0.14 - Math.sin(t * 2.5) * 0.04;
        rig.rightArmPivot.rotation.y = 0;
        rig.upperBody.rotation.x = traversalStrain * 0.16;
        rig.upperBody.rotation.y = 0;
        rig.upperBody.rotation.z = -steerNorm * traversalStrain * 0.2;
        rig.upperBody.position.z = 0;
        rig.gunMuzzleFlash.visible = false;
        rig.gunMuzzleLight.intensity = 0;
      }

      // Skin color shifts from emerald-tinted scaled Naga to warm Human skin!
      _color.setHex(stage.humanFaceBlend > 0.65 ? 0xe6b992 : 0x74b898);
      rig.skinMat.color.lerp(_color, 1 - Math.exp(-4 * dt));

      // Human head emerges at Lv 8+ (hidden in FPV to avoid self-head clipping while keeping right-hand gun visible!)
      rig.humanHeadGroup.visible = !isFpvActive && stage.humanFaceBlend > 0.15;
      if (rig.humanHeadGroup.visible) {
        rig.humanHeadGroup.scale.setScalar(0.55 + stage.humanFaceBlend * 0.48);
        rig.humanHeadGroup.rotation.y = Math.sin(t * 1.4) * 0.06;
      }

      // Cloak appears on Naga & Human forms and billows back with speed + storm gusts
      rig.cloak.visible = !isFpvActive && stage.nagaTorsoBlend >= 0.8;
      if (rig.cloak.visible) {
        rig.cloak.rotation.x =
          0.18 +
          snake.speedRatio * 0.28 +
          traversalStrain * 0.22 +
          Math.sin(t * (7.5 + traversalStrain * 5.0)) * (0.08 + traversalStrain * 0.09);
        rig.cloak.rotation.z =
          traversalStrain > 0.02
            ? Math.sin(t * 11.2) * 0.14 * traversalStrain - steerNorm * 0.16 * traversalStrain
            : 0;
      }

      // Drake Wings flap at Lv 6-9
      const showWings = stage.wingBlend > 0.05;
      rig.leftWingPivot.visible = showWings;
      rig.rightWingPivot.visible = showWings;
      if (showWings) {
        const ws = stage.wingBlend;
        rig.leftWingPivot.scale.setScalar(ws);
        rig.rightWingPivot.scale.setScalar(ws);
        const flap = Math.sin(t * (snake.boostActive ? 11 : 6.2)) * 0.34;
        rig.leftWingPivot.rotation.y = 0.28 + flap;
        rig.rightWingPivot.rotation.y = -0.28 - flap;
      }

      // Golden Ascension Halo
      rig.auraRing.visible = !isFpvActive && stage.auraIntensity > 0.2;
      if (rig.auraRing.visible) {
        rig.auraRing.rotation.z = t * 1.1;
        rig.auraRing.scale.setScalar(0.65 + stage.auraIntensity * 0.5);
        rig.auraMat.opacity = 0.25 + stage.auraIntensity * 0.65;
        rig.auraMat.emissiveIntensity = snake.boostActive ? 1.8 : 1.0 + stage.auraIntensity * 0.5;
      }
    }

    // 2b. Escalating Player Arcane Aura (orbiting rune shards + glowing rune circle)
    const auraRig = this.playerAuraRig;
    const orbCount = magic.auraOrbs;
    auraRig.group.visible = orbCount > 0;
    if (orbCount > 0) {
      auraRig.group.position.set(snake.head.x, snake.head.y + 0.08, snake.head.z);
      auraRig.orbMat.color.setHex(magic.manaColorHex);
      auraRig.orbMat.emissive.setHex(magic.manaColorHex);
      auraRig.orbMat.emissiveIntensity = snake.boostActive ? 2.2 : 1.35 + (evolutionLevel / 12) * 0.7;

      const orbitRadius = 1.05 + evolutionLevel * 0.045;
      const orbitSpeed = 1.8 + evolutionLevel * 0.12;
      const baseHeight = stage.legsBlend > 0.4 ? 1.35 : 0.92;
      for (let i = 0; i < auraRig.orbs.length; i++) {
        const orbMesh = auraRig.orbs[i];
        if (i >= orbCount) {
          orbMesh.visible = false;
          continue;
        }
        orbMesh.visible = true;
        const angle = t * orbitSpeed + (i * Math.PI * 2) / orbCount;
        orbMesh.position.set(
          Math.cos(angle) * orbitRadius,
          baseHeight + Math.sin(t * 3.2 + i * 1.3) * 0.22,
          Math.sin(angle) * orbitRadius,
        );
        orbMesh.rotation.set(t * 2.1 + i, t * 2.8, 0);
        const orbScale = 0.8 + (evolutionLevel / 12) * 0.55;
        orbMesh.scale.setScalar(orbScale);
      }

      const showGroundRune = evolutionLevel >= 4;
      auraRig.groundRing.visible = showGroundRune;
      if (showGroundRune) {
        auraRig.ringMat.color.setHex(magic.manaColorHex);
        auraRig.ringMat.opacity = 0.14 + ((evolutionLevel - 3) / 9) * 0.28 + Math.sin(t * 3.5) * 0.05;
        auraRig.groundRing.rotation.z = t * 0.7;
        auraRig.groundRing.scale.setScalar(0.95 + (evolutionLevel / 12) * 0.45);
      }
    }

    // 2c. Dynamic GPU Particle Qi Aura around Serpent Coils -> Ascended Human Silhouette
    this.qiAuraCastSurge = Math.max(0, this.qiAuraCastSurge - dt * 2.4);
    if (this.qiAuraParticles) {
      this.qiAuraTrailScratch[0].set(snake.head.x, snake.head.y + 0.08, snake.head.z);
      let anchorCount = 1;
      if (showTail && snake.segments.length > 0) {
        const usableSegs = Math.min(snake.segments.length, 28);
        for (let a = 1; a < 8; a += 1) {
          const segIdx = Math.min(
            snake.segments.length - 1,
            Math.floor((a / 7) * (usableSegs - 1)),
          );
          const sp = snake.segments[segIdx];
          if (sp) {
            this.qiAuraTrailScratch[anchorCount].set(sp.x, sp.y + 0.08, sp.z);
            anchorCount += 1;
          }
        }
      }
      const humanBlend = Math.max(
        stage.legsBlend,
        stage.nagaTorsoBlend * 0.52,
      );
      const secondaryHex =
        traversalStrain > 0.25
          ? isAshTraversal
            ? 0xfb923c
            : 0xbae6fd
          : evolutionLevel >= 10
            ? 0xffd24d
            : stage.scaleColorHex;
      const density = 0.3 + (evolutionLevel / 12) * 0.7;
      const boostAmount = snake.boostActive ? 1.15 : traversalStrain * 0.35;
      const castSurge = Math.min(1.5, this.qiAuraCastSurge + (this.gunFlashTimer > 0 ? 0.55 : 0));
      const auraOpacity =
        gameMode === 'playing' || gameMode === 'paused' || gameMode === 'title'
          ? (isFpvActive ? 0.58 : 0.94)
          : 0.5;

      this.qiAuraParticles.update(
        applyVfxConfigToAuraParams(
          {
            dt,
            timeSec: t,
            trailAnchors: this.qiAuraTrailScratch,
            trailCount: anchorCount,
            primaryColorHex: magic.manaColorHex,
            secondaryColorHex: secondaryHex,
            humanBlend,
            density,
            boostAmount,
            castSurge,
            auraScale: 0.92 + (evolutionLevel / 12) * 0.38,
            opacity: auraOpacity,
          },
          getActiveVfxConfig(),
        ),
      );
    }

    // 3. Sync & Animate World Collectibles across the Continent
    let goldenIdx = 0;
    let normalIdx = 14;
    for (const slot of this.collectiblePool) {
      slot.active = false;
      slot.group.visible = false;
    }
    for (const orb of orbs) {
      let slotIdx = -1;
      if (orb.golden && goldenIdx < 14) {
        slotIdx = goldenIdx++;
      } else if (!orb.golden && normalIdx < MAX_COLLECTIBLES) {
        slotIdx = normalIdx++;
      }
      if (slotIdx < 0) continue;
      const slot = this.collectiblePool[slotIdx];
      slot.active = true;
      slot.group.visible = true;
      slot.group.position.set(orb.x, orb.y + 0.15, orb.z);

      const core = slot.group.getObjectByName('fruitCore');
      const halo = slot.group.getObjectByName('fruitHalo');
      if (core) {
        core.rotation.y = t * (orb.golden ? 2.4 : 1.7) + orb.id;
        core.position.y = 0.56 + Math.sin(t * 3.1 + orb.id) * 0.12;
      }
      if (halo) {
        halo.rotation.z = t * 2.2 + orb.id;
        halo.position.y = 0.56 + Math.sin(t * 3.1 + orb.id) * 0.12;
      }
    }

    // 4. Sync & Animate Dynamic Rolling Mountain Boulders
    for (let i = 0; i < MAX_ROLLING_BOULDERS; i++) {
      const mesh = this.rollingBoulderPool[i];
      const b = boulders[i];
      if (!b) {
        mesh.visible = false;
        continue;
      }
      mesh.visible = true;
      mesh.position.set(b.x, b.y + b.radius * 0.88, b.z);
      mesh.scale.setScalar(b.radius);
      mesh.rotation.set(b.rotX, 0, b.rotZ);
    }

    // 4b. Sync & Animate Roaming Wild Mountain Animals, Peak Guardians & Subterranean Ghost Clan
    const usedByKind: Record<BeastKind, number> = {
      wolf: 0,
      boar: 0,
      eagle: 0,
      guardian: 0,
      wraith: 0,
      soul_elder: 0,
    };
    for (const kind of ['wolf', 'boar', 'eagle', 'guardian', 'wraith', 'soul_elder'] as BeastKind[]) {
      for (const rig of this.beastPools[kind]) {
        rig.group.visible = false;
      }
    }
    for (let i = 0; i < beasts.length; i++) {
      const beast = beasts[i];
      const pool = this.beastPools[beast.kind];
      const idx = usedByKind[beast.kind];
      if (!pool || idx >= pool.length) continue;
      usedByKind[beast.kind] = idx + 1;

      const rig = pool[idx];
      rig.group.visible = true;
      rig.group.position.set(beast.x, beast.y, beast.z);
      rig.group.rotation.y = beast.heading;
      const emergeScale = beast.state === 'emerging' ? 0.55 + beast.emergeProgress * 0.45 : 1.0;
      rig.group.scale.setScalar(beast.scale * emergeScale);

      // Articulated gait / wing flap / ghostly hover / emerging rise + real duel body telegraphs
      const speedNorm = Math.min(1.6, Math.hypot(beast.vx, beast.vz) / Math.max(1, beast.speed));
      rig.bodyGroup.position.z =
        beast.state === 'windup'
          ? -0.34
          : beast.state === 'lunge'
            ? 0.42
            : beast.state === 'stagger'
              ? -0.28
              : 0;
      rig.bodyGroup.rotation.z =
        beast.state === 'stagger'
          ? Math.sin(t * 26 + beast.id) * 0.24
          : beast.state === 'circle'
            ? beast.flankDir * 0.14
            : 0;
      rig.bodyGroup.rotation.x =
        beast.state === 'windup'
          ? -0.18
          : beast.state === 'lunge'
            ? 0.16
            : beast.state === 'stagger'
              ? -0.22
              : 0;

      if (beast.kind === 'eagle') {
        const hoverY = 1.65 + Math.sin(beast.animPhase * 1.4) * 0.32;
        rig.bodyGroup.position.y =
          beast.state === 'lunge' ? hoverY - 0.72 : beast.state === 'stagger' ? hoverY - 0.35 : hoverY;
        const flap = Math.sin(beast.animPhase * 2.8) * (beast.state === 'windup' ? 0.68 : 0.42);
        if (rig.wings[0]) rig.wings[0].rotation.z = flap;
        if (rig.wings[1]) rig.wings[1].rotation.z = -flap;
      } else if (beast.kind === 'wraith' || beast.kind === 'soul_elder') {
        const floatBob = Math.sin(beast.animPhase * 2.1 + beast.id) * 0.24;
        rig.bodyGroup.position.y = beast.state === 'emerging' ? 0 : 0.22 + floatBob;
        const armWave = Math.sin(beast.animPhase * 2.5) * 0.32;
        for (let l = 0; l < rig.limbs.length; l++) {
          const sign = l % 2 === 0 ? 1 : -1;
          rig.limbs[l].rotation.x =
            beast.state === 'windup'
              ? -0.95
              : beast.state === 'stagger'
                ? 0.55
                : armWave * sign - 0.25;
        }
        if (rig.accentObj) {
          rig.accentObj.rotation.z = t * (beast.state === 'windup' ? 5.6 : beast.state === 'stagger' ? 0.5 : 2.1);
          rig.accentObj.rotation.y = t * 1.4;
        }
      } else {
        const stride = Math.sin(beast.animPhase * 2.2) * 0.62 * Math.max(0.12, speedNorm);
        for (let l = 0; l < rig.limbs.length; l++) {
          const sign = l % 2 === 0 ? 1 : -1;
          rig.limbs[l].rotation.x = beast.state === 'stagger' ? -0.32 * sign : stride * sign;
        }
        rig.bodyGroup.position.y =
          beast.state === 'windup'
            ? 0.14 + Math.sin(t * 28) * 0.07
            : beast.state === 'stagger'
              ? 0.04
              : Math.abs(Math.cos(beast.animPhase * 2.2)) * 0.08 * speedNorm;
        if (beast.kind === 'guardian' && rig.accentObj) {
          rig.accentObj.rotation.z = t * (beast.state === 'windup' ? 4.6 : beast.state === 'stagger' ? 0.4 : 1.5);
        } else if (beast.kind === 'wolf' && rig.accentObj) {
          rig.accentObj.rotation.y = Math.sin(beast.animPhase * 2.6) * 0.35;
        }
      }

      if (rig.miniBossGroup) {
        rig.miniBossGroup.visible = Boolean(beast.isMiniBoss);
        if (beast.isMiniBoss) {
          rig.miniBossGroup.rotation.y = t * 1.45;
          rig.miniBossGroup.position.y =
            (beast.kind === 'eagle' ? 2.55 : beast.kind === 'boar' ? 1.82 : 1.72) +
            Math.sin(t * 3.1 + beast.id) * 0.08;
        }
      }
      if (rig.miniBossAuraRing && rig.miniBossAuraMat) {
        rig.miniBossAuraRing.visible = Boolean(beast.isMiniBoss);
        if (beast.isMiniBoss) {
          rig.miniBossAuraMat.color.setHex(beast.auraColorHex ?? 0x38bdf8);
          rig.miniBossAuraMat.opacity =
            beast.state === 'windup' ? 0.92 : 0.56 + Math.sin(t * 4.2 + beast.id) * 0.16;
          const auraPulse = 1 + Math.sin(t * 3.4 + beast.id) * 0.08;
          rig.miniBossAuraRing.scale.setScalar(auraPulse);
          rig.miniBossAuraRing.rotation.z = t * 0.9;
        }
      }
      rig.hpFillMat.color.setHex(beast.isMiniBoss ? 0xf2c14e : rig.defaultHpFillColor);

      // Hit-flash white emissive, posture-break gold stagger, or clear crimson/violet attack windup telegraph
      if (beast.hitFlash > 0) {
        rig.primaryMat.emissive.setHex(0xffffff);
        rig.primaryMat.emissiveIntensity = Math.min(1.4, beast.hitFlash * 5.5);
      } else if (beast.state === 'stagger') {
        rig.primaryMat.emissive.setHex(0xfacc15);
        rig.primaryMat.emissiveIntensity = 0.65 + Math.sin(t * 18) * 0.28;
      } else if (beast.state === 'emerging') {
        rig.primaryMat.emissive.setHex(beast.kind === 'soul_elder' ? 0xd946ef : 0x22e8a8);
        rig.primaryMat.emissiveIntensity = 0.75 + Math.sin(t * 22) * 0.35;
      } else if (beast.state === 'windup') {
        rig.primaryMat.emissive.setHex(
          beast.faction === 'ghost_clan'
            ? 0x3ef5b8
            : beast.kind === 'guardian'
              ? 0xc084fc
              : beast.isMiniBoss
                ? 0x38bdf8
                : 0xff3b2f,
        );
        rig.primaryMat.emissiveIntensity = 0.85 + Math.sin(t * 28) * 0.42;
      } else if (beast.isMiniBoss) {
        rig.primaryMat.emissive.setHex(beast.auraColorHex ?? 0x38bdf8);
        rig.primaryMat.emissiveIntensity = 0.14 + Math.sin(t * 2.6 + beast.id) * 0.05;
      } else {
        rig.primaryMat.emissive.setHex(0x000000);
        rig.primaryMat.emissiveIntensity = 0;
      }
      rig.glowMat.emissiveIntensity =
        beast.state === 'windup' || beast.state === 'emerging' || beast.state === 'stagger'
          ? 3.0
          : beast.isMiniBoss
            ? 2.2
            : 1.6;

      // Overhead billboarded HP bar when damaged or actively aggroed (or nearby mini-boss)
      const showHp = beast.hp < beast.maxHp || beast.state !== 'patrol' || Boolean(beast.isMiniBoss);
      rig.hpBarGroup.visible = showHp;
      if (showHp) {
        rig.hpBarGroup.lookAt(this.camera.position);
        const frac = Math.max(0.02, Math.min(1, beast.hp / Math.max(1, beast.maxHp)));
        rig.hpFillMesh.scale.x = frac;
      }
    }

    // 4b-ii. Sync & Animate Cracked Subterranean Ghost Clan Earth Fissures
    for (let i = 0; i < MAX_FISSURES; i++) {
      const fRig = this.groundFissurePool[i];
      const f = fissures[i];
      if (!f) {
        fRig.group.visible = false;
        continue;
      }
      fRig.group.visible = true;
      const u = Math.max(0, Math.min(1, f.age / Math.max(0.1, f.life)));
      const openFactor = u < 0.25 ? u / 0.25 : u > 0.75 ? (1 - u) / 0.25 : 1;
      const rad = Math.max(0.25, f.radius * openFactor);
      fRig.group.position.set(f.x, f.y + 0.04, f.z);
      fRig.outerRing.scale.setScalar(rad);
      fRig.outerRing.rotation.z = t * (f.isBoss ? 2.8 : 1.9);
      fRig.innerDisc.scale.setScalar(rad * 0.96);
      fRig.vortexCone.scale.set(rad * 0.82, 0.4 + openFactor * (f.isBoss ? 1.55 : 1.05), rad * 0.82);
      fRig.vortexCone.rotation.y = -t * 3.2;
      fRig.ringMat.color.setHex(f.colorHex);
      fRig.ringMat.opacity = 0.85 * openFactor;
      fRig.discMat.opacity = 0.88 * openFactor;
      fRig.vortexMat.color.setHex(f.isBoss ? 0xe879f9 : 0x3ef5b8);
      fRig.vortexMat.opacity = 0.45 * openFactor;
    }

    // 4c. Sync & Animate Pooled Magical Spell Projectiles
    for (let i = 0; i < MAX_PROJECTILES; i++) {
      const slot = this.projectilePool[i];
      const p = projectiles[i];
      if (!p) {
        slot.group.visible = false;
        continue;
      }
      slot.group.visible = true;
      slot.group.position.set(p.x, p.y, p.z);
      if (p.style === 'bullet') {
        slot.group.scale.set(p.radius * 0.72, p.radius * 0.72, p.radius * 3.8);
        slot.group.rotation.set(0, Math.atan2(p.vx, p.vz), 0);
        slot.coreMat.color.setHex(0xfff3c4);
        slot.haloMat.color.setHex(p.colorHex);
      } else {
        const styleScale = p.style === 'lotus' ? 2.85 : p.style === 'soul_chain' ? 2.3 : 2.1;
        slot.group.scale.setScalar(p.radius * styleScale);
        slot.group.rotation.set(t * 7.5 + p.id, t * 9.4, p.style === 'lotus' ? t * 6.0 : 0);
        slot.coreMat.color.setHex(p.colorHex);
        slot.haloMat.color.setHex(
          p.style === 'lotus' ? 0xffe48f : p.style === 'soul_chain' ? 0x3ef5b8 : p.fromPlayer ? 0xffffff : p.colorHex,
        );
      }
    }

    // 4d. Sync & Animate Expanding Arcane Shockwave Rings
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      const slot = this.shockwavePool[i];
      const sw = shockwaves[i];
      if (!sw) {
        slot.group.visible = false;
        continue;
      }
      slot.group.visible = true;
      const u = Math.max(0, Math.min(1, sw.age / Math.max(0.05, sw.life)));
      const fade = 1 - u;
      slot.group.position.set(sw.x, sw.y + 0.35, sw.z);
      slot.group.scale.set(Math.max(0.2, sw.radius), 1, Math.max(0.2, sw.radius));
      slot.ringMat.color.setHex(sw.colorHex);
      slot.ringMat.opacity = fade * 0.92;
      slot.discMat.color.setHex(sw.colorHex);
      slot.discMat.opacity = fade * 0.38;
    }

    this.elementalBursts?.update(dt);

    // 5. Animate all 12 Summit Trial Shrines (highlighting the next target peak with a towering golden sky-beam!)
    for (let i = 0; i < this.landmarkVisuals.length; i++) {
      const lv = this.landmarkVisuals[i];
      const visited = visitedLandmarkIds.has(lv.id);
      const isNext = lv.id === nextLandmarkId;
      lv.crystal.rotation.y = t * (visited ? 0.7 : isNext ? 2.5 : 1.6) + i;
      lv.crystal.position.y = 5.85 + Math.sin(t * 2.2 + i) * 0.25;
      lv.ring.rotation.z = -t * (isNext ? 2.2 : 1.3);
      const beamMat = lv.beam.material as THREE.MeshBasicMaterial;
      if (visited) {
        beamMat.opacity = 0.05;
        lv.beam.scale.set(1, 0.7, 1);
      } else if (isNext) {
        beamMat.opacity = 0.34 + Math.sin(t * 3.2) * 0.06;
        lv.beam.scale.set(1.6, 2.2, 1.6);
      } else {
        beamMat.opacity = 0.16 + Math.sin(t * 2.2 + i) * 0.04;
        lv.beam.scale.set(1, 1.15, 1);
      }
    }

    // 6. Animate Formation Props (Totems, Portals, Boosts)
    for (let i = 0; i < this.animatedTotems.length; i++) {
      const tm = this.animatedTotems[i];
      tm.core.rotation.y = t * 1.8 + i;
      tm.core.position.y = tm.baseY + Math.sin(t * 2.8 + i) * 0.1;
      tm.ring.rotation.z = -t * 1.5;
    }
    const portalLightLerp = 1 - Math.exp(-5.5 * dt);
    // Keep dynamic Three.js PointLights active on the 6 nearest portals so 28+ colossal portals
    // across the expanded 720m continent stay 60fps without exceeding WebGL uniform limits!
    const nearestPortalIndices = new Set<number>();
    if (this.animatedPortals.length <= 6) {
      for (let i = 0; i < this.animatedPortals.length; i++) nearestPortalIndices.add(i);
    } else {
      const ranked: Array<{ idx: number; d2: number }> = [];
      for (let i = 0; i < this.animatedPortals.length; i++) {
        const root = this.animatedPortals[i].root;
        const dx = snake.head.x - (root ? root.position.x : 0);
        const dz = snake.head.z - (root ? root.position.z : 0);
        ranked.push({ idx: i, d2: dx * dx + dz * dz });
      }
      ranked.sort((a, b) => a.d2 - b.d2);
      for (let k = 0; k < Math.min(6, ranked.length); k++) {
        nearestPortalIndices.add(ranked[k].idx);
      }
    }

    const pixelRatio = this.renderer.getPixelRatio();
    for (let i = 0; i < this.animatedPortals.length; i++) {
      const pt = this.animatedPortals[i];
      const act =
        this.portalActivations.get(pt.portalId) ??
        computePortalActivationSnapshot(createInitialPortalActivation(pt.portalId), 1);

      const sway = Math.sin(t * 0.9 + i) * 0.24 * (0.15 + act.vortexAperture * 0.85);
      const lightState = computePortalClimateLightState(this.weather, t, i, this.lightningFlash);
      _color.setHex(lightState.colorHex).lerp(_levelTintColor.setHex(lightState.pulseTintHex), lightState.wave01 * 0.45);

      // Update custom GLSL Dimensional Vortex & Ancient Seal shader uniforms
      if (pt.vortexMat) {
        pt.vortexMat.uniforms.uTime.value = t + i * 1.37;
        pt.vortexMat.uniforms.uOpenProgress.value = act.openProgress;
        pt.vortexMat.uniforms.uVortexAperture.value = act.vortexAperture;
        pt.vortexMat.uniforms.uShockwave.value = act.shockwaveFlash;
        pt.vortexMat.uniforms.uUnlocked.value = act.unlocked ? 1.0 : 0.0;
      }

      // Update GPU 3D Particle Vortex shader uniforms
      if (pt.particleMat) {
        pt.particleMat.uniforms.uTime.value = t + i * 0.91;
        pt.particleMat.uniforms.uOpenProgress.value = act.openProgress;
        pt.particleMat.uniforms.uShockwave.value = act.shockwaveFlash;
        pt.particleMat.uniforms.uPixelRatio.value = pixelRatio;
      }

      // Animate expanding 3D ignition shockwave ring
      if (pt.shockwaveRing && pt.shockwaveRing.material instanceof THREE.MeshBasicMaterial) {
        if (act.shockwaveFlash > 0.02) {
          pt.shockwaveRing.visible = true;
          const expandT = Math.max(0, Math.min(1, (act.openProgress - 0.38) / 0.58));
          const ringScale = 0.28 + expandT * 2.35;
          pt.shockwaveRing.scale.setScalar(ringScale);
          pt.shockwaveRing.rotation.z = t * 2.6;
          pt.shockwaveRing.material.opacity = act.shockwaveFlash * 0.86;
        } else {
          pt.shockwaveRing.visible = false;
        }
      }

      // Modulate emissive rune brightness from dormant seal to blazing ignition
      if (pt.ringMat) {
        pt.ringMat.emissiveIntensity = act.emissiveIntensity;
      }
      if (pt.innerRingMat) {
        pt.innerRingMat.emissiveIntensity = act.emissiveIntensity * 0.82;
      }

      // Orient the portal archway smoothly toward the approaching serpent
      if (pt.root) {
        const pdx = snake.head.x - pt.root.position.x;
        const pdz = snake.head.z - pt.root.position.z;
        if (pdx * pdx + pdz * pdz < 110 * 110 && pdx * pdx + pdz * pdz > 0.25) {
          const faceYaw = Math.atan2(pdx, pdz);
          const diffYaw = ((faceYaw - pt.root.rotation.y + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
          pt.root.rotation.y += diffYaw * (1 - Math.exp(-4.2 * dt));
        }
      }

      if (pt.climateLight) {
        if (nearestPortalIndices.has(i)) {
          pt.climateLight.visible = true;
          pt.climateLight.color.lerp(_color, portalLightLerp);
          const activationLightMul = 0.14 + act.vortexAperture * 0.86 + act.shockwaveFlash * 0.85;
          pt.climateLight.intensity = lightState.intensity * activationLightMul;
          pt.climateLight.distance = lightState.distance * (0.55 + act.vortexAperture * 0.45);
          pt.climateLight.position.y = 1.18 + Math.sin(t * 2.2 + i) * 0.04;
        } else {
          pt.climateLight.intensity = 0;
          pt.climateLight.visible = false;
        }
      }
      if (pt.climateCore && pt.climateCore.material instanceof THREE.MeshBasicMaterial) {
        pt.climateCore.material.color.lerp(_color, portalLightLerp);
        pt.climateCore.material.opacity =
          (0.06 + act.vortexAperture * 0.26 + act.shockwaveFlash * 0.45) +
          lightState.wave01 * 0.24 * act.vortexAperture;
        pt.climateCore.rotation.y = sway * 0.85;
        pt.climateCore.scale.setScalar(0.86 + act.vortexAperture * 0.14 + act.shockwaveFlash * 0.28);
      }

      // Accumulate smooth spin so velocity surges seamlessly during awakening/ignition without phase pops
      pt.spinAngle += dt * 0.65 * act.ringSpinSpeed;
      pt.innerSpinAngle -= dt * 1.45 * act.ringSpinSpeed;
      pt.orbitAngle += dt * 1.25 * Math.max(0.2, act.ringSpinSpeed);

      pt.halo.rotation.y = sway;
      pt.halo.rotation.z = pt.spinAngle + i;
      if (pt.innerWheel) {
        pt.innerWheel.rotation.y = sway;
        pt.innerWheel.rotation.z = pt.innerSpinAngle - i;
      }
      if (pt.orbitGroup) {
        const orbitScale = Math.max(0.001, act.vortexAperture);
        pt.orbitGroup.visible = act.vortexAperture > 0.04;
        pt.orbitGroup.scale.setScalar(orbitScale);
        pt.orbitGroup.rotation.y = sway;
        const spin = pt.orbitAngle + i * 0.8;
        pt.orbitGroup.rotation.z = spin;
        for (let c = 0; c < pt.orbitGroup.children.length; c++) {
          pt.orbitGroup.children[c].rotation.z = -spin;
        }
      }
      if (pt.skyBeam) {
        const beamPulse = (0.52 + act.skyBeamFactor * 0.56) * (0.9 + Math.sin(t * 2.8 + i) * 0.12);
        const beamHeightScale = Math.max(0.12, act.skyBeamFactor);
        pt.skyBeam.scale.set(beamPulse, beamHeightScale, beamPulse);
        if (pt.skyBeam instanceof THREE.Mesh && pt.skyBeam.material instanceof THREE.MeshBasicMaterial) {
          pt.skyBeam.material.color.lerp(_color, portalLightLerp * 0.65);
          pt.skyBeam.material.opacity = (0.04 + act.skyBeamFactor * 0.24) + lightState.wave01 * 0.1 * act.vortexAperture;
        }
      }
      const shardLift = 0.22 * act.vortexAperture + act.shockwaveFlash * 0.28;
      pt.s1.position.y = 1.98 + shardLift + Math.sin(t * 3.2 + i) * (0.04 + act.vortexAperture * 0.12);
      pt.s2.position.y = 1.98 + shardLift + Math.cos(t * 3.2 + i) * (0.04 + act.vortexAperture * 0.12);
      if (pt.screen && pt.screen instanceof THREE.Mesh && pt.screen.material instanceof THREE.MeshBasicMaterial) {
        pt.screen.visible = act.screenOpacity > 0.02;
        pt.screen.material.opacity = act.screenOpacity * 0.94;
        pt.screen.rotation.y = sway * 0.85;
        pt.screen.position.y = 1.18 + Math.sin(t * 2.2 + i) * 0.035;
      }
      if (pt.crest) {
        pt.crest.visible = act.screenOpacity > 0.05;
        pt.crest.rotation.y = sway * 0.85;
        pt.crest.position.y = 1.74 + Math.sin(t * 2.2 + i) * 0.035;
      }
    }
    for (let i = 0; i < this.animatedBoosts.length; i++) {
      const bs = this.animatedBoosts[i];
      bs.core.rotation.y = t * 2.4 + i;
      bs.ring.scale.setScalar(0.92 + Math.sin(t * 4.5 + i) * 0.08);
    }

    // 6b. Animate Periodic Sovereign "Global Ranking" Portal (emergence, rotation, golden PointLight, stele timer)
    this.updateGlobalRankingPortalVisual(globalRankingPortal, dt, t, snake.head.x, snake.head.z);

    // 6c. Animate Spectral Soul Echo Arena Coliseum & Ghost Serpent
    this.updateSoulEchoArenaVisual(soulEchoArena, dt, t);

    // 7. Animate Alpine Lakes & Floating Snow / Fireflies (wrapping smoothly around the player)
    for (const wm of this.waterMeshes) {
      wm.position.y = WATER_LEVEL + Math.sin(t * 1.3) * 0.06;
    }
    if (this.ambientMotes && this.ambientMotePositions) {
      const posAttr = this.ambientMotes.geometry.attributes.position as THREE.BufferAttribute;
      const isJungle = this.biome === 'jungle';
      const wrapR = 72;
      for (let i = 0; i < this.ambientMotePositions.length / 3; i++) {
        const ix = i * 3;
        if (isJungle) {
          this.ambientMotePositions[ix] += Math.sin(t * 0.6 + i) * dt * 0.4;
          this.ambientMotePositions[ix + 1] += Math.cos(t * 0.8 + i * 0.7) * dt * 0.25;
        } else {
          this.ambientMotePositions[ix] += Math.sin(t * 0.4 + i) * dt * 0.75;
          this.ambientMotePositions[ix + 1] -= dt * 1.35;
        }
        // Keep ambient motes wrapped around player across the massive 480-unit continent
        const dx = this.ambientMotePositions[ix] - snake.head.x;
        const dz = this.ambientMotePositions[ix + 2] - snake.head.z;
        if (dx > wrapR) this.ambientMotePositions[ix] -= wrapR * 2;
        else if (dx < -wrapR) this.ambientMotePositions[ix] += wrapR * 2;
        if (dz > wrapR) this.ambientMotePositions[ix + 2] -= wrapR * 2;
        else if (dz < -wrapR) this.ambientMotePositions[ix + 2] += wrapR * 2;

        const groundY = terrainHeightAt(
          this.ambientMotePositions[ix],
          this.ambientMotePositions[ix + 2],
          this.biome,
        );
        if (this.ambientMotePositions[ix + 1] < groundY + 0.5 || this.ambientMotePositions[ix + 1] > groundY + 32) {
          this.ambientMotePositions[ix + 1] = groundY + (isJungle ? 3 + (i % 14) : 24);
        }
      }
      posAttr.needsUpdate = true;
    }

    // 8. Update Pooled Burst Particles
    let anyActive = false;
    for (let i = 0; i < MAX_BURST_PARTICLES; i++) {
      const p = this.burstParticles[i];
      if (!p.active) continue;
      anyActive = true;
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        _mat4.makeScale(0, 0, 0);
        this.burstInstanced.setMatrixAt(i, _mat4);
        continue;
      }
      p.vel.y -= 10.5 * dt;
      p.pos.addScaledVector(p.vel, dt);
      const s = p.scale * (1 - p.age / p.life);
      _euler.set(p.age * 7, p.age * 5, 0);
      _quat.setFromEuler(_euler);
      _scale.setScalar(Math.max(0.001, s));
      _mat4.compose(p.pos, _quat, _scale);
      this.burstInstanced.setMatrixAt(i, _mat4);
      this.burstInstanced.setColorAt(i, p.color);
    }
    if (anyActive) {
      this.burstInstanced.instanceMatrix.needsUpdate = true;
      if (this.burstInstanced.instanceColor) {
        this.burstInstanced.instanceColor.needsUpdate = true;
      }
    }

    // 8b. Update Soul Clan Skill 3D Vortex Particles & Celebratory Evolution Explosion
    this.updateSoulSkillEffect(dt);
    this.updateEvolutionExplosion(dt);

    // 9. Photo Mode Free-Roaming Camera OR Smooth Terrain-Aware GTA / Ant Camera + CSM Update
    const photo = this.photoModeState?.active ? this.photoModeState : null;
    if (!this.xrActive) {
      if (photo) {
        this.applyPhotoModeCameraPose(photo);
      } else {
        this.updateCamera(dt, snake, gameMode, cameraMode);
      }
    }

    // 10. Procedural Mountain Weather (mist/fog billows, slanted light rain, splashes, atmospheric damping)
    const weatherFocusX = photo
      ? photo.pos.x
      : gameMode === 'playing' || gameMode === 'paused'
        ? snake.head.x
        : this.currentLookAt.x;
    const weatherFocusY = photo
      ? photo.pos.y
      : gameMode === 'playing' || gameMode === 'paused'
        ? snake.head.y
        : this.currentLookAt.y;
    const weatherFocusZ = photo
      ? photo.pos.z
      : gameMode === 'playing' || gameMode === 'paused'
        ? snake.head.z
        : this.currentLookAt.z;
    this.updateWeather(dt, weatherFocusX, weatherFocusY, weatherFocusZ);

    if (this.csm) {
      this.camera.updateMatrixWorld();
      if (Math.abs(this.camera.fov - this.lastCsmFov) > 0.25) {
        this.lastCsmFov = this.camera.fov;
        this.csm.updateFrustums();
      }
      this.csm.update();
    }
  }

  private ensurePhotoRenderTarget(): THREE.WebGLRenderTarget {
    this.renderer.getDrawingBufferSize(this.frostSizeScratch);
    const w = Math.max(1, Math.floor(this.frostSizeScratch.x));
    const h = Math.max(1, Math.floor(this.frostSizeScratch.y));
    if (!this.photoRenderTarget || this.photoTargetSize.x !== w || this.photoTargetSize.y !== h) {
      this.photoRenderTarget?.dispose();
      const supportsHalfFloat =
        this.renderer.capabilities.isWebGL2 &&
        (this.renderer.extensions.has('EXT_color_buffer_half_float') ||
          this.renderer.extensions.has('EXT_color_buffer_float'));
      const rt = new THREE.WebGLRenderTarget(w, h, {
        type: supportsHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: true,
      });
      const depthTex = new THREE.DepthTexture(w, h);
      depthTex.type = THREE.UnsignedIntType;
      rt.depthTexture = depthTex;
      this.photoRenderTarget = rt;
      this.photoTargetSize.set(w, h);
      if (this.photoPostMat) {
        (this.photoPostMat.uniforms.uTexelSize.value as THREE.Vector2).set(1 / w, 1 / h);
      }
    }
    return this.photoRenderTarget;
  }

  private applyPhotoModeCameraPose(photo: PhotoModeState): void {
    this.cameraShake.revertFromCamera(this.camera);
    this.camera.position.set(photo.pos.x, photo.pos.y, photo.pos.z);
    this.camera.rotation.set(photo.pitch, photo.yaw, photo.roll, 'YXZ');
    if (Math.abs(this.camera.fov - photo.fov) > 0.05) {
      this.camera.fov = photo.fov;
      this.camera.updateProjectionMatrix();
    }
    const cosPitch = Math.cos(photo.pitch);
    const fx = -Math.sin(photo.yaw) * cosPitch;
    const fy = Math.sin(photo.pitch);
    const fz = -Math.cos(photo.yaw) * cosPitch;
    this.currentLookAt.set(
      photo.pos.x + fx * 18,
      photo.pos.y + fy * 18,
      photo.pos.z + fz * 18,
    );
    this.camera.updateMatrixWorld();
  }

  public setPhotoModeState(state: PhotoModeState | null): void {
    this.photoModeState = state && state.active ? state : null;
    if (!this.photoPostMat) return;
    if (!this.photoModeState) {
      this.photoPostMat.uniforms.uDofEnabled.value = 0;
      this.photoPostMat.uniforms.uMaxBlurPx.value = 0;
      return;
    }

    const dof = computeDofShaderParams(this.photoModeState);
    const filt = computeFilterShaderParams(this.photoModeState);
    const u = this.photoPostMat.uniforms;
    u.uNear.value = this.camera.near;
    u.uFar.value = this.camera.far;
    u.uDofEnabled.value = dof.enabled ? 1.0 : 0.0;
    u.uFocusDist.value = dof.focusDistance;
    u.uFocalRange.value = dof.focalRange;
    u.uMaxBlurPx.value = dof.maxBlurPx;
    (u.uTintRgb.value as THREE.Vector3).set(filt.tintRgb[0], filt.tintRgb[1], filt.tintRgb[2]);
    u.uTintStrength.value = filt.tintStrength;
    u.uContrast.value = filt.contrast;
    u.uSaturation.value = filt.saturation;
    u.uWarmth.value = filt.warmth;
    (u.uShadowsTint.value as THREE.Vector3).set(
      filt.shadowsTintRgb[0],
      filt.shadowsTintRgb[1],
      filt.shadowsTintRgb[2],
    );
    (u.uHighlightsTint.value as THREE.Vector3).set(
      filt.highlightsTintRgb[0],
      filt.highlightsTintRgb[1],
      filt.highlightsTintRgb[2],
    );
    u.uExposure.value = filt.exposure;
    u.uVignette.value = filt.vignette;
    u.uGrain.value = filt.grain;
    u.uLetterbox.value = filt.letterbox;
  }

  public getCurrentCameraPose(): {
    pos: { x: number; y: number; z: number };
    lookAt: { x: number; y: number; z: number };
    fov: number;
  } {
    return {
      pos: {
        x: this.camera.position.x,
        y: this.camera.position.y,
        z: this.camera.position.z,
      },
      lookAt: {
        x: this.currentLookAt.x,
        y: this.currentLookAt.y,
        z: this.currentLookAt.z,
      },
      fov: this.camera.fov,
    };
  }

  /**
   * Raycasts against terrain, cultivator, shrines, beasts, and props to return exact
   * focus distance in meters when the user clicks in Photo Mode.
   */
  public pickPhotoFocusDistance(clientX: number, clientY: number): number | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.pointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObjects(
      [
        this.snakeGroup,
        this.beastsGroup,
        this.landmarksGroup,
        this.propsGroup,
        this.collectiblesGroup,
        this.bouldersGroup,
        this.envGroup,
      ],
      true,
    );
    if (hits.length === 0) return null;
    return Number(Math.max(1.5, Math.min(140, hits[0].distance)).toFixed(2));
  }

  /**
   * Synchronously renders the current Photo Mode frame (including DOF + Filters) and
   * captures a crisp PNG data URL with an optional cultivation telemetry stamp.
   */
  public capturePhotoDataUrl(
    stamp?: { titleLine: string; detailLine: string } | null,
    letterbox = false,
  ): string | null {
    try {
      this.renderFrame();
      const srcCanvas = this.renderer.domElement;
      if (!srcCanvas || srcCanvas.width === 0 || srcCanvas.height === 0) return null;
      const maxW = 1920;
      const scale = srcCanvas.width > maxW ? maxW / srcCanvas.width : 1;
      const outW = Math.max(320, Math.round(srcCanvas.width * scale));
      const outH = Math.max(240, Math.round(srcCanvas.height * scale));
      const snap = document.createElement('canvas');
      snap.width = outW;
      snap.height = outH;
      const ctx = snap.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(srcCanvas, 0, 0, outW, outH);

      if (stamp) {
        const bottomInset = letterbox ? Math.round(outH * 0.115) : 0;
        const textBottom = outH - bottomInset - Math.round(outH * 0.032);
        const leftPad = Math.round(outW * 0.028);
        const scrimGrad = ctx.createLinearGradient(0, textBottom - 64, 0, outH - bottomInset);
        scrimGrad.addColorStop(0, 'rgba(6, 10, 16, 0)');
        scrimGrad.addColorStop(1, 'rgba(6, 10, 16, 0.56)');
        ctx.fillStyle = scrimGrad;
        ctx.fillRect(0, textBottom - 64, outW, 64 + Math.round(outH * 0.032));

        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        ctx.fillStyle = 'rgba(242, 193, 78, 0.94)';
        ctx.font = `700 ${Math.max(12, Math.round(outW * 0.012))}px 'Cinzel', Georgia, serif`;
        ctx.fillText(stamp.titleLine, leftPad, textBottom - Math.round(outW * 0.015));

        ctx.fillStyle = 'rgba(241, 245, 249, 0.88)';
        ctx.font = `600 ${Math.max(10, Math.round(outW * 0.0092))}px 'Plus Jakarta Sans', sans-serif`;
        ctx.fillText(stamp.detailLine, leftPad, textBottom);
      }

      return snap.toDataURL('image/png');
    } catch {
      return null;
    }
  }

  private updateCamera(
    dt: number,
    snake: RenderSnakeState,
    gameMode: GameMode,
    cameraMode: CameraMode,
  ): void {
    // Revert the previous frame's camera shake transform offset so damped tracking never drifts
    this.cameraShake.revertFromCamera(this.camera);

    let targetFov = 54;
    let dampLambda = 5.2;

    if (gameMode === 'title') {
      // Sweeping scenic flyover across the snow-capped mountains & valleys!
      this.titleOrbitAngle += dt * 0.085;
      const radius = 64;
      const cx = Math.sin(this.titleOrbitAngle) * radius;
      const cz = Math.cos(this.titleOrbitAngle) * radius - 14;
      const groundAtCam = terrainHeightAt(cx, cz, this.biome);
      this.cameraTargetPos.set(cx, Math.max(groundAtCam + 12, 28 + Math.sin(this.titleOrbitAngle * 0.8) * 5), cz);
      this.cameraLookAt.set(0, 12, -24);
      targetFov = 52;
      dampLambda = 2.2;
    } else if (gameMode === 'ascended' || gameMode === 'evolving') {
      // Triumphant 360° showcase orbit around your newly evolved form atop the mountain!
      this.titleOrbitAngle += dt * 0.42;
      const orbitR = gameMode === 'ascended' ? 6.2 : 7.4;
      const cx = snake.head.x + Math.sin(this.titleOrbitAngle) * orbitR;
      const cz = snake.head.z + Math.cos(this.titleOrbitAngle) * orbitR;
      const groundAtCam = terrainHeightAt(cx, cz, this.biome);
      this.cameraTargetPos.set(cx, Math.max(groundAtCam + 1.8, snake.head.y + 2.8), cz);
      this.cameraLookAt.set(snake.head.x, snake.head.y + 1.5, snake.head.z);
      targetFov = 48;
      dampLambda = 3.8;
    } else if (gameMode === 'builder') {
      const horiz = Math.cos(this.builderPitch) * this.builderDist;
      const cx = this.builderFocus.x + Math.sin(this.builderYaw) * horiz;
      const cy = this.builderFocus.y + Math.sin(this.builderPitch) * this.builderDist;
      const cz = this.builderFocus.z + Math.cos(this.builderYaw) * horiz;
      const minGround = terrainHeightAt(cx, cz, this.biome) + 6;
      this.cameraTargetPos.set(cx, Math.max(cy, minGround), cz);
      this.cameraLookAt.copy(this.builderFocus);
      targetFov = 48;
      dampLambda = 5.5;
    } else {
      // Smooth heading follow with shortest-arc wrapping (tighter lock in FPV!)
      const angleDiff =
        ((snake.head.heading - this.smoothHeading + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      const headingLambda = cameraMode === 'fpv' ? 14.5 : 6.0;
      this.smoothHeading += angleDiff * (1 - Math.exp(-headingLambda * dt));

      const dirX = Math.sin(this.smoothHeading);
      const dirZ = Math.cos(this.smoothHeading);

      if (cameraMode === 'fpv') {
        // FIRST-PERSON VIEW (FPV): directly through the serpent/human's eyes!
        const fpv = computeFpvCameraPose(
          this.activeEvolutionLevel,
          snake.speedRatio,
          snake.boostActive,
          this.elapsed,
          snake.steerRateNorm ?? 0,
        );
        const camX = snake.head.x + dirX * fpv.forwardOffset;
        const camZ = snake.head.z + dirZ * fpv.forwardOffset;
        const camY = snake.head.y + fpv.eyeHeight + fpv.headBobY;

        const lookX = camX + dirX * fpv.lookAheadDist;
        const lookZ = camZ + dirZ * fpv.lookAheadDist;
        const lookGround = terrainHeightAt(lookX, lookZ, this.biome);
        // Pitch naturally along mountain slopes while keeping horizon wide and commanding
        const slopeFollowY = lookGround + fpv.eyeHeight * 0.85;
        const lookY = THREE.MathUtils.lerp(camY - 0.15, slopeFollowY, 0.58);

        this.cameraTargetPos.set(camX, camY, camZ);
        this.cameraLookAt.set(lookX, lookY, lookZ);
        this.fpvBankRoll = THREE.MathUtils.damp(this.fpvBankRoll, fpv.bankRollRad, 8.5, dt);
        targetFov = fpv.fovDeg;
        dampLambda = 16.5;
      } else {
        this.fpvBankRoll = THREE.MathUtils.damp(this.fpvBankRoll, 0, 10, dt);
        if (cameraMode === 'ant') {
          // ANT VIEW: low-to-the-ground wide GTA chase hugging the mountainside so peaks & pines tower overhead!
          const backDist = 5.6;
          const camX = snake.head.x - dirX * backDist;
          const camZ = snake.head.z - dirZ * backDist;
          const groundBehind = terrainHeightAt(camX, camZ, this.biome);
          const camY = Math.max(snake.head.y + 2.15, groundBehind + 1.65);

          const lookAheadDist = 9.0;
          const lookX = snake.head.x + dirX * lookAheadDist;
          const lookZ = snake.head.z + dirZ * lookAheadDist;
          const lookGround = terrainHeightAt(lookX, lookZ, this.biome);
          const lookY = Math.max(snake.head.y + 1.45, lookGround + 1.35);

          this.cameraTargetPos.set(camX, camY, camZ);
          this.cameraLookAt.set(lookX, lookY, lookZ);
          targetFov = snake.boostActive ? 65 : 60;
          dampLambda = 6.2;
        } else if (cameraMode === 'chase') {
          // GTA MOUNTAIN CHASE: commanding cinematic 3rd-person view over slopes & valleys
          const backDist = 11.8;
          const camX = snake.head.x - dirX * backDist;
          const camZ = snake.head.z - dirZ * backDist;
          const groundBehind = terrainHeightAt(camX, camZ, this.biome);
          const camY = Math.max(snake.head.y + 5.4, groundBehind + 2.6);

          const lookAheadDist = 8.5;
          const lookX = snake.head.x + dirX * lookAheadDist;
          const lookZ = snake.head.z + dirZ * lookAheadDist;
          const lookGround = terrainHeightAt(lookX, lookZ, this.biome);
          const lookY = Math.max(snake.head.y + 1.2, lookGround + 0.8);

          this.cameraTargetPos.set(camX, camY, camZ);
          this.cameraLookAt.set(lookX, lookY, lookZ);
          targetFov = snake.boostActive ? 57 : 52;
          dampLambda = 5.4;
        } else {
          // EAGLE MAP VIEW: high soaring alpine panorama following your serpent
          const camX = snake.head.x - dirX * 16;
          const camZ = snake.head.z - dirZ * 16;
          const camY = Math.max(snake.head.y + 30, terrainHeightAt(camX, camZ, this.biome) + 22);
          this.cameraTargetPos.set(camX, camY, camZ);
          this.cameraLookAt.set(snake.head.x + dirX * 5, snake.head.y + 1, snake.head.z + dirZ * 5);
          targetFov = 48;
          dampLambda = 4.6;
        }
      }
    }

    // Step 2D screen-space camera projection shake, roll & FOV recoil punch
    this.gunScreenFovKick = THREE.MathUtils.damp(this.gunScreenFovKick, 0, 18, dt);
    if (this.gunScreenFovKick < 0.005) this.gunScreenFovKick = 0;
    const effectiveTargetFov = targetFov + this.gunScreenFovKick;

    if (Math.abs(this.camera.fov - effectiveTargetFov) > 0.02) {
      this.camera.fov = THREE.MathUtils.damp(this.camera.fov, effectiveTargetFov, 8.5, dt);
      this.camera.updateProjectionMatrix();
    }

    const ssAccelX = -255 * this.gunScreenShakeX - 21 * this.gunScreenShakeVelX;
    const ssAccelY = -255 * this.gunScreenShakeY - 21 * this.gunScreenShakeVelY;
    const ssAccelR = -240 * this.gunScreenRoll - 20 * this.gunScreenRollVel;
    this.gunScreenShakeVelX += ssAccelX * dt;
    this.gunScreenShakeVelY += ssAccelY * dt;
    this.gunScreenRollVel += ssAccelR * dt;
    this.gunScreenShakeX += this.gunScreenShakeVelX * dt;
    this.gunScreenShakeY += this.gunScreenShakeVelY * dt;
    this.gunScreenRoll += this.gunScreenRollVel * dt;

    const hasScreenSpaceShake =
      Math.abs(this.gunScreenShakeX) > 0.0002 ||
      Math.abs(this.gunScreenShakeY) > 0.0002 ||
      Math.abs(this.gunScreenShakeVelX) > 0.001 ||
      Math.abs(this.gunScreenShakeVelY) > 0.001 ||
      Math.abs(this.gunScreenRoll) > 0.0002;

    if (!hasScreenSpaceShake) {
      if (this.gunScreenShakeX !== 0 || this.gunScreenShakeY !== 0 || this.gunScreenRoll !== 0) {
        this.gunScreenShakeX = 0;
        this.gunScreenShakeY = 0;
        this.gunScreenShakeVelX = 0;
        this.gunScreenShakeVelY = 0;
        this.gunScreenRoll = 0;
        this.gunScreenRollVel = 0;
        this.camera.updateProjectionMatrix();
      }
    }

    this.camera.position.x = THREE.MathUtils.damp(this.camera.position.x, this.cameraTargetPos.x, dampLambda, dt);
    this.camera.position.y = THREE.MathUtils.damp(this.camera.position.y, this.cameraTargetPos.y, dampLambda, dt);
    this.camera.position.z = THREE.MathUtils.damp(this.camera.position.z, this.cameraTargetPos.z, dampLambda, dt);

    // Safety clamp so damped camera never dips inside a hillside
    if (gameMode !== 'title') {
      const floorOffset = cameraMode === 'fpv' ? 0.55 : 1.2;
      const floorY = terrainHeightAt(this.camera.position.x, this.camera.position.z, this.biome) + floorOffset;
      if (this.camera.position.y < floorY) {
        this.camera.position.y = floorY;
      }
    }

    this.currentLookAt.x = THREE.MathUtils.damp(this.currentLookAt.x, this.cameraLookAt.x, dampLambda + 1.8, dt);
    this.currentLookAt.y = THREE.MathUtils.damp(this.currentLookAt.y, this.cameraLookAt.y, dampLambda + 1.8, dt);
    this.currentLookAt.z = THREE.MathUtils.damp(this.currentLookAt.z, this.cameraLookAt.z, dampLambda + 1.8, dt);

    const kickY = this.gunCamKick > 0.002 ? this.gunCamKick * 1.18 : 0;
    if (this.gunCamKick > 0.002) {
      this.gunCamKick = THREE.MathUtils.damp(this.gunCamKick, 0, 14, dt);
    } else {
      this.gunCamKick = 0;
    }

    if (kickY > 0) {
      _vec3B.copy(this.currentLookAt).add(_vec3A.set(0, kickY, 0));
      this.camera.lookAt(_vec3B);
    } else {
      this.camera.lookAt(this.currentLookAt);
    }

    // Apply FPV carving roll and 2D screen-space camera roll & NDC projection matrix shake offset
    if (Math.abs(this.fpvBankRoll) > 0.0004) {
      this.camera.rotation.z += this.fpvBankRoll;
    }
    if (hasScreenSpaceShake) {
      this.camera.rotation.z += this.gunScreenRoll;
      this.camera.updateProjectionMatrix();
      this.camera.projectionMatrix.elements[8] += this.gunScreenShakeX;
      this.camera.projectionMatrix.elements[9] += this.gunScreenShakeY;
      this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
    }

    // Step and apply Three.js camera transformation offsets (position & quaternion rotation)
    this.cameraShake.update(dt);
    this.cameraShake.applyToCamera(this.camera);
  }

  /**
   * Optional WebXR tabletop AR/VR session launcher (kept available under the hood).
   */
  public async tryEnterXR(): Promise<{ supported: boolean; message: string }> {
    const nav = navigator as Navigator & { xr?: XRSystem };
    if (!nav.xr) {
      return {
        supported: false,
        message: 'No WebXR headset detected on this browser.',
      };
    }
    try {
      const arSupported = await nav.xr.isSessionSupported('immersive-ar');
      const vrSupported = !arSupported && (await nav.xr.isSessionSupported('immersive-vr'));
      if (!arSupported && !vrSupported) {
        return { supported: false, message: 'No WebXR headset connected.' };
      }
      const mode = arSupported ? 'immersive-ar' : 'immersive-vr';
      const session = await nav.xr.requestSession(mode, {
        optionalFeatures: ['local-floor', 'hand-tracking'],
      });
      this.renderer.xr.enabled = true;
      await this.renderer.xr.setSession(session);
      this.xrActive = true;
      this.worldRoot.scale.setScalar(0.015);
      this.worldRoot.position.set(0, 0.85, -1.2);
      if (arSupported) this.scene.background = null;
      session.addEventListener('end', () => {
        this.xrActive = false;
        this.worldRoot.scale.setScalar(1);
        this.worldRoot.position.set(0, 0, 0);
        this.setBiome(this.biome);
      });
      return { supported: true, message: `Entered ${mode.toUpperCase()} Mode!` };
    } catch {
      return { supported: false, message: 'Could not start WebXR session.' };
    }
  }

  public start(onFrame: (dt: number) => void): void {
    this.onFrameCallback = onFrame;
    this.running = true;
    this.lastTickPerf = performance.now();

    if (this.isSoftwareGl) {
      this.afterDraw(this.tickSoftware);
    } else {
      this.renderer.setAnimationLoop(this.tickHardware);
    }
  }

  private renderFrame(): void {
    if (this.xrActive) {
      this.renderer.autoClear = true;
      this.renderer.render(this.scene, this.camera);
      return;
    }

    const photo = this.photoModeState?.active ? this.photoModeState : null;
    if (photo && this.photoPostMat) {
      this.photoPostMat.uniforms.uTime.value = this.elapsed;
      if (!this.isSoftwareGl) {
        const rt = this.ensurePhotoRenderTarget();
        const prevTarget = this.renderer.getRenderTarget();
        this.renderer.setRenderTarget(rt);
        this.renderer.autoClear = false;
        this.renderer.clear();
        this.renderer.render(this.scene, this.camera);
        this.renderer.clearDepth();
        this.renderer.render(this.overlayScene, this.overlayCamera);
        this.renderer.setRenderTarget(prevTarget);

        this.renderer.clear();
        this.photoPostMat.uniforms.tScene.value = rt.texture;
        this.photoPostMat.uniforms.tDepth.value = rt.depthTexture;
        this.photoPostMat.uniforms.uHasDepth.value = 1.0;
        this.photoPostMat.uniforms.uIsLinearHdr.value = 1.0;
        this.renderer.render(this.photoPostScene, this.overlayCamera);
        return;
      }

      // Software WebGL fallback: copy framebuffer and apply radial tilt-shift DOF + full color grading
      this.renderer.autoClear = false;
      this.renderer.clear();
      this.renderer.render(this.scene, this.camera);
      this.renderer.clearDepth();
      this.renderer.render(this.overlayScene, this.overlayCamera);

      const sceneTex = this.ensureFrostFrameTexture();
      this.renderer.copyFramebufferToTexture(sceneTex);
      this.photoPostMat.uniforms.tScene.value = sceneTex;
      this.photoPostMat.uniforms.tDepth.value = null;
      this.photoPostMat.uniforms.uHasDepth.value = 0.0;
      this.photoPostMat.uniforms.uIsLinearHdr.value = 0.0;
      this.renderer.render(this.photoPostScene, this.overlayCamera);
      return;
    }

    this.renderer.autoClear = false;
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
    this.renderer.clearDepth();
    this.renderer.render(this.overlayScene, this.overlayCamera);

    // Shader-based Screen Frost Edge-Blur pass (only runs while blizzard frost is visible)
    const frostIntensity = this.frostOverlayMat.uniforms.uFrostIntensity.value as number;
    if (frostIntensity > 0.004) {
      if (!this.isSoftwareGl) {
        const sceneTex = this.ensureFrostFrameTexture();
        this.renderer.copyFramebufferToTexture(sceneTex);
        this.frostOverlayMat.uniforms.tScene.value = sceneTex;
        this.frostOverlayMat.uniforms.uHasSceneTex.value = 1.0;
      } else {
        this.frostOverlayMat.uniforms.uHasSceneTex.value = 0.0;
      }
      this.renderer.render(this.frostOverlayScene, this.overlayCamera);
    }

    // Shader-based Dimensional Portal Shift Screen Ripple pass (zero cost when idle)
    if (this.portalRippleActive && this.portalRippleOverlayMat) {
      if (!this.isSoftwareGl) {
        const sceneTex = this.ensureFrostFrameTexture();
        this.renderer.copyFramebufferToTexture(sceneTex);
        this.portalRippleOverlayMat.uniforms.tScene.value = sceneTex;
        this.portalRippleOverlayMat.uniforms.uHasSceneTex.value = 1.0;
      } else {
        this.portalRippleOverlayMat.uniforms.uHasSceneTex.value = 0.0;
      }
      this.renderer.render(this.portalRippleOverlayScene, this.overlayCamera);
    }
  }

  /**
   * Triggers a full-screen WebGL refractive shockwave ripple across the 3D viewport when
   * a mission is completed and a dimensional portal shifts to a new mountain coordinate.
   */
  public triggerPortalShiftRipple(options?: {
    worldOrigin?: { x: number; y: number; z: number };
    soulAwarded?: boolean;
    intensity?: number;
    durationSec?: number;
  }): void {
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const rawIntensity = options?.intensity ?? 1.0;
    this.portalRippleIntensity = reducedMotion ? Math.min(0.38, rawIntensity * 0.4) : rawIntensity;
    this.portalRippleDuration = Math.max(0.65, options?.durationSec ?? 1.48);
    this.portalRippleSoulAwarded = Boolean(options?.soulAwarded);
    this.portalRippleElapsed = 0;
    this.portalRippleActive = true;

    // Anchor the ripple epicenter to the projected 3D portal coordinate if visible in front of camera
    let centerX = 0.5;
    let centerY = 0.5;
    if (options?.worldOrigin) {
      _vec3A.set(options.worldOrigin.x, options.worldOrigin.y, options.worldOrigin.z);
      _vec3A.project(this.camera);
      if (_vec3A.z >= -1 && _vec3A.z <= 1) {
        centerX = Math.max(0.22, Math.min(0.78, _vec3A.x * 0.5 + 0.5));
        centerY = Math.max(0.24, Math.min(0.76, _vec3A.y * 0.5 + 0.5));
      }
    }

    if (this.portalRippleOverlayMat) {
      (this.portalRippleOverlayMat.uniforms.uCenter.value as THREE.Vector2).set(centerX, centerY);
      this.updatePortalShiftRipple(0.016);
    }

    if (!reducedMotion) {
      this.cameraShake.triggerRaw(0.18 * this.portalRippleIntensity);
    }
  }

  private updatePortalShiftRipple(dt: number): void {
    if (!this.portalRippleActive || !this.portalRippleOverlayMat) return;
    this.portalRippleElapsed += dt;
    const progress = this.portalRippleElapsed / this.portalRippleDuration;
    const params = computePortalShiftRippleParams(
      progress,
      this.portalRippleIntensity,
      this.portalRippleSoulAwarded,
    );
    const u = this.portalRippleOverlayMat.uniforms;
    u.uTime.value = this.elapsed;
    u.uProgress.value = params.progress;
    u.uRadius.value = params.radius;
    u.uSecondaryRadius.value = params.secondaryRadius;
    u.uAmplitude.value = params.amplitude;
    u.uChromatic.value = params.chromaticAberration;
    u.uCrestGlow.value = params.crestGlow;
    this.portalRippleColorAScratch.setHex(params.primaryColorHex);
    this.portalRippleColorBScratch.setHex(params.secondaryColorHex);
    (u.uColorA.value as THREE.Color).copy(this.portalRippleColorAScratch);
    (u.uColorB.value as THREE.Color).copy(this.portalRippleColorBScratch);

    if (!params.active || progress >= 1) {
      this.portalRippleActive = false;
      u.uAmplitude.value = 0;
      u.uCrestGlow.value = 0;
    }
  }

  private tickHardware = (): void => {
    if (!this.running) return;
    const now = performance.now();
    const rawDt = (now - this.lastTickPerf) / 1000;
    this.lastTickPerf = now;
    const dt = Math.min(Math.max(rawDt, 0.001), 0.05);

    this.onFrameCallback?.(dt);
    this.updatePortalShiftRipple(dt);
    this.combatText?.update(dt, this.camera.position);
    this.renderFrame();
  };

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (gl && typeof gl.fenceSync === 'function') {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (!this.running) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          this.frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          this.frameId = window.setTimeout(cb, 80);
        }
      };
      this.frameId = window.setTimeout(poll, 5);
    } else {
      this.frameId = window.setTimeout(cb, 80);
    }
  }

  private tickSoftware = (): void => {
    if (!this.running) return;
    const now = performance.now();
    const rawDt = (now - this.lastTickPerf) / 1000;
    this.lastTickPerf = now;
    const dt = Math.min(Math.max(rawDt, 0.001), 0.05);

    this.onFrameCallback?.(dt);
    this.updatePortalShiftRipple(dt);
    this.combatText?.update(dt, this.camera.position);
    this.renderFrame();
    this.afterDraw(this.tickSoftware);
  };

  private handleResize = (): void => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    const nextDpr = this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2);
    this.renderer.setPixelRatio(nextDpr);
    this.breakthroughParticles?.setPixelRatio(nextDpr);
    this.qiAuraParticles?.setPixelRatio(nextDpr);
    this.elementalBursts?.setPixelRatio(nextDpr);
    if (this.weatherOverlayMat) {
      this.weatherOverlayMat.uniforms.uAspect.value = w / h;
    }
    if (this.frostOverlayMat) {
      this.frostOverlayMat.uniforms.uAspect.value = w / h;
    }
    if (this.portalRippleOverlayMat) {
      this.portalRippleOverlayMat.uniforms.uAspect.value = w / h;
    }
    if (this.photoPostMat) {
      this.photoPostMat.uniforms.uAspect.value = w / h;
    }
    this.csm?.updateFrustums();
  };

  /**
   * Apply a graphics quality preset: 'low' | 'medium' | 'high'.
   * Safe to call at any time — no restart required.
   */
  public setGraphicsQuality(quality: 'low' | 'medium' | 'high'): void {
    if (this.isSoftwareGl) return; // software renderer — keep fixed settings
    switch (quality) {
      case 'low':
        this.renderer.setPixelRatio(1);
        this.renderer.shadowMap.enabled = false;
        this.renderer.shadowMap.type = THREE.BasicShadowMap;
        if (this.csm) { this.csm.maxFar = 60; this.csm.updateFrustums(); }
        this.renderer.toneMappingExposure = 0.98;
        break;
      case 'medium':
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
        this.renderer.shadowMap.enabled = true;
        this.renderer.shadowMap.type = THREE.PCFShadowMap;
        if (this.csm) { this.csm.maxFar = 120; this.csm.updateFrustums(); }
        this.renderer.toneMappingExposure = 1.02;
        break;
      case 'high':
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        this.renderer.shadowMap.enabled = true;
        this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        if (this.csm) { this.csm.maxFar = 200; this.csm.updateFrustums(); }
        this.renderer.toneMappingExposure = 1.06;
        break;
    }
  }

  /**
   * Projects a 3D world point directly above the serpent's head or half-human crown
   * into viewport pixel coordinates so floating combat taunt bubbles track the player in 3D.
   */
  public getSerpentBubbleScreenPosition(
    evolutionLevel = this.activeEvolutionLevel,
  ): { x: number; y: number; visible: boolean } {
    const heightOffset = evolutionLevel >= 10 ? 2.55 : evolutionLevel >= 8 ? 2.2 : 1.65;
    _vec3A.set(
      this.lastSnakeHeadPos.x,
      this.lastSnakeHeadPos.y + heightOffset,
      this.lastSnakeHeadPos.z,
    );
    _vec3A.project(this.camera);

    const width = this.container.clientWidth || window.innerWidth || 1280;
    const height = this.container.clientHeight || window.innerHeight || 720;

    // Behind camera frustum check
    if (_vec3A.z > 1.0 || _vec3A.z < -1.0) {
      return { x: width * 0.5, y: height * 0.38, visible: false };
    }

    const rawX = (_vec3A.x * 0.5 + 0.5) * width;
    const rawY = (-_vec3A.y * 0.5 + 0.5) * height;
    const padX = Math.min(180, width * 0.2);
    const padTop = 76;
    const padBottom = 110;

    const x = Math.max(padX, Math.min(width - padX, rawX));
    const y = Math.max(padTop, Math.min(height - padBottom, rawY));
    return { x, y, visible: true };
  }

  private ensurePortalBrowserTexture(variant: 'A' | 'B'): THREE.CanvasTexture | null {
    if (typeof document === 'undefined') return null;
    if (variant === 'A') {
      if (!this.portalCanvasA) {
        this.portalCanvasA = document.createElement('canvas');
        this.portalCanvasA.width = 480;
        this.portalCanvasA.height = 396;
        this.portalTexA = new THREE.CanvasTexture(this.portalCanvasA);
        this.portalTexA.colorSpace = THREE.SRGBColorSpace;
      }
      return this.portalTexA;
    }
    if (!this.portalCanvasB) {
      this.portalCanvasB = document.createElement('canvas');
      this.portalCanvasB.width = 480;
      this.portalCanvasB.height = 396;
      this.portalTexB = new THREE.CanvasTexture(this.portalCanvasB);
      this.portalTexB.colorSpace = THREE.SRGBColorSpace;
    }
    return this.portalTexB;
  }

  /**
   * Redraws the 3D holographic Chromium browser tab canvas textures inside Portal A & Portal B.
   */
  public refreshPortalBrowserTextures(
    drawFn: (ctx: CanvasRenderingContext2D, variant: 'A' | 'B', pulsePhase: number) => void,
  ): void {
    const texA = this.ensurePortalBrowserTexture('A');
    if (texA && this.portalCanvasA) {
      const ctxA = this.portalCanvasA.getContext('2d');
      if (ctxA) {
        drawFn(ctxA, 'A', this.elapsed);
        texA.needsUpdate = true;
      }
    }
    const texB = this.ensurePortalBrowserTexture('B');
    if (texB && this.portalCanvasB) {
      const ctxB = this.portalCanvasB.getContext('2d');
      if (ctxB) {
        drawFn(ctxB, 'B', this.elapsed);
        texB.needsUpdate = true;
      }
    }
  }

  public dispose(): void {
    this.running = false;
    this.renderer.setAnimationLoop(null);
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    window.removeEventListener('resize', this.handleResize);
    if (this.csm) {
      this.csm.remove();
      this.csm.dispose();
      this.csm = null;
    }
    this.mistTexture?.dispose();
    this.sparkGlowMap?.dispose();
    this.breakthroughParticles?.dispose();
    this.qiAuraParticles?.dispose();
    this.elementalBursts?.dispose();
    this.mistPoints?.geometry.dispose();
    this.mistMat?.dispose();
    this.rainLines?.geometry.dispose();
    this.rainMat?.dispose();
    this.splashInstanced?.geometry.dispose();
    this.splashMat?.dispose();
    this.climateParticles?.geometry.dispose();
    this.climateParticleMat?.dispose();
    this.peakElementalParticles?.dispose();
    this.weatherOverlayMesh?.geometry.dispose();
    this.weatherOverlayMat?.dispose();
    this.frostOverlayMesh?.geometry.dispose();
    this.frostOverlayMat?.dispose();
    this.portalRippleOverlayMesh?.geometry.dispose();
    this.portalRippleOverlayMat?.dispose();
    this.photoPostMesh?.geometry.dispose();
    this.photoPostMat?.dispose();
    this.photoRenderTarget?.dispose();
    this.frostFrameTexture?.dispose();
    this.soulVortexPoints?.geometry.dispose();
    this.soulVortexMat?.dispose();
    this.soulVortexRingMesh?.geometry.dispose();
    this.soulVortexRingMat?.dispose();
    this.globalRankingTex?.dispose();
    this.combatText?.dispose();
    this.renderer.dispose();
  }

  private ensureGlobalRankingPortalVisual(): void {
    if (this.globalRankingPortalRoot) return;
    const res = this.getModelResources();
    const root = createGlobalRankingPortal(res);
    root.visible = false;
    root.scale.setScalar(0.001);

    const screenMesh = root.getObjectByName('rankingSteleScreen') as THREE.Mesh | null;
    if (screenMesh && typeof document !== 'undefined') {
      this.globalRankingCanvas = document.createElement('canvas');
      this.globalRankingCanvas.width = 512;
      this.globalRankingCanvas.height = 426;
      this.globalRankingTex = new THREE.CanvasTexture(this.globalRankingCanvas);
      this.globalRankingTex.colorSpace = THREE.SRGBColorSpace;
      this.globalRankingTex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
      if (screenMesh.material instanceof THREE.MeshBasicMaterial) {
        screenMesh.material.map = this.globalRankingTex;
        screenMesh.material.needsUpdate = true;
      }
      this.drawGlobalRankingSteleCanvas(1, 75, 0);
    }

    this.globalRankingPortalRoot = root;
    this.globalRankingPortalParts = {
      outerHalo: root.getObjectByName('rankingOuterHalo') ?? null,
      innerHalo: root.getObjectByName('rankingInnerHalo') ?? null,
      orbitGroup: root.getObjectByName('rankingOrbitGroup') ?? null,
      crownSpire: root.getObjectByName('rankingCrownSpire') ?? null,
      crownRing: root.getObjectByName('rankingCrownRing') ?? null,
      skyBeam: (root.getObjectByName('rankingSkyBeam') as THREE.Mesh | null) ?? null,
      auraRing: (root.getObjectByName('rankingAuraRing') as THREE.Mesh | null) ?? null,
      portalLight: (root.getObjectByName('rankingPortalLight') as THREE.PointLight | null) ?? null,
      pillarCapL: root.getObjectByName('rankingPillarCapL') ?? null,
      pillarCapR: root.getObjectByName('rankingPillarCapR') ?? null,
      screenMesh,
    };

    this.registerCsmMaterials(root);
    this.scene.add(root);
  }

  private drawGlobalRankingSteleCanvas(wave: number, timeRemainingSec: number, phase: number): void {
    if (!this.globalRankingCanvas || !this.globalRankingTex) return;
    const ctx = this.globalRankingCanvas.getContext('2d');
    if (!ctx) return;

    const w = this.globalRankingCanvas.width;
    const h = this.globalRankingCanvas.height;

    const bg = ctx.createRadialGradient(w * 0.5, h * 0.45, 22, w * 0.5, h * 0.5, w * 0.58);
    bg.addColorStop(0, '#2a1f08');
    bg.addColorStop(0.55, '#0e1828');
    bg.addColorStop(1, '#050914');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle concentric celestial mandala rings
    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.strokeStyle = 'rgba(247, 207, 98, 0.24)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, 172, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(61, 224, 149, 0.28)';
    ctx.setLineDash([12, 8]);
    ctx.rotate(phase * 0.35);
    ctx.beginPath();
    ctx.arc(0, 0, 148, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Ornate golden border
    ctx.strokeStyle = '#f2c14e';
    ctx.lineWidth = 5;
    ctx.strokeRect(14, 14, w - 28, h - 28);
    ctx.strokeStyle = 'rgba(61, 224, 149, 0.55)';
    ctx.lineWidth = 2;
    ctx.strokeRect(24, 24, w - 48, h - 48);

    // Celestial Crown Emblem
    ctx.save();
    ctx.translate(w * 0.5, 96);
    ctx.fillStyle = '#ffe066';
    ctx.beginPath();
    ctx.moveTo(-48, 22);
    ctx.lineTo(-56, -16);
    ctx.lineTo(-24, 4);
    ctx.lineTo(0, -30);
    ctx.lineTo(24, 4);
    ctx.lineTo(56, -16);
    ctx.lineTo(48, 22);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#fff5cc';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.restore();

    // Title Typography
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffe484';
    ctx.font = 'bold 34px Georgia, serif';
    ctx.fillText('GLOBAL RANKING', w * 0.5, 174);

    ctx.fillStyle = '#3de095';
    ctx.font = 'bold 19px sans-serif';
    ctx.fillText(`CELESTIAL STELE · WAVE #${Math.max(1, wave)}`, w * 0.5, 210);

    // Three podium rank bars
    const bars = [
      { label: '#2', x: w * 0.5 - 92, bh: 44, color: '#cbd5e1' },
      { label: '#1', x: w * 0.5, bh: 64, color: '#f2c14e' },
      { label: '#3', x: w * 0.5 + 92, bh: 34, color: '#d97706' },
    ];
    for (const bar of bars) {
      ctx.fillStyle = bar.color;
      ctx.fillRect(bar.x - 28, 304 - bar.bh, 56, bar.bh);
      ctx.fillStyle = '#09111b';
      ctx.font = 'bold 20px sans-serif';
      ctx.fillText(bar.label, bar.x, 304 - bar.bh + 24);
    }

    // Countdown Footer
    const secLeft = Math.max(0, Math.ceil(timeRemainingSec));
    ctx.fillStyle = secLeft <= 15 ? '#fb7185' : '#fef3c7';
    ctx.font = 'bold 24px monospace';
    ctx.fillText(`ENTER TO INSCRIBE · ${secLeft}s`, w * 0.5, 368);

    this.globalRankingTex.needsUpdate = true;
  }

  private updateGlobalRankingPortalVisual(
    state: GlobalRankingPortalState | null,
    dt: number,
    t: number,
    snakeHeadX: number,
    snakeHeadZ: number,
  ): void {
    const isActive = Boolean(state?.active);
    if (isActive && !this.globalRankingPortalRoot) {
      this.ensureGlobalRankingPortalVisual();
    }
    if (!this.globalRankingPortalRoot || !this.globalRankingPortalParts) return;

    const targetScale = isActive ? 4.85 : 0.001;
    const damp = 1 - Math.exp(-(isActive ? 3.8 : 6.0) * dt);
    this.globalRankingPortalScale += (targetScale - this.globalRankingPortalScale) * damp;

    if (!isActive && this.globalRankingPortalScale < 0.04) {
      this.globalRankingPortalRoot.visible = false;
      if (this.globalRankingPortalParts.portalLight) {
        this.globalRankingPortalParts.portalLight.visible = false;
        this.globalRankingPortalParts.portalLight.intensity = 0;
      }
      return;
    }

    this.globalRankingPortalRoot.visible = true;
    this.globalRankingPortalRoot.scale.setScalar(this.globalRankingPortalScale);

    if (state) {
      const groundY = terrainHeightAt(state.x, state.z, this.biome);
      this.globalRankingPortalRoot.position.set(state.x, groundY - 0.14, state.z);

      // Smoothly rotate the archway toward the approaching player
      const dx = snakeHeadX - state.x;
      const dz = snakeHeadZ - state.z;
      if (dx * dx + dz * dz > 0.25) {
        const faceYaw = Math.atan2(dx, dz);
        const diffYaw =
          ((faceYaw - this.globalRankingPortalRoot.rotation.y + Math.PI * 3) % (Math.PI * 2)) -
          Math.PI;
        this.globalRankingPortalRoot.rotation.y += diffYaw * (1 - Math.exp(-3.6 * dt));
      }

      this.globalRankingTexAccum += dt;
      if (this.globalRankingTexAccum >= 0.45) {
        this.globalRankingTexAccum = 0;
        this.drawGlobalRankingSteleCanvas(state.wave, state.timeRemainingSec, t);
      }
    }

    const parts = this.globalRankingPortalParts;
    const pulse = 0.5 + 0.5 * Math.sin(t * 3.1);
    const sway = Math.sin(t * 1.1) * 0.18;

    if (parts.outerHalo) {
      parts.outerHalo.rotation.y = sway;
      parts.outerHalo.rotation.z = t * 0.72;
    }
    if (parts.innerHalo) {
      parts.innerHalo.rotation.y = sway;
      parts.innerHalo.rotation.z = -t * 1.55;
    }
    if (parts.orbitGroup) {
      parts.orbitGroup.rotation.y = sway;
      const spin = t * 1.05;
      parts.orbitGroup.rotation.z = spin;
      for (let i = 0; i < parts.orbitGroup.children.length; i++) {
        parts.orbitGroup.children[i].rotation.z = -spin;
      }
    }
    if (parts.crownSpire) {
      parts.crownSpire.rotation.y = t * 1.9;
      parts.crownSpire.position.y = 2.74 + Math.sin(t * 2.6) * 0.12;
    }
    if (parts.crownRing) {
      parts.crownRing.rotation.z = -t * 2.2;
      parts.crownRing.position.y = 2.74 + Math.sin(t * 2.6) * 0.12;
    }
    if (parts.pillarCapL && parts.pillarCapR) {
      parts.pillarCapL.rotation.y = t * 1.8;
      parts.pillarCapR.rotation.y = -t * 1.8;
      const capBob = Math.sin(t * 3.0) * 0.08;
      parts.pillarCapL.position.y = 2.38 + capBob;
      parts.pillarCapR.position.y = 2.38 - capBob;
    }
    if (parts.skyBeam && parts.skyBeam.material instanceof THREE.MeshBasicMaterial) {
      const beamScale = 0.88 + pulse * 0.24;
      parts.skyBeam.scale.set(beamScale, 1, beamScale);
      parts.skyBeam.material.opacity = 0.26 + pulse * 0.18;
    }
    if (parts.auraRing && parts.auraRing.material instanceof THREE.MeshBasicMaterial) {
      const auraWave = (t * 0.65) % 1;
      parts.auraRing.scale.setScalar(1.0 + auraWave * 0.55);
      parts.auraRing.material.opacity = (1 - auraWave) * 0.5;
    }
    if (parts.portalLight) {
      parts.portalLight.visible = true;
      parts.portalLight.intensity = (24 + pulse * 14) * Math.min(1, this.globalRankingPortalScale / 4.85);
      parts.portalLight.distance = 62;
    }
  }

  /**
   * Applies subtle jade-shadow translucent shimmer on the serpent/human materials
   * when Stealth Veil (Shift / X) is active so players can immediately feel cloaked.
   */
  public setStealthVisual(active: boolean, dt: number): void {
    const target = active ? 1 : 0;
    this.stealthCloakBlend = THREE.MathUtils.damp(this.stealthCloakBlend, target, 8.5, dt);
    const b = this.stealthCloakBlend;
    if (this.snakeHeadMat && this.snakeBodyMat) {
      const op = 1 - b * 0.44;
      const wantTrans = b > 0.04;
      if (this.snakeHeadMat.transparent !== wantTrans) {
        this.snakeHeadMat.transparent = wantTrans;
        this.snakeHeadMat.needsUpdate = true;
      }
      if (this.snakeBodyMat.transparent !== wantTrans) {
        this.snakeBodyMat.transparent = wantTrans;
        this.snakeBodyMat.needsUpdate = true;
      }
      this.snakeHeadMat.opacity = op;
      this.snakeBodyMat.opacity = op;
    }
  }

  /**
   * Synchronizes pooled 3D Soul Clan Sentry spirit ghosts, hovering animations, and
   * real-time spectral vision cones (Violet = Circular, Amber = Search, Crimson = Alert).
   */
  public setPortalActivations(states: ReadonlyMap<string, PortalActivationSnapshot>): void {
    this.portalActivations.clear();
    states.forEach((snap, id) => {
      this.portalActivations.set(id, snap);
    });
  }

  public syncSoulSentries(sentries: readonly SoulSentryEntity[], dt: number): void {
    while (this.soulSentryPool.length < sentries.length) {
      const rig = createSoulSentryRig(this.contactShadowMap);
      rig.root.visible = false;
      this.worldRoot.add(rig.root);
      this.soulSentryPool.push(rig);
    }

    const t = this.elapsed;
    for (let i = 0; i < this.soulSentryPool.length; i++) {
      const rig = this.soulSentryPool[i];
      const s = sentries[i];
      if (!s) {
        rig.root.visible = false;
        continue;
      }

      if (s.patrolMode === 'banished') {
        rig.root.visible = false;
        continue;
      }

      rig.root.visible = true;
      const groundY = terrainHeightAt(s.x, s.z, this.biome);
      rig.root.position.set(s.x, groundY, s.z);
      rig.root.rotation.y = s.heading;

      // Floating spectral levitation + lantern swing + runic halo spin
      const hoverBob = Math.sin(s.hoverPhase) * 0.34;
      rig.bodyGroup.position.y = 0.52 + hoverBob;
      const spinSpeed = s.patrolMode === 'alert' ? 3.8 : s.patrolMode === 'search' ? 2.4 : 1.1;
      rig.haloRing.rotation.z += dt * spinSpeed;
      rig.lanternPivot.rotation.z = Math.sin(t * (s.patrolMode === 'search' ? 4.8 : 2.3) + i) * 0.24;
      rig.lanternPivot.rotation.x = Math.cos(t * 2.1 + i) * 0.14;

      const profile = SENTRY_ARCHETYPES[s.archetype];
      rig.cloakMat.color.setHex(profile.cloakColorNum);

      // State-reactive color telegraphing across vision cone, halo, and spirit lantern
      let coneHex = profile.accentColorNum;
      let coneOpacity = 0.19 + s.suspicion * 0.14;
      if (s.patrolMode === 'search') {
        coneHex = 0xf59e0b; // Searching Amber
        coneOpacity = 0.26 + Math.sin(t * 6.5) * 0.05 + s.suspicion * 0.14;
      } else if (s.patrolMode === 'alert') {
        coneHex = 0xf43f5e; // Alert Crimson
        coneOpacity = 0.38 + Math.sin(t * 11.0) * 0.08;
      }

      rig.accentMat.color.setHex(coneHex);
      rig.accentMat.emissive.setHex(coneHex);
      rig.lanternGlowMat.emissive.setHex(coneHex);
      rig.visionConeMat.color.setHex(coneHex);
      rig.visionConeMat.opacity = Math.max(0.12, Math.min(0.55, coneOpacity));

      // Scale unit vision cone sector accurately to the sentry's live range & cone width
      const angleScale = s.visionHalfAngle / 0.56;
      rig.visionConeMesh.scale.set(s.visionRange * angleScale, 1, s.visionRange);

      // Pulse expanding ground scan ring during Search & Alert modes
      if (s.patrolMode === 'search' || s.patrolMode === 'alert') {
        const wave = (t * (s.patrolMode === 'alert' ? 1.55 : 0.95) + i * 0.23) % 1;
        rig.searchRingMesh.visible = true;
        rig.searchRingMesh.scale.setScalar(0.85 + wave * 3.8);
        rig.searchRingMat.color.setHex(s.patrolMode === 'alert' ? 0xf43f5e : 0xf59e0b);
        rig.searchRingMat.opacity = (1 - wave) * (s.patrolMode === 'alert' ? 0.55 : 0.38);
      } else {
        rig.searchRingMesh.visible = false;
      }
    }
  }

  private ensureSoulEchoArenaVisual(): void {
    if (this.soulEchoArenaRig) return;

    const root = new THREE.Group();
    root.visible = false;

    const arenaGroup = new THREE.Group();
    root.add(arenaGroup);

    const floorGeo = new THREE.CircleGeometry(SOUL_ECHO_ARENA_RADIUS, 64);
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshBasicMaterial({
      color: 0x0d2b3e,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const floorDisc = new THREE.Mesh(floorGeo, floorMat);
    arenaGroup.add(floorDisc);

    const outerRingGeo = new THREE.RingGeometry(
      SOUL_ECHO_ARENA_RADIUS - 0.65,
      SOUL_ECHO_ARENA_RADIUS + 0.15,
      64,
    );
    outerRingGeo.rotateX(-Math.PI / 2);
    const outerRingMat = new THREE.MeshBasicMaterial({
      color: 0x38f2a8,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const outerRing = new THREE.Mesh(outerRingGeo, outerRingMat);
    outerRing.position.y = 0.08;
    arenaGroup.add(outerRing);

    const innerSigilGeo = new THREE.RingGeometry(
      SOUL_ECHO_ARENA_RADIUS * 0.52,
      SOUL_ECHO_ARENA_RADIUS * 0.56,
      48,
    );
    innerSigilGeo.rotateX(-Math.PI / 2);
    const innerSigilMat = new THREE.MeshBasicMaterial({
      color: 0xc084fc,
      transparent: true,
      opacity: 0.48,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const innerSigilRing = new THREE.Mesh(innerSigilGeo, innerSigilMat);
    innerSigilRing.position.y = 0.06;
    arenaGroup.add(innerSigilRing);

    const barrierGeo = new THREE.CylinderGeometry(
      SOUL_ECHO_ARENA_RADIUS,
      SOUL_ECHO_ARENA_RADIUS,
      3.8,
      64,
      1,
      true,
    );
    const barrierWallMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.12,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const barrierWall = new THREE.Mesh(barrierGeo, barrierWallMat);
    barrierWall.position.y = 1.9;
    arenaGroup.add(barrierWall);

    // 8 Spectral Perimeter Monolith Pylons
    const pylonBaseGeo = new THREE.BoxGeometry(0.95, 4.8, 0.95);
    const pylonBaseMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.65,
      metalness: 0.35,
    });
    const crystalGeo = new THREE.OctahedronGeometry(0.72, 0);
    const beamGeo = new THREE.CylinderGeometry(0.24, 0.68, 17, 10, 1, true);
    const pylons: Array<{
      group: THREE.Group;
      angle: number;
      crystal: THREE.Mesh;
      crystalMat: THREE.MeshStandardMaterial;
      beam: THREE.Mesh;
      beamMat: THREE.MeshBasicMaterial;
    }> = [];
    for (let i = 0; i < 8; i++) {
      const angle = (i / 8) * Math.PI * 2;
      const pGroup = new THREE.Group();
      const baseMesh = new THREE.Mesh(pylonBaseGeo, pylonBaseMat);
      baseMesh.position.y = 2.4;
      pGroup.add(baseMesh);

      const crystalMat = new THREE.MeshStandardMaterial({
        color: 0x22d3ee,
        emissive: 0x22d3ee,
        emissiveIntensity: 1.6,
        roughness: 0.2,
        metalness: 0.4,
        transparent: true,
        opacity: 0.9,
      });
      const crystal = new THREE.Mesh(crystalGeo, crystalMat);
      crystal.position.y = 5.65;
      pGroup.add(crystal);

      const beamMat = new THREE.MeshBasicMaterial({
        color: 0x38f2a8,
        transparent: true,
        opacity: 0.16,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const beam = new THREE.Mesh(beamGeo, beamMat);
      beam.position.y = 13.8;
      pGroup.add(beam);

      pGroup.position.set(
        Math.sin(angle) * SOUL_ECHO_ARENA_RADIUS,
        0,
        Math.cos(angle) * SOUL_ECHO_ARENA_RADIUS,
      );
      arenaGroup.add(pGroup);
      pylons.push({ group: pGroup, angle, crystal, crystalMat, beam, beamMat });
    }

    // Translucent Spectral Ghost Serpent Opponent Rig
    const ghostHeadGroup = new THREE.Group();
    const ghostHeadMat = new THREE.MeshStandardMaterial({
      color: 0x38f2a8,
      emissive: 0x22d3ee,
      emissiveIntensity: 1.1,
      roughness: 0.22,
      metalness: 0.25,
      transparent: true,
      opacity: 0.78,
    });
    const craniumGeo = new THREE.OctahedronGeometry(0.95, 1);
    const cranium = new THREE.Mesh(craniumGeo, ghostHeadMat);
    cranium.scale.set(0.96, 0.74, 1.48);
    ghostHeadGroup.add(cranium);

    const snoutGeo = new THREE.ConeGeometry(0.66, 1.15, 6);
    snoutGeo.rotateX(Math.PI / 2);
    const snout = new THREE.Mesh(snoutGeo, ghostHeadMat);
    snout.position.set(0, -0.05, 1.18);
    ghostHeadGroup.add(snout);

    const ghostHornMat = new THREE.MeshStandardMaterial({
      color: 0xc084fc,
      emissive: 0xa855f7,
      emissiveIntensity: 1.4,
      roughness: 0.2,
      metalness: 0.5,
      transparent: true,
      opacity: 0.88,
    });
    const hornGeo = new THREE.ConeGeometry(0.18, 1.35, 6);
    const hornL = new THREE.Mesh(hornGeo, ghostHornMat);
    hornL.position.set(-0.46, 0.64, -0.25);
    hornL.rotation.set(-0.62, 0, 0.34);
    const hornR = new THREE.Mesh(hornGeo, ghostHornMat);
    hornR.position.set(0.46, 0.64, -0.25);
    hornR.rotation.set(-0.62, 0, -0.34);
    ghostHeadGroup.add(hornL, hornR);

    const ghostEyeMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
    const eyeGeo = new THREE.BoxGeometry(0.24, 0.09, 0.16);
    const eyeL = new THREE.Mesh(eyeGeo, ghostEyeMat);
    eyeL.position.set(-0.4, 0.16, 0.85);
    eyeL.rotation.y = -0.25;
    const eyeR = new THREE.Mesh(eyeGeo, ghostEyeMat);
    eyeR.position.set(0.4, 0.16, 0.85);
    eyeR.rotation.y = 0.25;
    ghostHeadGroup.add(eyeL, eyeR);

    const crownGeo = new THREE.TorusGeometry(1.18, 0.07, 8, 28);
    const ghostCrownMat = new THREE.MeshBasicMaterial({
      color: 0x38f2a8,
      transparent: true,
      opacity: 0.68,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const ghostCrownRing = new THREE.Mesh(crownGeo, ghostCrownMat);
    ghostCrownRing.rotation.x = Math.PI / 2;
    ghostCrownRing.position.y = 1.05;
    ghostHeadGroup.add(ghostCrownRing);

    const ghostLight = new THREE.PointLight(0x38f2a8, 10, 26);
    ghostLight.position.set(0, 1.5, 0);
    ghostHeadGroup.add(ghostLight);

    root.add(ghostHeadGroup);

    const segGeo = new THREE.SphereGeometry(0.68, 12, 10);
    const trailMeshes: THREE.Mesh[] = [];
    const trailMats: THREE.MeshStandardMaterial[] = [];
    for (let i = 0; i < SOUL_ECHO_TRAIL_SEGMENTS; i++) {
      const frac = i / Math.max(1, SOUL_ECHO_TRAIL_SEGMENTS - 1);
      const segMat = new THREE.MeshStandardMaterial({
        color: 0x38f2a8,
        emissive: 0x22d3ee,
        emissiveIntensity: 0.9,
        roughness: 0.26,
        metalness: 0.2,
        transparent: true,
        opacity: 0.68 - frac * 0.48,
      });
      const segMesh = new THREE.Mesh(segGeo, segMat);
      root.add(segMesh);
      trailMeshes.push(segMesh);
      trailMats.push(segMat);
    }

    this.worldRoot.add(root);
    this.soulEchoArenaRig = {
      root,
      arenaGroup,
      floorDisc,
      floorMat,
      outerRing,
      outerRingMat,
      innerSigilRing,
      innerSigilMat,
      barrierWall,
      barrierWallMat,
      pylons,
      ghostHeadGroup,
      ghostHeadMat,
      ghostHornMat,
      ghostEyeMat,
      ghostCrownRing,
      ghostCrownMat,
      ghostLight,
      trailMeshes,
      trailMats,
      cachedCenterX: Number.NaN,
      cachedCenterZ: Number.NaN,
      cachedBiome: null,
    };
  }

  private updateSoulEchoArenaVisual(
    arena: SoulEchoArenaState | null,
    dt: number,
    t: number,
  ): void {
    const active = Boolean(arena?.active);
    if (active && !this.soulEchoArenaRig) {
      this.ensureSoulEchoArenaVisual();
    }
    const rig = this.soulEchoArenaRig;
    if (!rig) return;

    if (!active || !arena) {
      rig.root.visible = false;
      rig.ghostLight.intensity = 0;
      return;
    }

    rig.root.visible = true;
    const centerY = terrainHeightAt(arena.centerX, arena.centerZ, this.biome);
    rig.arenaGroup.position.set(arena.centerX, centerY, arena.centerZ);

    // Recompute perimeter pylon heights only when arena spot or biome changes
    if (
      rig.cachedCenterX !== arena.centerX ||
      rig.cachedCenterZ !== arena.centerZ ||
      rig.cachedBiome !== this.biome
    ) {
      rig.cachedCenterX = arena.centerX;
      rig.cachedCenterZ = arena.centerZ;
      rig.cachedBiome = this.biome;
      for (let i = 0; i < rig.pylons.length; i++) {
        const py = rig.pylons[i];
        const px = arena.centerX + Math.sin(py.angle) * arena.arenaRadius;
        const pz = arena.centerZ + Math.cos(py.angle) * arena.arenaRadius;
        const pyY = terrainHeightAt(px, pz, this.biome) - centerY;
        py.group.position.set(
          Math.sin(py.angle) * arena.arenaRadius,
          pyY - 0.3,
          Math.cos(py.angle) * arena.arenaRadius,
        );
        py.group.rotation.y = py.angle + Math.PI;
      }
    }

    const opp = arena.opponent;
    const accentHex = opp.accentHex;
    const isWindup = opp.aiMode === 'windup';
    const isStagger = opp.aiMode === 'stagger';
    const isFlash = opp.hitFlash > 0.02;
    const pulse = 0.5 + 0.5 * Math.sin(t * 4.2);

    rig.outerRingMat.color.setHex(accentHex);
    rig.outerRingMat.opacity = 0.65 + pulse * 0.25;
    rig.innerSigilRing.rotation.z = t * 0.42;
    rig.innerSigilMat.opacity = 0.36 + pulse * 0.2;
    rig.barrierWallMat.color.setHex(accentHex);
    rig.barrierWallMat.opacity = 0.09 + pulse * 0.06;

    for (let i = 0; i < rig.pylons.length; i++) {
      const py = rig.pylons[i];
      py.crystal.rotation.y = t * 1.9 + i * 0.7;
      py.crystal.position.y = 5.65 + Math.sin(t * 2.8 + i) * 0.22;
      py.crystalMat.color.setHex(accentHex);
      py.crystalMat.emissive.setHex(accentHex);
      py.crystalMat.emissiveIntensity = 1.3 + pulse * 0.7;
      py.beamMat.color.setHex(accentHex);
      py.beamMat.opacity = 0.12 + pulse * 0.08;
    }

    const vanishFade =
      arena.phase === 'victory'
        ? Math.max(0.05, Math.min(1, arena.phaseTimer / 2.6))
        : 1;

    // Ghost Serpent Head Transform & Telegraph Color
    const hoverY = 0.85 + Math.sin(opp.animPhase * 1.4) * 0.22;
    rig.ghostHeadGroup.position.set(opp.x, opp.y + hoverY, opp.z);
    rig.ghostHeadGroup.rotation.set(
      isWindup ? -0.18 : 0,
      opp.heading,
      Math.sin(opp.animPhase * 1.1) * 0.14,
    );
    const headScale = opp.scale * (isWindup ? 1.14 + Math.sin(t * 28) * 0.06 : 1);
    rig.ghostHeadGroup.scale.setScalar(headScale);

    const bodyEmissiveHex = isFlash
      ? 0xffffff
      : isWindup
        ? 0xf43f5e
        : isStagger
          ? 0xfbbf24
          : accentHex;
    rig.ghostHeadMat.color.setHex(isFlash ? 0xffffff : accentHex);
    rig.ghostHeadMat.emissive.setHex(bodyEmissiveHex);
    rig.ghostHeadMat.emissiveIntensity = isFlash
      ? 2.6
      : isWindup
        ? 2.2 + Math.sin(t * 26) * 0.5
        : 1.05 + pulse * 0.3;
    rig.ghostHeadMat.opacity = (isStagger ? 0.52 : 0.8) * vanishFade;
    rig.ghostHornMat.opacity = 0.9 * vanishFade;
    rig.ghostEyeMat.color.setHex(isWindup ? 0xff4d6d : 0xfef08a);

    rig.ghostCrownRing.rotation.z = t * (isWindup ? 5.8 : 2.1);
    rig.ghostCrownMat.color.setHex(isWindup ? 0xf43f5e : accentHex);
    rig.ghostCrownMat.opacity = (0.55 + pulse * 0.3) * vanishFade;

    rig.ghostLight.color.setHex(bodyEmissiveHex);
    rig.ghostLight.intensity = (isWindup ? 16 : 9.5) * vanishFade;

    // Ghost Serpent Spectral Tail Trail
    for (let i = 0; i < rig.trailMeshes.length; i++) {
      const segMesh = rig.trailMeshes[i];
      const segMat = rig.trailMats[i];
      const node = opp.trail[i];
      if (!node) {
        segMesh.visible = false;
        continue;
      }
      segMesh.visible = true;
      const frac = i / Math.max(1, rig.trailMeshes.length - 1);
      const waveOffset = Math.sin(opp.animPhase * 1.4 - i * 0.55) * 0.14;
      segMesh.position.set(node.x, node.y + 0.72 + waveOffset, node.z);
      const segScale = opp.scale * (1.02 - frac * 0.62);
      segMesh.scale.set(segScale, segScale * 0.88, segScale * 1.18);
      segMesh.rotation.y = node.heading;

      segMat.color.setHex(isFlash ? 0xffffff : accentHex);
      segMat.emissive.setHex(bodyEmissiveHex);
      segMat.emissiveIntensity = isFlash ? 2.1 : isWindup ? 1.55 : 0.85;
      segMat.opacity = Math.max(0.08, (0.68 - frac * 0.48) * vanishFade);
    }
    void dt;
  }
}
