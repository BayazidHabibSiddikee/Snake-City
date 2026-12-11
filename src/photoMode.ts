import { WORLD_PLAY_RADIUS, type BiomeId } from './types.ts';

export type PhotoFilterId =
  | 'none'
  | 'jade_ink'
  | 'imperial_gold'
  | 'glacial_azure'
  | 'nether_crimson'
  | 'noir_inkwash'
  | 'celestial_dawn';

export type PhotoCameraPresetId =
  | 'free'
  | 'orbit_hero'
  | 'low_peak'
  | 'summit_vista'
  | 'side_profile';

export interface PhotoFilterPreset {
  id: PhotoFilterId;
  name: string;
  subtitle: string;
  swatchCss: string;
  tintRgb: [number, number, number];
  tintStrength: number;
  contrast: number;
  saturation: number;
  warmth: number;
  shadowsTintRgb: [number, number, number];
  highlightsTintRgb: [number, number, number];
  defaultVignette: number;
  defaultGrain: number;
}

export const PHOTO_FILTER_PRESETS: readonly PhotoFilterPreset[] = [
  {
    id: 'none',
    name: 'Natural Peaks',
    subtitle: 'True mountain atmosphere',
    swatchCss: 'linear-gradient(135deg, #64748b 0%, #cbd5e1 100%)',
    tintRgb: [1, 1, 1],
    tintStrength: 0,
    contrast: 1.0,
    saturation: 1.0,
    warmth: 0,
    shadowsTintRgb: [1, 1, 1],
    highlightsTintRgb: [1, 1, 1],
    defaultVignette: 0.16,
    defaultGrain: 0.02,
  },
  {
    id: 'jade_ink',
    name: 'Jade Mist',
    subtitle: 'Wuxia emerald alpine haze',
    swatchCss: 'linear-gradient(135deg, #0f766e 0%, #3de095 100%)',
    tintRgb: [0.84, 1.05, 0.96],
    tintStrength: 0.34,
    contrast: 1.1,
    saturation: 0.92,
    warmth: -0.08,
    shadowsTintRgb: [0.82, 0.98, 0.94],
    highlightsTintRgb: [1.02, 1.08, 0.98],
    defaultVignette: 0.28,
    defaultGrain: 0.06,
  },
  {
    id: 'imperial_gold',
    name: 'Imperial Gold',
    subtitle: 'Sunlit Dou Di gilded peaks',
    swatchCss: 'linear-gradient(135deg, #92400e 0%, #f2c14e 100%)',
    tintRgb: [1.09, 0.99, 0.82],
    tintStrength: 0.38,
    contrast: 1.14,
    saturation: 1.12,
    warmth: 0.24,
    shadowsTintRgb: [0.92, 0.85, 0.78],
    highlightsTintRgb: [1.14, 1.03, 0.84],
    defaultVignette: 0.26,
    defaultGrain: 0.05,
  },
  {
    id: 'glacial_azure',
    name: 'Glacial Azure',
    subtitle: 'Crisp high-altitude frost',
    swatchCss: 'linear-gradient(135deg, #1e3a8a 0%, #58e1ff 100%)',
    tintRgb: [0.84, 0.96, 1.12],
    tintStrength: 0.4,
    contrast: 1.12,
    saturation: 1.04,
    warmth: -0.22,
    shadowsTintRgb: [0.78, 0.9, 1.1],
    highlightsTintRgb: [0.96, 1.04, 1.1],
    defaultVignette: 0.24,
    defaultGrain: 0.04,
  },
  {
    id: 'nether_crimson',
    name: 'Nether Eclipse',
    subtitle: 'Soul Clan violet & ember contrast',
    swatchCss: 'linear-gradient(135deg, #581c87 0%, #f43f5e 100%)',
    tintRgb: [1.06, 0.85, 1.08],
    tintStrength: 0.42,
    contrast: 1.22,
    saturation: 1.15,
    warmth: 0.06,
    shadowsTintRgb: [0.84, 0.76, 1.04],
    highlightsTintRgb: [1.12, 0.88, 0.96],
    defaultVignette: 0.42,
    defaultGrain: 0.09,
  },
  {
    id: 'noir_inkwash',
    name: 'Shan-Shui Ink',
    subtitle: 'Classical monochrome scroll',
    swatchCss: 'linear-gradient(135deg, #18181b 0%, #e4e4e7 100%)',
    tintRgb: [0.98, 0.97, 0.93],
    tintStrength: 0.25,
    contrast: 1.28,
    saturation: 0.08,
    warmth: 0.04,
    shadowsTintRgb: [0.9, 0.92, 0.96],
    highlightsTintRgb: [1.04, 1.01, 0.94],
    defaultVignette: 0.36,
    defaultGrain: 0.14,
  },
  {
    id: 'celestial_dawn',
    name: 'Celestial Dawn',
    subtitle: 'Rose-gold summit twilight',
    swatchCss: 'linear-gradient(135deg, #7c3aed 0%, #fb923c 100%)',
    tintRgb: [1.08, 0.94, 0.98],
    tintStrength: 0.36,
    contrast: 1.08,
    saturation: 1.18,
    warmth: 0.16,
    shadowsTintRgb: [0.9, 0.82, 1.06],
    highlightsTintRgb: [1.14, 0.97, 0.88],
    defaultVignette: 0.22,
    defaultGrain: 0.03,
  },
];

export interface PhotoCameraPresetMeta {
  id: PhotoCameraPresetId;
  label: string;
}

export const PHOTO_CAMERA_PRESETS: readonly PhotoCameraPresetMeta[] = [
  { id: 'free', label: 'Current Angle' },
  { id: 'orbit_hero', label: 'Hero 3/4' },
  { id: 'low_peak', label: 'Low Peak' },
  { id: 'summit_vista', label: 'Summit Vista' },
  { id: 'side_profile', label: 'Silhouette' },
];

export interface PhotoModeState {
  active: boolean;
  uiHidden: boolean;
  presetId: PhotoCameraPresetId;
  pos: { x: number; y: number; z: number };
  yaw: number; // radians, 0 = looking toward -Z
  pitch: number; // radians, +up / -down
  roll: number; // radians, Dutch tilt
  fov: number; // degrees 24..90
  moveSpeed: number; // m/s 6..48
  dofEnabled: boolean;
  focusDistance: number; // meters 1.5..140
  aperture: number; // 0..1 blur strength
  focalRange: number; // meters 2..36 sharp zone width
  filterId: PhotoFilterId;
  filterIntensity: number; // 0..1
  exposure: number; // 0.65..1.55
  vignette: number; // 0..1
  grain: number; // 0..0.45
  letterbox: boolean;
  ruleOfThirdsGrid: boolean;
  stampTelemetry: boolean;
}

export interface PhotoFlightInput {
  forward: boolean;
  backward: boolean;
  left: boolean;
  right: boolean;
  up: boolean;
  down: boolean;
  fast: boolean;
}

export interface PhotoSubjectPose {
  x: number;
  y: number;
  z: number;
  heading: number;
  isHuman: boolean;
  altitudeMeters: number;
  level: number;
  stageTitle: string;
  realmName: string;
  zoneName: string;
  biome: BiomeId;
}

export interface PhotoCapturedShot {
  id: string;
  dataUrl: string;
  capturedAt: number;
  filename: string;
  altitudeMeters: number;
  filterName: string;
  zoneName: string;
}

export const PHOTO_MIN_FOV = 24;
export const PHOTO_MAX_FOV = 90;
export const PHOTO_MAX_ROLL_DEG = 25;
export const PHOTO_MAX_ALTITUDE_Y = 235;
export const PHOTO_MAX_ROAM_RADIUS = WORLD_PLAY_RADIUS + 85;

export function createDefaultPhotoModeState(): PhotoModeState {
  return {
    active: false,
    uiHidden: false,
    presetId: 'free',
    pos: { x: 0, y: 14, z: 18 },
    yaw: 0,
    pitch: -0.18,
    roll: 0,
    fov: 50,
    moveSpeed: 20,
    dofEnabled: true,
    focusDistance: 12,
    aperture: 0.48,
    focalRange: 8.5,
    filterId: 'none',
    filterIntensity: 0.85,
    exposure: 1.04,
    vignette: 0.2,
    grain: 0.03,
    letterbox: false,
    ruleOfThirdsGrid: true,
    stampTelemetry: true,
  };
}

export function getPhotoFilterPreset(id: PhotoFilterId): PhotoFilterPreset {
  return PHOTO_FILTER_PRESETS.find((f) => f.id === id) ?? PHOTO_FILTER_PRESETS[0];
}

export function clampPhotoPitch(pitch: number): number {
  const maxPitch = Math.PI * 0.46;
  return Math.max(-maxPitch, Math.min(maxPitch, pitch));
}

export function clampPhotoRoll(roll: number): number {
  const maxRad = (PHOTO_MAX_ROLL_DEG * Math.PI) / 180;
  return Math.max(-maxRad, Math.min(maxRad, roll));
}

export function clampPhotoFov(fov: number): number {
  return Math.max(PHOTO_MIN_FOV, Math.min(PHOTO_MAX_FOV, fov));
}

export function computeDistanceToSubject(
  camPos: { x: number; y: number; z: number },
  subject: { x: number; y: number; z: number; isHuman?: boolean },
): number {
  const targetY = subject.y + (subject.isHuman ? 1.45 : 0.75);
  const d = Math.hypot(camPos.x - subject.x, camPos.y - targetY, camPos.z - subject.z);
  return Number(Math.max(1.5, Math.min(140, d)).toFixed(2));
}

/**
 * Computes Euler 'YXZ' yaw and pitch from a world-space camera position and look-at target,
 * matching Three.js PerspectiveCamera local -Z forward convention.
 */
export function computeYawPitchFromLookAt(
  camPos: { x: number; y: number; z: number },
  lookAt: { x: number; y: number; z: number },
): { yaw: number; pitch: number } {
  const dx = lookAt.x - camPos.x;
  const dy = lookAt.y - camPos.y;
  const dz = lookAt.z - camPos.z;
  const len = Math.hypot(dx, dy, dz) || 1;
  const ny = Math.max(-0.995, Math.min(0.995, dy / len));
  return {
    yaw: Math.atan2(-dx, -dz),
    pitch: clampPhotoPitch(Math.asin(ny)),
  };
}

/**
 * Seeds a PhotoModeState cleanly from the currently active camera pose so entering
 * Photo Mode never causes a jarring visual snap.
 */
export function initializePhotoCameraFromPose(
  prev: PhotoModeState,
  camPos: { x: number; y: number; z: number },
  lookAt: { x: number; y: number; z: number },
  fov: number,
  subject: { x: number; y: number; z: number; isHuman?: boolean },
): PhotoModeState {
  const { yaw, pitch } = computeYawPitchFromLookAt(camPos, lookAt);
  const focusDistance = computeDistanceToSubject(camPos, subject);
  return {
    ...prev,
    active: true,
    uiHidden: false,
    presetId: 'free',
    pos: { x: camPos.x, y: camPos.y, z: camPos.z },
    yaw,
    pitch,
    roll: 0,
    fov: clampPhotoFov(fov),
    focusDistance,
  };
}

/**
 * Computes cinematic camera framing presets around the cultivator's current world position.
 */
export function applyPhotoCameraPreset(
  state: PhotoModeState,
  presetId: PhotoCameraPresetId,
  subject: Pick<PhotoSubjectPose, 'x' | 'y' | 'z' | 'heading' | 'isHuman'>,
  getGroundY: (x: number, z: number) => number,
): PhotoModeState {
  if (presetId === 'free') {
    return { ...state, presetId: 'free' };
  }

  const fwdX = Math.sin(subject.heading);
  const fwdZ = Math.cos(subject.heading);
  const rightX = Math.cos(subject.heading);
  const rightZ = -Math.sin(subject.heading);
  const lookY = subject.y + (subject.isHuman ? 1.5 : 0.75);

  let camX = subject.x;
  let camY = lookY + 3.0;
  let camZ = subject.z;
  let lookX = subject.x + fwdX * 1.4;
  let lookZ = subject.z + fwdZ * 1.4;
  let targetLookY = lookY;
  let fov = 46;
  let roll = 0;

  if (presetId === 'orbit_hero') {
    camX = subject.x + fwdX * 5.8 + rightX * 4.8;
    camZ = subject.z + fwdZ * 5.8 + rightZ * 4.8;
    camY = lookY + 2.35;
    lookX = subject.x;
    lookZ = subject.z;
    targetLookY = lookY + 0.15;
    fov = 44;
  } else if (presetId === 'low_peak') {
    camX = subject.x + fwdX * 6.4 - rightX * 3.4;
    camZ = subject.z + fwdZ * 6.4 - rightZ * 3.4;
    camY = getGroundY(camX, camZ) + 1.05;
    lookX = subject.x;
    lookZ = subject.z;
    targetLookY = lookY + 1.35;
    fov = 38;
    roll = -0.07;
  } else if (presetId === 'summit_vista') {
    camX = subject.x - fwdX * 18.5 + rightX * 11.5;
    camZ = subject.z - fwdZ * 18.5 + rightZ * 11.5;
    camY = Math.max(subject.y + 12.5, getGroundY(camX, camZ) + 6.5);
    lookX = subject.x + fwdX * 8;
    lookZ = subject.z + fwdZ * 8;
    targetLookY = lookY + 0.4;
    fov = 64;
  } else if (presetId === 'side_profile') {
    camX = subject.x + rightX * 8.4 + fwdX * 0.6;
    camZ = subject.z + rightZ * 8.4 + fwdZ * 0.6;
    camY = lookY + 0.9;
    lookX = subject.x + fwdX * 0.8;
    lookZ = subject.z + fwdZ * 0.8;
    targetLookY = lookY + 0.25;
    fov = 34;
  }

  const minGroundY = getGroundY(camX, camZ) + 0.75;
  camY = Math.max(minGroundY, Math.min(PHOTO_MAX_ALTITUDE_Y, camY));

  const { yaw, pitch } = computeYawPitchFromLookAt(
    { x: camX, y: camY, z: camZ },
    { x: lookX, y: targetLookY, z: lookZ },
  );
  const focusDistance = computeDistanceToSubject({ x: camX, y: camY, z: camZ }, subject);

  return {
    ...state,
    presetId,
    pos: { x: camX, y: camY, z: camZ },
    yaw,
    pitch,
    roll,
    fov,
    focusDistance,
  };
}

/**
 * Applies smooth free-look rotation deltas from pointer drag.
 */
export function applyPhotoLookDelta(
  state: PhotoModeState,
  deltaX: number,
  deltaY: number,
  sensitivity = 0.0034,
): PhotoModeState {
  return {
    ...state,
    presetId: 'free',
    yaw: state.yaw - deltaX * sensitivity,
    pitch: clampPhotoPitch(state.pitch - deltaY * sensitivity),
  };
}

/**
 * Advances 6-DOF free-roaming camera position along local camera basis vectors while
 * keeping the lens safely inside continent bounds and above mountain terrain.
 */
export function stepPhotoFreeCamera(
  state: PhotoModeState,
  input: PhotoFlightInput,
  dt: number,
  getGroundY: (x: number, z: number) => number,
): PhotoModeState {
  if (!state.active || dt <= 0) return state;

  const fwdMove = (input.forward ? 1 : 0) - (input.backward ? 1 : 0);
  const rightMove = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  const vertMove = (input.up ? 1 : 0) - (input.down ? 1 : 0);

  if (fwdMove === 0 && rightMove === 0 && vertMove === 0) {
    return state;
  }

  const cosPitch = Math.cos(state.pitch);
  const fwdX = -Math.sin(state.yaw) * cosPitch;
  const fwdY = Math.sin(state.pitch);
  const fwdZ = -Math.cos(state.yaw) * cosPitch;

  const rightX = Math.cos(state.yaw);
  const rightZ = -Math.sin(state.yaw);

  let vx = fwdX * fwdMove + rightX * rightMove;
  let vy = fwdY * fwdMove + vertMove;
  let vz = fwdZ * fwdMove + rightZ * rightMove;

  const len = Math.hypot(vx, vy, vz);
  if (len > 0.0001) {
    vx /= len;
    vy /= len;
    vz /= len;
  }

  const speed = state.moveSpeed * (input.fast ? 2.4 : 1.0);
  let nextX = state.pos.x + vx * speed * dt;
  let nextY = state.pos.y + vy * speed * dt;
  let nextZ = state.pos.z + vz * speed * dt;

  const radial = Math.hypot(nextX, nextZ);
  if (radial > PHOTO_MAX_ROAM_RADIUS && radial > 0.001) {
    const scale = PHOTO_MAX_ROAM_RADIUS / radial;
    nextX *= scale;
    nextZ *= scale;
  }

  const floorY = getGroundY(nextX, nextZ) + 0.65;
  nextY = Math.max(floorY, Math.min(PHOTO_MAX_ALTITUDE_Y, nextY));

  return {
    ...state,
    presetId: 'free',
    pos: { x: nextX, y: nextY, z: nextZ },
  };
}

export interface PhotoDofShaderParams {
  enabled: boolean;
  focusDistance: number;
  focalRange: number;
  maxBlurPx: number;
  fStopLabel: string;
}

export function computeDofShaderParams(state: PhotoModeState): PhotoDofShaderParams {
  const aperture = Math.max(0, Math.min(1, state.aperture));
  const maxBlurPx = state.dofEnabled ? Number((aperture * 15.5).toFixed(2)) : 0;
  // Map 0..1 aperture slider cleanly to photographic f-stop readout (f/16 -> f/1.2)
  const fNumber = Math.max(1.2, 16 - aperture * 14.8);
  const fStopLabel = state.dofEnabled ? `f/${fNumber.toFixed(1)}` : 'DOF Off';
  return {
    enabled: state.dofEnabled && aperture > 0.01,
    focusDistance: Math.max(1.5, state.focusDistance),
    focalRange: Math.max(1.5, state.focalRange),
    maxBlurPx,
    fStopLabel,
  };
}

export interface PhotoFilterShaderParams {
  tintRgb: [number, number, number];
  tintStrength: number;
  contrast: number;
  saturation: number;
  warmth: number;
  shadowsTintRgb: [number, number, number];
  highlightsTintRgb: [number, number, number];
  exposure: number;
  vignette: number;
  grain: number;
  letterbox: number;
}

function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpVec3(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): [number, number, number] {
  return [lerpNum(a[0], b[0], t), lerpNum(a[1], b[1], t), lerpNum(a[2], b[2], t)];
}

export function computeFilterShaderParams(state: PhotoModeState): PhotoFilterShaderParams {
  const preset = getPhotoFilterPreset(state.filterId);
  const mixAmt = state.filterId === 'none' ? 0 : Math.max(0, Math.min(1, state.filterIntensity));

  return {
    tintRgb: lerpVec3([1, 1, 1], preset.tintRgb, mixAmt),
    tintStrength: Number((preset.tintStrength * mixAmt).toFixed(3)),
    contrast: Number(lerpNum(1.0, preset.contrast, mixAmt).toFixed(3)),
    saturation: Number(lerpNum(1.0, preset.saturation, mixAmt).toFixed(3)),
    warmth: Number((preset.warmth * mixAmt).toFixed(3)),
    shadowsTintRgb: lerpVec3([1, 1, 1], preset.shadowsTintRgb, mixAmt),
    highlightsTintRgb: lerpVec3([1, 1, 1], preset.highlightsTintRgb, mixAmt),
    exposure: Math.max(0.65, Math.min(1.55, state.exposure)),
    vignette: Math.max(0, Math.min(1, state.vignette)),
    grain: Math.max(0, Math.min(0.45, state.grain)),
    letterbox: state.letterbox ? 1 : 0,
  };
}

export function formatPhotoCaptureStamp(
  subject: Pick<PhotoSubjectPose, 'level' | 'stageTitle' | 'realmName' | 'altitudeMeters' | 'zoneName'>,
  filterId: PhotoFilterId,
): { titleLine: string; detailLine: string; filename: string } {
  const filter = getPhotoFilterPreset(filterId);
  const slug = subject.zoneName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'peaks';
  return {
    titleLine: `SERPENT PEAKS · ${subject.stageTitle.toUpperCase()}`,
    detailLine: `Lv ${subject.level} ${subject.realmName} · ${subject.altitudeMeters}m Altitude · ${subject.zoneName} · ${filter.name}`,
    filename: `serpent-peaks-lv${subject.level}-${subject.altitudeMeters}m-${slug}.png`,
  };
}
