import type { BeastKind, BestiaryEntryId, BiomeId } from './types.ts';

export type BeastDiscoveryKind = 'sighted' | 'cataloged';
export type BeastDiscoveryThreatRating = 'common' | 'elite' | 'legendary';

/**
 * World-space visual discovery distance (meters) at which approaching an uncharted
 * beast registers a first sighting and triggers the animated Bestiary pop-up.
 */
export const BEAST_DISCOVERY_SIGHT_RADIUS = 44;

export const BEAST_DISCOVERY_AUTO_HIDE_MS = 7400;
export const BEAST_DISCOVERY_RESUME_HIDE_MS = 2600;

export interface BeastDiscoveryNotice {
  speciesId: BestiaryEntryId;
  kind: BeastKind;
  biome: BiomeId;
  name: string;
  epithet: string;
  classification: string;
  habitat: string;
  portraitUrl: string;
  portraitToneClass: string;
  threatRating: BeastDiscoveryThreatRating;
  threatLabel: 'Common' | 'Elite' | 'Legendary';
  isBoss: boolean;
  discoveryKind: BeastDiscoveryKind;
  discoveredCount: number;
  sightedCount: number;
  totalSpeciesCount: number;
  accentHex: string;
}

export interface BeastDiscoveryCopy {
  kicker: string;
  subtitle: string;
  ctaLabel: string;
}

export type BeastDiscoveryEnqueueAction =
  | 'present_now'
  | 'upgrade_active'
  | 'queued'
  | 'ignored';

export interface BeastDiscoveryEnqueueResult {
  nextActive: BeastDiscoveryNotice | null;
  nextQueue: BeastDiscoveryNotice[];
  action: BeastDiscoveryEnqueueAction;
}

/**
 * Resolves the signature accent hue for a discovered beast's notification frame.
 */
export function getBeastDiscoveryAccentHex(
  threatRating: BeastDiscoveryThreatRating,
  isBoss: boolean,
): string {
  if (threatRating === 'legendary' || isBoss) return '#f2c14e';
  if (threatRating === 'elite') return '#c084fc';
  return '#3de095';
}

/**
 * Builds crisp, scannable copy directing the player to open the Bestiary for more info.
 */
export function formatBeastDiscoveryCopy(notice: BeastDiscoveryNotice): BeastDiscoveryCopy {
  const total = Math.max(1, notice.totalSpeciesCount);
  if (notice.discoveryKind === 'cataloged') {
    return {
      kicker: `Bestiary Entry Unlocked · ${notice.discoveredCount} / ${total}`,
      subtitle: `${notice.epithet} · Full Lore & Stats Ready`,
      ctaLabel: 'Learn More in Bestiary (K) ›',
    };
  }
  return {
    kicker: `New Beast Discovered · ${notice.sightedCount} / ${total}`,
    subtitle: `${notice.classification} · ${notice.threatLabel} Threat`,
    ctaLabel: 'Open Bestiary to Learn More (K) ›',
  };
}

/**
 * Pure queue/deduplication state reducer for Beast Discovery pop-ups.
 * - Ignores duplicate `(speciesId, discoveryKind)` notices already active or queued.
 * - Upgrades an active or queued `'sighted'` notice to `'cataloged'` in place when the
 *   player vanquishes the creature right after first sighting it.
 */
export function enqueueBeastDiscoveryNotice(
  active: BeastDiscoveryNotice | null,
  queue: readonly BeastDiscoveryNotice[],
  incoming: BeastDiscoveryNotice,
): BeastDiscoveryEnqueueResult {
  const nextQueue = [...queue];

  if (active && active.speciesId === incoming.speciesId) {
    if (active.discoveryKind === incoming.discoveryKind) {
      return { nextActive: active, nextQueue, action: 'ignored' };
    }
    if (active.discoveryKind === 'sighted' && incoming.discoveryKind === 'cataloged') {
      return { nextActive: incoming, nextQueue, action: 'upgrade_active' };
    }
    // Never downgrade an active 'cataloged' banner back to 'sighted'
    return { nextActive: active, nextQueue, action: 'ignored' };
  }

  const queuedIdx = nextQueue.findIndex((item) => item.speciesId === incoming.speciesId);
  if (queuedIdx >= 0) {
    const existing = nextQueue[queuedIdx];
    if (existing.discoveryKind === incoming.discoveryKind) {
      return { nextActive: active, nextQueue, action: 'ignored' };
    }
    if (existing.discoveryKind === 'sighted' && incoming.discoveryKind === 'cataloged') {
      nextQueue[queuedIdx] = incoming;
      return { nextActive: active, nextQueue, action: 'queued' };
    }
    return { nextActive: active, nextQueue, action: 'ignored' };
  }

  if (!active) {
    return { nextActive: incoming, nextQueue, action: 'present_now' };
  }

  nextQueue.push(incoming);
  return { nextActive: active, nextQueue, action: 'queued' };
}
