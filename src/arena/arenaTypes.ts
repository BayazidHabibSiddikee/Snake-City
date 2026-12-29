import type {
  AnkiCardInputPayload,
  AnkiStudyRating,
  SyncedAnkiCard,
  SyncedAnkiDeckState,
} from '../ankiSync.ts';

export const MAX_ARENA_PLAYERS = 8;

export type ArenaFactionId = 'human' | 'soul_hall';

export type ArenaMatchMode = 'ffa' | 'faction';

export type ArenaMapId =
  | 'crimson_graveyard'
  | 'soul_foundry'
  | 'frost_grave_ridge'
  | 'bloodstone_ruins';

export type SkillSlotIndex = 0 | 1 | 2 | 3;

export interface FactionSkillDef {
  slot: SkillSlotIndex;
  id: string;
  keyLabel: string;
  name: string;
  cost: number;
  cooldownSec: number;
  range: number;
  damage: number;
  summary: string;
  accentHex: string;
}

export interface FactionProfile {
  id: ArenaFactionId;
  name: string;
  subtitle: string;
  resourceName: string;
  maxHp: number;
  maxResource: number;
  resourceRegenPerSec: number;
  moveSpeed: number;
  radius: number;
  primaryHex: number;
  accentCssHex: string;
  guardName: string;
  guardSummary: string;
  skills: readonly [FactionSkillDef, FactionSkillDef, FactionSkillDef, FactionSkillDef];
}

export const ARENA_FACTIONS: Record<ArenaFactionId, FactionProfile> = {
  human: {
    id: 'human',
    name: 'Human Cultivator',
    subtitle: 'Ascended Martial Gunner · Agile Burst & Counter-Parry',
    resourceName: 'Dou Qi',
    maxHp: 1000,
    maxResource: 100,
    resourceRegenPerSec: 8.5,
    moveSpeed: 14.6,
    radius: 1.05,
    primaryHex: 0xf2c14e,
    accentCssHex: '#f2c14e',
    guardName: 'Jade Aegis Guard',
    guardSummary: 'Blocks 60% incoming damage for 0.9s; timing within 0.3s parries & restores 20 Dou Qi.',
    skills: [
      {
        slot: 0,
        id: 'cannon_volley',
        keyLabel: '1 / LMB',
        name: 'Runic Cannon Shot',
        cost: 0,
        cooldownSec: 0.52,
        range: 38,
        damage: 85,
        summary: 'High-velocity golden Dou Qi slug fired downrange.',
        accentHex: '#f2c14e',
      },
      {
        slot: 1,
        id: 'azure_shockwave',
        keyLabel: '2 / Q',
        name: 'Azure Shockwave',
        cost: 18,
        cooldownSec: 3.8,
        range: 9.5,
        damage: 145,
        summary: 'Radial Dou Qi blast knocking foes back and breaking Soul Chains.',
        accentHex: '#38e8ff',
      },
      {
        slot: 2,
        id: 'shadow_dash',
        keyLabel: '3 / E',
        name: 'Shadow-Step Strike',
        cost: 20,
        cooldownSec: 4.5,
        range: 13.5,
        damage: 130,
        summary: 'Surges forward with brief i-frames, cleaving enemies in path.',
        accentHex: '#3de095',
      },
      {
        slot: 3,
        id: 'flame_lotus',
        keyLabel: '4 / R',
        name: 'Celestial Flame Lotus',
        cost: 42,
        cooldownSec: 9.5,
        range: 30,
        damage: 240,
        summary: 'Launches an explosive lotus core dealing burst + 60 burn damage.',
        accentHex: '#ff6b35',
      },
    ],
  },
  soul_hall: {
    id: 'soul_hall',
    name: 'Hall of Soul',
    subtitle: 'Nether Protector · Soul Chains, Phantom Veil & Life Harvest',
    resourceName: 'Soul Essence',
    maxHp: 1120,
    maxResource: 100,
    resourceRegenPerSec: 8.0,
    moveSpeed: 13.8,
    radius: 1.15,
    primaryHex: 0xc084fc,
    accentCssHex: '#e11d48',
    guardName: 'Nether Bone Ward',
    guardSummary: 'Blocks 60% damage for 0.9s; timed parry restores 20 Essence & slows attacker.',
    skills: [
      {
        slot: 0,
        id: 'wraith_bolt',
        keyLabel: '1 / LMB',
        name: 'Nether Wraith Bolt',
        cost: 0,
        cooldownSec: 0.58,
        range: 36,
        damage: 84,
        summary: 'Twin spiraling soul orbs with subtle tracking curve.',
        accentHex: '#c084fc',
      },
      {
        slot: 1,
        id: 'soul_chains',
        keyLabel: '2 / Q',
        name: 'Abyssal Soul Chains',
        cost: 22,
        cooldownSec: 5.0,
        range: 25,
        damage: 110,
        summary: 'Hurls dark chains that snare for 1.5s and yank foes inward.',
        accentHex: '#e11d48',
      },
      {
        slot: 2,
        id: 'phantom_veil',
        keyLabel: '3 / E',
        name: 'Spectral Phantom Veil',
        cost: 18,
        cooldownSec: 4.8,
        range: 12.5,
        damage: 120,
        summary: 'Phases into crimson mist with haste and delivers a soul-rend cleave.',
        accentHex: '#a855f7',
      },
      {
        slot: 3,
        id: 'soul_harvest',
        keyLabel: '4 / R',
        name: 'Crimson Soul Harvest',
        cost: 44,
        cooldownSec: 10.0,
        range: 11.8,
        damage: 225,
        summary: 'Vortex draining enemy life force and healing caster for 105 HP.',
        accentHex: '#f43f5e',
      },
    ],
  },
};

export interface ArenaInputFrame {
  moveX: number; // -1..1 right/left relative to world X or forward basis
  moveZ: number; // -1..1 forward/back
  aimHeading: number;
  castSlot: SkillSlotIndex | null;
  guardPressed: boolean;
}

export interface ArenaFighterState {
  slot: number;
  id: string;
  name: string;
  faction: ArenaFactionId;
  elo?: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  heading: number;
  hp: number;
  maxHp: number;
  resource: number;
  maxResource: number;
  cooldowns: [number, number, number, number];
  guardCooldown: number;
  guardActiveTimer: number;
  parryWindowTimer: number;
  rootTimer: number;
  slowTimer: number;
  stealthTimer: number;
  burnTimer: number;
  burnAttackerSlot: number | null;
  invulnTimer: number;
  hitFlashTimer: number;
  attackAnimTimer: number;
  lastSkillId: string | null;
  damageDealt: number;
  kills: number;
  alive: boolean;
}

export interface ArenaProjectileState {
  id: number;
  ownerSlot: number;
  kind: 'cannon' | 'wraith' | 'lotus' | 'chain';
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  radius: number;
  damage: number;
  ttl: number;
  colorHex: number;
  homingStrength: number;
}

export interface ArenaVfxEvent {
  id: number;
  kind: 'shockwave' | 'lotus_blast' | 'soul_harvest' | 'dash_slash' | 'chain_yank' | 'parry_flash' | 'hit_spark';
  x: number;
  y: number;
  z: number;
  radius: number;
  colorHex: number;
  ttl: number;
  maxTtl: number;
}

export type ArenaMatchPhase = 'lobby' | 'countdown' | 'fighting' | 'finished';

export type ArenaQueueType = 'casual' | 'ranked';

export interface ArenaEloUpdate {
  slot: number;
  id: string;
  profileId: string;
  name: string;
  faction: ArenaFactionId;
  placement: number;
  oldElo: number;
  newElo: number;
  delta: number;
  tierLabel: string;
}

export interface ArenaLobbyBalanceSummary {
  averageElo: number;
  eloSpread: number;
  humanAvgElo: number | null;
  soulAvgElo: number | null;
  teamEloDiff: number | null;
  balancePercent: number;
  summaryText: string;
}

export interface ArenaRankedQueueStatus {
  queued: boolean;
  matchMode: ArenaMatchMode;
  targetPlayers: number;
  queuePosition: number;
  compatibleCount: number;
  waitSec: number;
  currentTolerance: number;
  averageQueueElo: number;
  estimatedWaitSec: number;
}

export interface ArenaRankedPlayerProfile {
  profileId: string;
  elo: number;
  peakElo: number;
  matchesPlayed: number;
  wins: number;
  losses: number;
  rankTier: string;
}

export interface ArenaMatchState {
  mapId: ArenaMapId;
  matchMode: ArenaMatchMode;
  queueType?: ArenaQueueType;
  phase: ArenaMatchPhase;
  countdownSec: number;
  elapsedSec: number;
  maxDurationSec: number;
  winnerSlot: number | 'draw' | null;
  winnerFaction: ArenaFactionId | null;
  winReason: string | null;
  fighters: ArenaFighterState[];
  projectiles: ArenaProjectileState[];
  vfxEvents: ArenaVfxEvent[];
  nextEntityId: number;
  killFeed: string[];
  eloUpdates?: ArenaEloUpdate[];
}

export interface ArenaLobbyPlayerSummary {
  slot: number;
  id: string;
  name: string;
  faction: ArenaFactionId;
  ready: boolean;
  connected: boolean;
  elo?: number;
  rankTier?: string;
}

export interface ArenaRoomSnapshot {
  roomCode: string;
  isPublic: boolean;
  queueType: ArenaQueueType;
  mapId: ArenaMapId;
  matchMode: ArenaMatchMode;
  maxPlayers: number;
  hostId: string;
  players: ArenaLobbyPlayerSummary[];
  balanceSummary: ArenaLobbyBalanceSummary;
  match: ArenaMatchState | null;
  ankiDeck: SyncedAnkiDeckState | null;
  ankiPeerCount: number;
  chatMessages: ArenaRoomChatMessage[];
  ticTacToe: ArenaTicTacToeState;
  rockPaperScissors: ArenaRpsState;
}

export type ArenaRpsChoice = 'rock' | 'paper' | 'scissors';
export interface ArenaRpsState {
  submittedPlayerIds: string[];
  revealed: Array<{ playerId: string; choice: ArenaRpsChoice }> | null;
  winnerId: string | null;
  draw: boolean;
}

export interface ArenaTicTacToeState {
  board: Array<'X' | 'O' | null>;
  nextPlayerId: string | null;
  xPlayerId: string | null;
  oPlayerId: string | null;
  winnerId: string | null;
  draw: boolean;
}

export interface ArenaRoomChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  kind: 'message' | 'poke' | 'file';
  text: string;
  createdAtMs: number;
}

export interface ArenaRoomFileTransfer {
  transferId: string;
  senderId: string;
  senderName: string;
  name: string;
  size: number;
  mime: string;
  totalChunks: number;
}

/** Maximum file size relayed through the room's bounded WebSocket transfer path. */
export const ARENA_FILE_SHARE_MAX_BYTES = 1 * 1024 * 1024 * 1024;

export interface ArenaPublicRoomListing {
  roomCode: string;
  hostName: string;
  hostFaction: ArenaFactionId;
  queueType?: ArenaQueueType;
  mapId: ArenaMapId;
  matchMode: ArenaMatchMode;
  playerCount: number;
  maxPlayers: number;
  averageElo?: number;
  phase: ArenaMatchPhase;
  createdAtMs: number;
  ankiCardCount?: number;
}

export type ArenaClientMessage =
  | { type: 'list_rooms' }
  | {
      type: 'register_profile';
      idToken: string;
      name?: string;
    }
  | {
      type: 'create_room';
      name: string;
      faction: ArenaFactionId;
      mapId: ArenaMapId;
      isPublic?: boolean;
      maxPlayers?: number;
      matchMode?: ArenaMatchMode;
      queueType?: ArenaQueueType;
      elo?: number;
      profileId?: string;
    }
  | {
      type: 'join_room';
      roomCode: string;
      name: string;
      faction: ArenaFactionId;
      elo?: number;
      profileId?: string;
    }
  | { type: 'leave_room' }
  | {
      type: 'update_selection';
      faction?: ArenaFactionId;
      mapId?: ArenaMapId;
      ready?: boolean;
      maxPlayers?: number;
      matchMode?: ArenaMatchMode;
    }
  | { type: 'balance_lobby' }
  | {
      type: 'join_ranked_queue';
      name: string;
      faction: ArenaFactionId;
      matchMode?: ArenaMatchMode;
      targetPlayers?: number;
      preferredMapId?: ArenaMapId;
      elo?: number;
      profileId?: string;
      matchesPlayed?: number;
      wins?: number;
      losses?: number;
    }
  | { type: 'leave_ranked_queue' }
  | { type: 'start_match' }
  | { type: 'rematch' }
  | { type: 'input'; frame: ArenaInputFrame }
  | { type: 'room_chat'; text: string }
  | { type: 'room_poke'; targetId: string }
  | { type: 'room_file_offer'; name: string; size: number; mime: string }
  | { type: 'room_file_start'; transferId: string; name: string; size: number; mime: string; totalChunks: number }
  | { type: 'room_file_chunk'; transferId: string; index: number; data: string }
  | { type: 'room_ttt_move'; index: number }
  | { type: 'room_ttt_reset' }
  | { type: 'room_rps_choose'; choice: ArenaRpsChoice }
  | { type: 'room_rps_reset' }
  | { type: 'anki_subscribe'; roomCode: string; name?: string; surface?: 'arena' | 'ocrianano' }
  | { type: 'anki_unsubscribe'; roomCode?: string }
  | {
      type: 'anki_push_deck';
      roomCode: string;
      deckId?: string;
      deckName: string;
      sourceName: string;
      cards: AnkiCardInputPayload[];
      updatedAtMs?: number;
    }
  | {
      type: 'anki_study_card';
      roomCode: string;
      deckId?: string;
      cardId: string;
      flipped?: boolean;
      rating?: AnkiStudyRating;
      mastery?: number;
      updatedAtMs?: number;
    };

export type ArenaServerMessage =
  | { type: 'welcome'; clientId: string; serverTimeMs: number; maxFileBytes?: number; fileAdmission?: boolean }
  | { type: 'room_list'; rooms: ArenaPublicRoomListing[] }
  | { type: 'room_joined'; yourSlot: number; room: ArenaRoomSnapshot }
  | { type: 'room_state'; room: ArenaRoomSnapshot }
  | { type: 'ranked_queue_status'; status: ArenaRankedQueueStatus }
  | {
      type: 'ranked_match_found';
      yourSlot: number;
      room: ArenaRoomSnapshot;
      balanceSummary: ArenaLobbyBalanceSummary;
    }
  | { type: 'elo_profile_updated'; profile: ArenaRankedPlayerProfile }
  | { type: 'match_snapshot'; match: ArenaMatchState; serverTimeMs: number }
  | { type: 'room_closed'; reason: string }
  | { type: 'room_chat'; message: ArenaRoomChatMessage }
  | { type: 'room_file_start'; transfer: ArenaRoomFileTransfer }
  | { type: 'room_file_accepted'; transferId: string }
  | { type: 'room_file_complete'; transferId: string }
  | { type: 'room_file_chunk'; transferId: string; index: number; data: string }
  | { type: 'room_file_abort'; transferId: string; reason: string }
  | { type: 'room_ttt_state'; state: ArenaTicTacToeState }
  | {
      type: 'anki_subscribed';
      roomCode: string;
      deck: SyncedAnkiDeckState | null;
      peerCount: number;
      roomExists: boolean;
    }
  | {
      type: 'anki_deck_state';
      roomCode: string;
      deck: SyncedAnkiDeckState | null;
      peerCount: number;
      reason?: string;
    }
  | {
      type: 'anki_card_synced';
      roomCode: string;
      deckId: string;
      revision: number;
      card: SyncedAnkiCard;
      actorName: string;
      peerCount: number;
    }
  | { type: 'error'; message: string };

