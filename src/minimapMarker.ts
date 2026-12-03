import { WORLD_LANDMARKS } from './terrain.ts';
import {
  WORLD_PLAY_RADIUS,
  type MinimapPersistentMarker,
  type PersistentMarkerPin,
} from './types.ts';

export const PERSISTENT_MARKER_STORAGE_KEY = 'SERPENT_PEAKS_PERSISTENT_MARKER_V1';
export const MINIMAP_MAP_ZOOM = 0.54;
export const PERSISTENT_MARKER_ARRIVAL_RADIUS = 11;
export const PERSISTENT_MARKER_REMOVE_HIT_RADIUS_PX = 14;
export const PERSISTENT_MARKER_DEFAULT_REF_RANGE = 180;
export const PERSISTENT_MARKER_DEFAULT_LABEL = 'Marker';
export const PERSISTENT_MARKER_MAX_LABEL_LENGTH = 20;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface MinimapTransformInput {
  canvasWidth: number;
  canvasHeight: number;
  headX: number;
  headZ: number;
  heading: number;
  mapZoom?: number;
}

export interface ProjectedMinimapPoint {
  pixelX: number;
  pixelY: number;
  localX: number;
  localZ: number;
  rawLocalX: number;
  rawLocalZ: number;
  isClamped: boolean;
  distancePx: number;
}

function getDefaultStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Clamps world coordinates safely inside the playable mountain boundary.
 */
export function clampMarkerToPlayableWorld(
  x: number,
  z: number,
  maxRadius = WORLD_PLAY_RADIUS - 2,
): { x: number; z: number } {
  const safeX = Number.isFinite(x) ? x : 0;
  const safeZ = Number.isFinite(z) ? z : 0;
  const limit = Math.max(10, maxRadius);
  const dist = Math.hypot(safeX, safeZ);
  if (dist <= limit) {
    return { x: safeX, z: safeZ };
  }
  const scale = limit / dist;
  return {
    x: safeX * scale,
    z: safeZ * scale,
  };
}

/**
 * Converts a click position in minimap canvas pixel space into world (x, z) coordinates,
 * inverting the rotating circular radar transform (`rot = heading - Math.PI`).
 * Returns `null` if the click falls outside the circular radar disc.
 */
export function minimapPixelToWorld(
  input: MinimapTransformInput & {
    pixelX: number;
    pixelY: number;
    maxWorldRadius?: number;
  },
): { x: number; z: number } | null {
  const {
    pixelX,
    pixelY,
    canvasWidth,
    canvasHeight,
    headX,
    headZ,
    heading,
    mapZoom = MINIMAP_MAP_ZOOM,
    maxWorldRadius = WORLD_PLAY_RADIUS - 2,
  } = input;

  if (
    !Number.isFinite(pixelX) ||
    !Number.isFinite(pixelY) ||
    canvasWidth <= 8 ||
    canvasHeight <= 8 ||
    mapZoom <= 0
  ) {
    return null;
  }

  const cx = canvasWidth / 2;
  const cy = canvasHeight / 2;
  const radius = Math.min(canvasWidth, canvasHeight) / 2 - 4;
  const dx = pixelX - cx;
  const dy = pixelY - cy;

  if (Math.hypot(dx, dy) > radius) {
    return null;
  }

  const rot = heading - Math.PI;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const localX = dx * cos + dy * sin;
  const localZ = -dx * sin + dy * cos;

  const worldX = headX + localX / mapZoom;
  const worldZ = headZ + localZ / mapZoom;
  return clampMarkerToPlayableWorld(worldX, worldZ, maxWorldRadius);
}

/**
 * Projects a world (x, z) point onto the rotating minimap canvas pixel coordinates,
 * matching the exact rim-clamping used when rendering off-radar markers.
 */
export function worldToMinimapPixel(
  input: MinimapTransformInput & {
    worldX: number;
    worldZ: number;
    rimPaddingPx?: number;
  },
): ProjectedMinimapPoint {
  const {
    worldX,
    worldZ,
    canvasWidth,
    canvasHeight,
    headX,
    headZ,
    heading,
    mapZoom = MINIMAP_MAP_ZOOM,
    rimPaddingPx = 7,
  } = input;

  const cx = canvasWidth / 2;
  const cy = canvasHeight / 2;
  const radius = Math.min(canvasWidth, canvasHeight) / 2 - 4;
  const rawLocalX = (worldX - headX) * mapZoom;
  const rawLocalZ = (worldZ - headZ) * mapZoom;
  const distancePx = Math.hypot(rawLocalX, rawLocalZ);
  const maxRim = Math.max(4, radius - rimPaddingPx);
  const isClamped = distancePx > maxRim;
  const localX = isClamped && distancePx > 0 ? (rawLocalX / distancePx) * maxRim : rawLocalX;
  const localZ = isClamped && distancePx > 0 ? (rawLocalZ / distancePx) * maxRim : rawLocalZ;

  const rot = heading - Math.PI;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const screenDx = localX * cos - localZ * sin;
  const screenDy = localX * sin + localZ * cos;

  return {
    pixelX: cx + screenDx,
    pixelY: cy + screenDy,
    localX,
    localZ,
    rawLocalX,
    rawLocalZ,
    isClamped,
    distancePx,
  };
}

/**
 * Hit-tests whether a right-click on the minimap landed directly on an existing marker pin
 * (either inside the disc or clamped to its rim) so right-clicking the pin toggles it off.
 */
export function isClickNearMinimapMarker(
  input: MinimapTransformInput & {
    pixelX: number;
    pixelY: number;
    marker: { x: number; z: number };
    hitRadiusPx?: number;
  },
): boolean {
  const projected = worldToMinimapPixel({
    canvasWidth: input.canvasWidth,
    canvasHeight: input.canvasHeight,
    headX: input.headX,
    headZ: input.headZ,
    heading: input.heading,
    mapZoom: input.mapZoom,
    worldX: input.marker.x,
    worldZ: input.marker.z,
  });
  const hitRadius = input.hitRadiusPx ?? PERSISTENT_MARKER_REMOVE_HIT_RADIUS_PX;
  return Math.hypot(input.pixelX - projected.pixelX, input.pixelY - projected.pixelY) <= hitRadius;
}

/**
 * Returns true once the player's serpent head enters the marker's arrival radius.
 */
export function hasReachedPersistentMarker(
  marker: { x: number; z: number },
  playerX: number,
  playerZ: number,
  arrivalRadius = PERSISTENT_MARKER_ARRIVAL_RADIUS,
): boolean {
  if (!Number.isFinite(playerX) || !Number.isFinite(playerZ)) return false;
  return Math.hypot(marker.x - playerX, marker.z - playerZ) <= Math.max(1, arrivalRadius);
}

/**
 * Computes normalized approach progress in [0, 1] for the Marker Distance indicator bar,
 * rising smoothly toward 1.0 as the serpent closes in on the pinned destination.
 */
export function computePersistentMarkerProximity(
  distance: number,
  initialDistance?: number,
  arrivalRadius = PERSISTENT_MARKER_ARRIVAL_RADIUS,
): number {
  if (!Number.isFinite(distance)) return 0;
  const safeArrival = Math.max(1, arrivalRadius);
  if (distance <= safeArrival) return 1;
  const refSpan = Math.max(
    80,
    Number.isFinite(initialDistance) && (initialDistance as number) > safeArrival
      ? (initialDistance as number)
      : PERSISTENT_MARKER_DEFAULT_REF_RANGE,
  );
  const effectiveSpan = Math.max(1, refSpan - safeArrival);
  const raw = 1 - (distance - safeArrival) / effectiveSpan;
  return Number(Math.max(0, Math.min(1, raw)).toFixed(4));
}

/**
 * Formats the live distance readout shown in the Top HUD Marker Distance indicator.
 */
export function formatMarkerDistanceReadout(
  distanceMeters: number,
  arrivalRadius = PERSISTENT_MARKER_ARRIVAL_RADIUS,
): string {
  const safeMeters = Number.isFinite(distanceMeters) ? Math.max(0, Math.round(distanceMeters)) : 0;
  if (safeMeters <= arrivalRadius + 3) return 'ARRIVING';
  return `${safeMeters}m`;
}

/**
 * Sanitizes and truncates a user-provided short marker label.
 * Returns `undefined` when empty/blank so callers can apply a fallback.
 */
export function sanitizeMarkerLabel(raw?: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, PERSISTENT_MARKER_MAX_LABEL_LENGTH).trim() || undefined;
}

/**
 * Computes relative bearing in radians (-PI..PI) from the player's current heading
 * toward a world target coordinate, matching the HUD compass arrow convention.
 */
export function computeRelativeBearing(
  fromX: number,
  fromZ: number,
  heading: number,
  targetX: number,
  targetZ: number,
): number {
  const dx = targetX - fromX;
  const dz = targetZ - fromZ;
  if (
    !Number.isFinite(dx) ||
    !Number.isFinite(dz) ||
    !Number.isFinite(heading) ||
    (dx === 0 && dz === 0)
  ) {
    return 0;
  }
  const worldAngle = Math.atan2(dx, dz);
  return ((heading - worldAngle + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
}

/**
 * Formats the compact live distance badge rendered directly on the minimap marker pin.
 */
export function formatPinBadgeText(
  distanceMeters: number,
  arrivalRadius = PERSISTENT_MARKER_ARRIVAL_RADIUS,
  label?: string,
): string {
  const safeMeters = Number.isFinite(distanceMeters) ? Math.max(0, Math.round(distanceMeters)) : 0;
  const distPart = safeMeters <= arrivalRadius + 3 ? 'NEAR' : `${safeMeters}m`;
  const cleanLabel = sanitizeMarkerLabel(label);
  if (!cleanLabel) return distPart;
  const compact = cleanLabel.length > 10 ? `${cleanLabel.slice(0, 9)}…` : cleanLabel;
  return `${compact} · ${distPart}`;
}

/**
 * Resolves a concise landmark or compass region name for a pinned world coordinate.
 */
export function resolveMarkerDestinationLabel(x: number, z: number): string {
  let nearestName: string | null = null;
  let nearestDist = Infinity;
  for (const lm of WORLD_LANDMARKS) {
    const d = Math.hypot(x - lm.x, z - lm.z);
    if (d < nearestDist) {
      nearestDist = d;
      nearestName = lm.name;
    }
  }
  if (nearestName && nearestDist <= 44) {
    return nearestName;
  }

  const distFromCenter = Math.hypot(x, z);
  if (distFromCenter <= 38) {
    return 'Central Valley';
  }

  // World coordinate convention: -Z is North, +Z is South, +X is East, -X is West
  const ns = z < -28 ? 'North' : z > 28 ? 'South' : '';
  const ew = x > 28 ? 'East' : x < -28 ? 'West' : '';
  const compass = ns && ew ? `${ns}-${ew}` : ns || ew || 'Highland';
  const band = distFromCenter >= 210 ? 'Peaks' : distFromCenter >= 115 ? 'Highlands' : 'Ridge';
  return `${compass} ${band}`;
}

/**
 * Builds the snapshot payload included in `MinimapSnapshot.persistentMarker` and `HudSnapshot.persistentMarker`.
 */
export function buildMinimapPersistentMarker(
  marker: PersistentMarkerPin | null,
  playerX: number,
  playerZ: number,
  playerHeading = 0,
  arrivalRadius = PERSISTENT_MARKER_ARRIVAL_RADIUS,
): MinimapPersistentMarker | null {
  if (!marker) return null;
  const distance = Math.hypot(marker.x - playerX, marker.z - playerZ);
  const distanceMeters = Math.max(0, Math.round(distance));
  const bearing = computeRelativeBearing(playerX, playerZ, playerHeading, marker.x, marker.z);
  const proximityFrac = computePersistentMarkerProximity(
    distance,
    marker.initialDistance,
    arrivalRadius,
  );
  const cleanLabel = sanitizeMarkerLabel(marker.label);
  const destinationLabel = cleanLabel || resolveMarkerDestinationLabel(marker.x, marker.z);
  return {
    x: marker.x,
    z: marker.z,
    distance,
    distanceMeters,
    bearing,
    proximityFrac,
    arrivalRadius,
    destinationLabel,
    label: cleanLabel,
  };
}

/**
 * Formats the concise minimap caption text shown while a Persistent Marker is active.
 */
export function formatPersistentMarkerCaption(marker: MinimapPersistentMarker): string {
  const readout = formatMarkerDistanceReadout(marker.distanceMeters, marker.arrivalRadius);
  const cleanLabel = sanitizeMarkerLabel(marker.label);
  if (!cleanLabel) {
    return `📍 PIN · ${readout} ×`;
  }
  const compact = cleanLabel.length > 14 ? `${cleanLabel.slice(0, 13)}…` : cleanLabel;
  return `📍 ${compact} · ${readout} ×`;
}

export function loadPersistentMarker(storage: StorageLike | null = getDefaultStorage()): PersistentMarkerPin | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(PERSISTENT_MARKER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistentMarkerPin> | null;
    if (
      !parsed ||
      typeof parsed.x !== 'number' ||
      typeof parsed.z !== 'number' ||
      !Number.isFinite(parsed.x) ||
      !Number.isFinite(parsed.z)
    ) {
      return null;
    }
    const clamped = clampMarkerToPlayableWorld(parsed.x, parsed.z);
    const cleanLabel = sanitizeMarkerLabel(parsed.label);
    return {
      x: clamped.x,
      z: clamped.z,
      createdAt:
        typeof parsed.createdAt === 'number' && Number.isFinite(parsed.createdAt)
          ? parsed.createdAt
          : Date.now(),
      initialDistance:
        typeof parsed.initialDistance === 'number' &&
        Number.isFinite(parsed.initialDistance) &&
        parsed.initialDistance > 0
          ? parsed.initialDistance
          : undefined,
      ...(cleanLabel ? { label: cleanLabel } : {}),
    };
  } catch {
    return null;
  }
}

export function savePersistentMarker(
  marker: PersistentMarkerPin,
  storage: StorageLike | null = getDefaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    const clamped = clampMarkerToPlayableWorld(marker.x, marker.z);
    const cleanLabel = sanitizeMarkerLabel(marker.label);
    const payload: PersistentMarkerPin = {
      x: Number(clamped.x.toFixed(2)),
      z: Number(clamped.z.toFixed(2)),
      createdAt: Number.isFinite(marker.createdAt) ? marker.createdAt : Date.now(),
      ...(typeof marker.initialDistance === 'number' &&
      Number.isFinite(marker.initialDistance) &&
      marker.initialDistance > 0
        ? { initialDistance: Number(marker.initialDistance.toFixed(1)) }
        : {}),
      ...(cleanLabel ? { label: cleanLabel } : {}),
    };
    storage.setItem(PERSISTENT_MARKER_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function clearSavedPersistentMarker(
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(PERSISTENT_MARKER_STORAGE_KEY);
  } catch {
    // ignore storage restrictions
  }
}
