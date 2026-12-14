import {
  ARENA_FACTIONS,
  MAX_ARENA_PLAYERS,
  type ArenaEloUpdate,
  type ArenaFactionId,
  type ArenaFighterState,
  type ArenaLobbyBalanceSummary,
  type ArenaMatchMode,
  type ArenaMatchState,
} from './arenaTypes.ts';

export const DEFAULT_ARENA_ELO = 1200;
export const MIN_ARENA_ELO = 400;
export const MAX_ARENA_ELO = 3200;

export interface ArenaRankTierInfo {
  id: string;
  label: string;
  minElo: number;
  accentHex: string;
}

export const ARENA_RANK_TIERS: readonly ArenaRankTierInfo[] = [
  { id: 'celestial', label: 'Celestial Dou Di', minElo: 1800, accentHex: '#f2c14e' },
  { id: 'sovereign', label: 'Azure Sovereign', minElo: 1600, accentHex: '#38e8ff' },
  { id: 'master', label: 'Crimson Master', minElo: 1400, accentHex: '#fb7185' },
  { id: 'adept', label: 'Jade Adept', minElo: 1200, accentHex: '#3de095' },
  { id: 'disciple', label: 'Bronze Disciple', minElo: 1000, accentHex: '#d97706' },
  { id: 'initiate', label: 'Mountain Initiate', minElo: 0, accentHex: '#94a3b8' },
];

export function clampElo(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_ARENA_ELO;
  return Math.max(MIN_ARENA_ELO, Math.min(MAX_ARENA_ELO, Math.round(raw)));
}

export function getArenaRankTier(elo: number): ArenaRankTierInfo {
  const safe = clampElo(elo);
  for (const tier of ARENA_RANK_TIERS) {
    if (safe >= tier.minElo) return tier;
  }
  return ARENA_RANK_TIERS[ARENA_RANK_TIERS.length - 1];
}

export function expectedEloScore(ratingA: number, ratingB: number): number {
  return 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
}

export function getEloKFactor(elo: number, matchesPlayed: number): number {
  if (matchesPlayed < 10) return 40;
  if (elo >= 2000) return 20;
  return 32;
}

export interface RankedParticipantStats {
  profileId?: string;
  elo: number;
  matchesPlayed: number;
}

function compareFfaPlacement(a: ArenaFighterState, b: ArenaFighterState): number {
  if (a.alive !== b.alive) return Number(b.alive) - Number(a.alive);
  if (a.kills !== b.kills) return b.kills - a.kills;
  if (a.damageDealt !== b.damageDealt) return b.damageDealt - a.damageDealt;
  return b.hp / b.maxHp - a.hp / a.maxHp;
}

function areFfaFightersTied(a: ArenaFighterState, b: ArenaFighterState): boolean {
  return (
    a.alive === b.alive &&
    a.kills === b.kills &&
    a.damageDealt === b.damageDealt &&
    Math.abs(a.hp / a.maxHp - b.hp / b.maxHp) < 0.002
  );
}

/**
 * Computes deterministic Elo rating updates for finished 2–8 player matches
 * across both Free-For-All and Faction War modes.
 */
function isStatsMap(
  value: ReadonlyMap<string, RankedParticipantStats> | Record<string, RankedParticipantStats>,
): value is ReadonlyMap<string, RankedParticipantStats> {
  return 'get' in value && typeof value.get === 'function';
}

export function computeRankedEloUpdates(
  match: ArenaMatchState,
  statsByFighterId: ReadonlyMap<string, RankedParticipantStats> | Record<string, RankedParticipantStats>,
): ArenaEloUpdate[] {
  const fighters = match.fighters;
  const n = fighters.length;
  if (n < 2) return [];

  const lookup = (id: string, fallbackElo?: number): RankedParticipantStats => {
    const rec = isStatsMap(statsByFighterId)
      ? statsByFighterId.get(id)
      : statsByFighterId[id];
    return {
      profileId: rec?.profileId ?? id,
      elo: clampElo(rec?.elo ?? fallbackElo ?? DEFAULT_ARENA_ELO),
      matchesPlayed: Math.max(0, Math.round(rec?.matchesPlayed ?? 0)),
    };
  };

  // Rank order for placement display
  const ordered = fighters.slice().sort((a, b) => {
    if (match.matchMode === 'faction' && match.winnerFaction) {
      const aWon = a.faction === match.winnerFaction ? 1 : 0;
      const bWon = b.faction === match.winnerFaction ? 1 : 0;
      if (aWon !== bWon) return bWon - aWon;
    }
    return compareFfaPlacement(a, b);
  });
  const placementBySlot = new Map<number, number>();
  ordered.forEach((f, idx) => {
    placementBySlot.set(f.slot, idx + 1);
  });

  if (match.matchMode === 'faction') {
    const humans = fighters.filter((f) => f.faction === 'human');
    const souls = fighters.filter((f) => f.faction === 'soul_hall');
    if (humans.length > 0 && souls.length > 0) {
      const humanAvg =
        humans.reduce((acc, f) => acc + lookup(f.id, f.elo).elo, 0) / humans.length;
      const soulAvg =
        souls.reduce((acc, f) => acc + lookup(f.id, f.elo).elo, 0) / souls.length;

      const humanActual =
        match.winnerSlot === 'draw' || !match.winnerFaction
          ? 0.5
          : match.winnerFaction === 'human'
            ? 1
            : 0;
      const soulActual = 1 - humanActual;

      return fighters.map((f) => {
        const st = lookup(f.id, f.elo);
        const enemyAvg = f.faction === 'human' ? soulAvg : humanAvg;
        const actual = f.faction === 'human' ? humanActual : soulActual;
        const expected = expectedEloScore(st.elo, enemyAvg);
        const k = getEloKFactor(st.elo, st.matchesPlayed);
        const rawDelta = Math.round(k * (actual - expected));
        const newElo = clampElo(st.elo + rawDelta);
        const tier = getArenaRankTier(newElo);
        return {
          slot: f.slot,
          id: f.id,
          profileId: st.profileId ?? f.id,
          name: f.name,
          faction: f.faction,
          placement: placementBySlot.get(f.slot) ?? f.slot + 1,
          oldElo: st.elo,
          newElo,
          delta: newElo - st.elo,
          tierLabel: tier.label,
        };
      });
    }
  }

  // Free-For-All pairwise Elo scaled smoothly by lobby size (1.0x at 2P up to 1.6x at 8P)
  const scaleMultiplier = Math.min(1.6, 1 + (n - 2) * 0.1);
  const rankIdxBySlot = new Map<number, number>();
  ordered.forEach((f, idx) => rankIdxBySlot.set(f.slot, idx));

  return fighters.map((fi) => {
    const sti = lookup(fi.id, fi.elo);
    const k = getEloKFactor(sti.elo, sti.matchesPlayed);
    let netDeltaSum = 0;

    for (const fj of fighters) {
      if (fj.slot === fi.slot) continue;
      const stj = lookup(fj.id, fj.elo);
      const expected = expectedEloScore(sti.elo, stj.elo);
      let actual: number;
      if (match.winnerSlot === 'draw' || areFfaFightersTied(fi, fj)) {
        actual = 0.5;
      } else {
        const ri = rankIdxBySlot.get(fi.slot) ?? fi.slot;
        const rj = rankIdxBySlot.get(fj.slot) ?? fj.slot;
        actual = ri < rj ? 1 : 0;
      }
      netDeltaSum += actual - expected;
    }

    const rawDelta = Math.round((k * scaleMultiplier * netDeltaSum) / (n - 1));
    const newElo = clampElo(sti.elo + rawDelta);
    const tier = getArenaRankTier(newElo);
    return {
      slot: fi.slot,
      id: fi.id,
      profileId: sti.profileId ?? fi.id,
      name: fi.name,
      faction: fi.faction,
      placement: placementBySlot.get(fi.slot) ?? fi.slot + 1,
      oldElo: sti.elo,
      newElo,
      delta: newElo - sti.elo,
      tierLabel: tier.label,
    };
  });
}

export interface LobbyBalanceInputPlayer {
  id: string;
  name: string;
  elo: number;
  preferredFaction: ArenaFactionId;
}

export interface BalancedLobbyParticipant {
  id: string;
  slot: number;
  faction: ArenaFactionId;
  elo: number;
}

export interface BalancedLobbyResult {
  assignments: BalancedLobbyParticipant[];
  summary: ArenaLobbyBalanceSummary;
}

/**
 * Dynamically balances 1–8 participants into optimal Faction War teams or
 * snake-seeded FFA spawn slots to maximize competitive fairness.
 */
export function balanceLobbyParticipants(
  players: readonly LobbyBalanceInputPlayer[],
  matchMode: ArenaMatchMode,
): BalancedLobbyResult {
  const count = Math.min(MAX_ARENA_PLAYERS, players.length);
  const sliced = players.slice(0, count).map((p) => ({
    ...p,
    elo: clampElo(p.elo),
  }));

  if (count === 0) {
    return {
      assignments: [],
      summary: {
        averageElo: DEFAULT_ARENA_ELO,
        eloSpread: 0,
        humanAvgElo: null,
        soulAvgElo: null,
        teamEloDiff: null,
        balancePercent: 100,
        summaryText: 'Waiting for warriors',
      },
    };
  }

  const elos = sliced.map((p) => p.elo);
  const avgElo = Math.round(elos.reduce((a, b) => a + b, 0) / count);
  const eloSpread = Math.max(...elos) - Math.min(...elos);

  if (count === 1) {
    return {
      assignments: [
        {
          id: sliced[0].id,
          slot: 0,
          faction: sliced[0].preferredFaction,
          elo: sliced[0].elo,
        },
      ],
      summary: {
        averageElo: avgElo,
        eloSpread: 0,
        humanAvgElo: matchMode === 'faction' && sliced[0].preferredFaction === 'human' ? avgElo : null,
        soulAvgElo: matchMode === 'faction' && sliced[0].preferredFaction === 'soul_hall' ? avgElo : null,
        teamEloDiff: null,
        balancePercent: 100,
        summaryText: `1P Lobby · ${avgElo} Avg Elo`,
      },
    };
  }

  if (matchMode === 'faction') {
    const humanTargetSize = Math.ceil(count / 2);
    const totalElo = elos.reduce((a, b) => a + b, 0);

    // Exhaustive search over all C(N, ceil(N/2)) <= 70 subsets for N <= 8:
    // minimizes |avgElo(Human) - avgElo(Soul)|, breaking ties by preference matches.
    let bestMask = 0;
    let bestCost = Infinity;

    const totalMasks = 1 << count;
    for (let mask = 0; mask < totalMasks; mask += 1) {
      let pop = 0;
      let humanSum = 0;
      let prefMismatches = 0;
      for (let i = 0; i < count; i += 1) {
        const isHuman = (mask & (1 << i)) !== 0;
        if (isHuman) {
          pop += 1;
          humanSum += sliced[i].elo;
          if (sliced[i].preferredFaction !== 'human') prefMismatches += 1;
        } else if (sliced[i].preferredFaction !== 'soul_hall') {
          prefMismatches += 1;
        }
      }
      if (pop !== humanTargetSize) continue;
      const soulCount = count - pop;
      const humanAvg = humanSum / pop;
      const soulAvg = (totalElo - humanSum) / soulCount;
      const eloDiff = Math.abs(humanAvg - soulAvg);
      const cost = eloDiff * 100 + prefMismatches;
      if (cost < bestCost) {
        bestCost = cost;
        bestMask = mask;
      }
    }

    const humanTeam: typeof sliced = [];
    const soulTeam: typeof sliced = [];
    for (let i = 0; i < count; i += 1) {
      if ((bestMask & (1 << i)) !== 0) humanTeam.push(sliced[i]);
      else soulTeam.push(sliced[i]);
    }

    humanTeam.sort((a, b) => b.elo - a.elo);
    soulTeam.sort((a, b) => b.elo - a.elo);

    // Assign alternating ring spawn slots (evens = Human, odds = Soul Hall) so teams face off evenly
    const assignments: BalancedLobbyParticipant[] = [];
    let nextSlot = 0;
    const maxLen = Math.max(humanTeam.length, soulTeam.length);
    for (let i = 0; i < maxLen; i += 1) {
      if (i < humanTeam.length) {
        assignments.push({
          id: humanTeam[i].id,
          slot: nextSlot++,
          faction: 'human',
          elo: humanTeam[i].elo,
        });
      }
      if (i < soulTeam.length) {
        assignments.push({
          id: soulTeam[i].id,
          slot: nextSlot++,
          faction: 'soul_hall',
          elo: soulTeam[i].elo,
        });
      }
    }

    const humanAvgElo = Math.round(
      humanTeam.reduce((a, p) => a + p.elo, 0) / Math.max(1, humanTeam.length),
    );
    const soulAvgElo = Math.round(
      soulTeam.reduce((a, p) => a + p.elo, 0) / Math.max(1, soulTeam.length),
    );
    const teamEloDiff = Math.abs(humanAvgElo - soulAvgElo);
    const balancePercent = Math.max(15, Math.min(100, Math.round(100 - teamEloDiff / 4)));

    return {
      assignments,
      summary: {
        averageElo: avgElo,
        eloSpread,
        humanAvgElo,
        soulAvgElo,
        teamEloDiff,
        balancePercent,
        summaryText: `Balanced ${humanTeam.length}v${soulTeam.length} · Δ${teamEloDiff} Avg Elo (${balancePercent}% Fair)`,
      },
    };
  }

  // Free-For-All: snake-seeded around the circular spawn ring so top Elo seeds start apart
  const sortedDesc = sliced.slice().sort((a, b) => b.elo - a.elo);
  const assignments: BalancedLobbyParticipant[] = [];
  let lo = 0;
  let hi = sortedDesc.length - 1;
  let slotIdx = 0;
  while (lo <= hi) {
    const highPlayer = sortedDesc[lo++];
    assignments.push({
      id: highPlayer.id,
      slot: slotIdx++,
      faction: highPlayer.preferredFaction,
      elo: highPlayer.elo,
    });
    if (lo <= hi) {
      const lowPlayer = sortedDesc[hi--];
      assignments.push({
        id: lowPlayer.id,
        slot: slotIdx++,
        faction: lowPlayer.preferredFaction,
        elo: lowPlayer.elo,
      });
    }
  }

  const balancePercent = Math.max(25, Math.min(100, Math.round(100 - eloSpread / 10)));
  return {
    assignments,
    summary: {
      averageElo: avgElo,
      eloSpread,
      humanAvgElo: null,
      soulAvgElo: null,
      teamEloDiff: null,
      balancePercent,
      summaryText: `${count}P FFA · ${avgElo} Avg Elo (Spread ${eloSpread} · ${balancePercent}% Fair)`,
    },
  };
}

export function computeQueueEloTolerance(waitSec: number): number {
  const safeWait = Math.max(0, waitSec);
  return Math.min(1000, Math.round(150 + safeWait * 35));
}

export interface MatchmakingCandidate {
  id: string;
  elo: number;
  matchMode: ArenaMatchMode;
  targetPlayers: number;
  queuedAtMs: number;
}

/**
 * Selects the tightest Elo-compatible cohort of 2–8 queued candidates ready for a match.
 */
export function selectBalancedQueueCohort(
  candidates: readonly MatchmakingCandidate[],
  nowMs: number,
  gracePeriodMs: number,
): MatchmakingCandidate[] | null {
  if (candidates.length < 2) return null;

  const byQueued = candidates.slice().sort((a, b) => a.queuedAtMs - b.queuedAtMs);

  for (const anchor of byQueued) {
    const anchorWaitSec = Math.max(0, (nowMs - anchor.queuedAtMs) / 1000);
    const anchorTol = computeQueueEloTolerance(anchorWaitSec);

    // Gather compatible candidates matching battle rule & Elo tolerance
    const compatible = byQueued
      .filter((c) => {
        if (c.matchMode !== anchor.matchMode) return false;
        const cWaitSec = Math.max(0, (nowMs - c.queuedAtMs) / 1000);
        const allowed = Math.max(anchorTol, computeQueueEloTolerance(cWaitSec));
        return Math.abs(c.elo - anchor.elo) <= allowed;
      })
      .sort((a, b) => Math.abs(a.elo - anchor.elo) - Math.abs(b.elo - anchor.elo));

    if (compatible.length < 2) continue;

    // Effective target size is bounded by the cohort's target preference (clamped 2..8)
    const desiredSize = Math.max(
      2,
      Math.min(
        MAX_ARENA_PLAYERS,
        Math.round(
          compatible.reduce((acc, c) => acc + c.targetPlayers, 0) / compatible.length,
        ),
      ),
    );

    if (compatible.length >= desiredSize) {
      return compatible.slice(0, desiredSize);
    }

    const oldestWaitMs = Math.max(...compatible.map((c) => nowMs - c.queuedAtMs));
    if (oldestWaitMs >= gracePeriodMs) {
      return compatible.slice(0, MAX_ARENA_PLAYERS);
    }
  }

  return null;
}

export function formatRankedFactionSummary(faction: ArenaFactionId): string {
  return ARENA_FACTIONS[faction].name;
}
