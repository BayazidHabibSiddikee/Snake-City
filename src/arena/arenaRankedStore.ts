import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { sanitizeCallsign } from '../ranking';
import { DEFAULT_ARENA_ELO, clampElo, getArenaRankTier } from './arenaRanked';
import type { ArenaFactionId, ArenaRankedPlayerProfile } from './arenaTypes';

export const ARENA_RANKINGS_COLLECTION = 'arenaRankings';
const LOCAL_RANKED_STORAGE_KEY = 'SERPENT_PEAKS_ARENA_ELO_V1';

export interface LocalArenaRankedProfile extends ArenaRankedPlayerProfile {
  displayName: string;
  kills: number;
  preferredFaction: ArenaFactionId;
  syncedToCloud: boolean;
}

export interface ArenaLadderEntry {
  userId: string;
  displayName: string;
  elo: number;
  peakElo: number;
  rankTier: string;
  matchesPlayed: number;
  wins: number;
  losses: number;
  kills: number;
  preferredFaction: ArenaFactionId;
  updatedAtMs: number;
}

function getOrCreateGuestProfileId(): string {
  const fallback = `guest-${Math.random().toString(36).slice(2, 10)}`;
  try {
    const raw = window.localStorage?.getItem(LOCAL_RANKED_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LocalArenaRankedProfile>;
      if (typeof parsed.profileId === 'string' && /^[a-zA-Z0-9_-]{4,96}$/.test(parsed.profileId)) {
        return parsed.profileId;
      }
    }
  } catch {
    // ignore storage errors
  }
  return fallback;
}

export function loadLocalArenaRankedProfile(): LocalArenaRankedProfile {
  const uid = auth?.currentUser?.uid;
  const fallbackId = uid ?? getOrCreateGuestProfileId();
  const base: LocalArenaRankedProfile = {
    profileId: fallbackId,
    displayName: sanitizeCallsign(auth?.currentUser?.displayName || 'Cultivator'),
    elo: DEFAULT_ARENA_ELO,
    peakElo: DEFAULT_ARENA_ELO,
    matchesPlayed: 0,
    wins: 0,
    losses: 0,
    kills: 0,
    preferredFaction: 'human',
    rankTier: getArenaRankTier(DEFAULT_ARENA_ELO).label,
    syncedToCloud: false,
  };

  try {
    const raw = window.localStorage?.getItem(LOCAL_RANKED_STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<LocalArenaRankedProfile>;
    const elo = clampElo(typeof parsed.elo === 'number' ? parsed.elo : DEFAULT_ARENA_ELO);
    const peakElo = Math.max(
      elo,
      clampElo(typeof parsed.peakElo === 'number' ? parsed.peakElo : elo),
    );
    const matchesPlayed =
      typeof parsed.matchesPlayed === 'number' && Number.isFinite(parsed.matchesPlayed)
        ? Math.max(0, Math.min(100_000, Math.round(parsed.matchesPlayed)))
        : 0;
    const wins =
      typeof parsed.wins === 'number' && Number.isFinite(parsed.wins)
        ? Math.max(0, Math.min(100_000, Math.round(parsed.wins)))
        : 0;
    const losses =
      typeof parsed.losses === 'number' && Number.isFinite(parsed.losses)
        ? Math.max(0, Math.min(100_000, Math.round(parsed.losses)))
        : 0;
    const kills =
      typeof parsed.kills === 'number' && Number.isFinite(parsed.kills)
        ? Math.max(0, Math.min(500_000, Math.round(parsed.kills)))
        : 0;

    return {
      profileId: uid ?? (typeof parsed.profileId === 'string' ? parsed.profileId : fallbackId),
      displayName: sanitizeCallsign(parsed.displayName || base.displayName),
      elo,
      peakElo,
      matchesPlayed,
      wins,
      losses,
      kills,
      preferredFaction: parsed.preferredFaction === 'soul_hall' ? 'soul_hall' : 'human',
      rankTier: getArenaRankTier(elo).label,
      syncedToCloud: Boolean(parsed.syncedToCloud),
    };
  } catch {
    return base;
  }
}

export function saveLocalArenaRankedProfile(profile: LocalArenaRankedProfile): void {
  try {
    window.localStorage?.setItem(LOCAL_RANKED_STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // ignore storage quota errors
  }
}

function timestampToMs(val: unknown): number {
  if (val && typeof (val as Timestamp).toMillis === 'function') {
    return (val as Timestamp).toMillis();
  }
  return Date.now();
}

export async function syncArenaRankedProfileFromFirestore(
  localFallback: LocalArenaRankedProfile,
): Promise<LocalArenaRankedProfile> {
  const user = auth?.currentUser;
  if (!db || !user || !user.emailVerified) {
    return localFallback;
  }

  const path = `${ARENA_RANKINGS_COLLECTION}/${user.uid}`;
  try {
    const snap = await getDoc(doc(db, ARENA_RANKINGS_COLLECTION, user.uid));
    if (!snap.exists()) {
      return { ...localFallback, profileId: user.uid };
    }
    const d = snap.data();
    const elo = clampElo(typeof d.elo === 'number' ? d.elo : localFallback.elo);
    const peakElo = Math.max(
      elo,
      clampElo(typeof d.peakElo === 'number' ? d.peakElo : elo),
    );
    const merged: LocalArenaRankedProfile = {
      profileId: user.uid,
      displayName: sanitizeCallsign(typeof d.displayName === 'string' ? d.displayName : localFallback.displayName),
      elo,
      peakElo,
      matchesPlayed:
        typeof d.matchesPlayed === 'number' ? Math.max(0, Math.round(d.matchesPlayed)) : localFallback.matchesPlayed,
      wins: typeof d.wins === 'number' ? Math.max(0, Math.round(d.wins)) : localFallback.wins,
      losses: typeof d.losses === 'number' ? Math.max(0, Math.round(d.losses)) : localFallback.losses,
      kills: typeof d.kills === 'number' ? Math.max(0, Math.round(d.kills)) : localFallback.kills,
      preferredFaction: d.preferredFaction === 'soul_hall' ? 'soul_hall' : 'human',
      rankTier: getArenaRankTier(elo).label,
      syncedToCloud: true,
    };
    saveLocalArenaRankedProfile(merged);
    return merged;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function persistArenaRankedProfileToFirestore(
  profile: LocalArenaRankedProfile,
): Promise<LocalArenaRankedProfile> {
  const user = auth?.currentUser;
  if (!db || !user || !user.emailVerified) {
    return profile;
  }

  const safeElo = clampElo(profile.elo);
  const safePeak = Math.max(safeElo, clampElo(profile.peakElo));
  const safeMatches = Math.max(0, Math.min(100_000, Math.round(profile.matchesPlayed)));
  const safeWins = Math.max(0, Math.min(100_000, Math.round(profile.wins)));
  const safeLosses = Math.max(0, Math.min(100_000, Math.round(profile.losses)));
  const safeKills = Math.max(0, Math.min(500_000, Math.round(profile.kills)));
  const rankTier = getArenaRankTier(safeElo).label.slice(0, 32);
  const displayName = sanitizeCallsign(profile.displayName);
  const preferredFaction: ArenaFactionId =
    profile.preferredFaction === 'soul_hall' ? 'soul_hall' : 'human';

  const docRef = doc(db, ARENA_RANKINGS_COLLECTION, user.uid);
  const path = `${ARENA_RANKINGS_COLLECTION}/${user.uid}`;

  try {
    const snap = await getDoc(docRef);
    if (!snap.exists()) {
      await setDoc(docRef, {
        userId: user.uid,
        displayName,
        elo: safeElo,
        peakElo: safePeak,
        rankTier,
        matchesPlayed: safeMatches,
        wins: safeWins,
        losses: safeLosses,
        kills: safeKills,
        preferredFaction,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const existingData = snap.data();
      const prevMatches =
        typeof existingData.matchesPlayed === 'number'
          ? Math.max(0, Math.round(existingData.matchesPlayed))
          : 0;
      const clampedMatches = Math.max(prevMatches, Math.min(prevMatches + 20, safeMatches));
      await updateDoc(docRef, {
        displayName,
        elo: safeElo,
        peakElo: safePeak,
        rankTier,
        matchesPlayed: clampedMatches,
        wins: safeWins,
        losses: safeLosses,
        kills: safeKills,
        preferredFaction,
        updatedAt: serverTimestamp(),
      });
    }

    const saved: LocalArenaRankedProfile = {
      ...profile,
      profileId: user.uid,
      displayName,
      elo: safeElo,
      peakElo: safePeak,
      rankTier,
      matchesPlayed: safeMatches,
      wins: safeWins,
      losses: safeLosses,
      kills: safeKills,
      preferredFaction,
      syncedToCloud: true,
    };
    saveLocalArenaRankedProfile(saved);
    return saved;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchArenaRankedLadder(maxRows = 25): Promise<ArenaLadderEntry[]> {
  if (!db) return [];
  const safeLimit = Math.max(1, Math.min(100, Math.round(maxRows)));
  try {
    const q = query(
      collection(db, ARENA_RANKINGS_COLLECTION),
      where('elo', '>=', 400),
      orderBy('elo', 'desc'),
      limit(safeLimit),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      const elo = clampElo(typeof data.elo === 'number' ? data.elo : DEFAULT_ARENA_ELO);
      return {
        userId: typeof data.userId === 'string' ? data.userId : d.id,
        displayName: typeof data.displayName === 'string' ? data.displayName : 'Cultivator',
        elo,
        peakElo: clampElo(typeof data.peakElo === 'number' ? data.peakElo : elo),
        rankTier: typeof data.rankTier === 'string' ? data.rankTier : getArenaRankTier(elo).label,
        matchesPlayed: typeof data.matchesPlayed === 'number' ? Math.round(data.matchesPlayed) : 0,
        wins: typeof data.wins === 'number' ? Math.round(data.wins) : 0,
        losses: typeof data.losses === 'number' ? Math.round(data.losses) : 0,
        kills: typeof data.kills === 'number' ? Math.round(data.kills) : 0,
        preferredFaction: data.preferredFaction === 'soul_hall' ? 'soul_hall' : 'human',
        updatedAtMs: timestampToMs(data.updatedAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, ARENA_RANKINGS_COLLECTION);
  }
}
