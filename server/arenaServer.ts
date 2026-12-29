import { ARENA_INPUT_STALE_MS } from '../src/arena/arenaFramePacing.ts';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { performance } from 'node:perf_hooks';
import { WebSocket, WebSocketServer } from 'ws';
import { SlidingWindowRateLimiter } from './security.ts';
import {
  loadFirebaseArenaProfile,
  saveFirebaseArenaProfiles,
  verifyFirebaseRankedToken,
} from './firebaseAuth.ts';
import {
  isSafeArenaBase64Chunk,
  ARENA_FILE_CHUNK_BYTES,
  MAX_ACTIVE_FILE_TRANSFERS_PER_CLIENT,
  MAX_ARENA_FILE_BYTES,
  MAX_ARENA_FILE_CHUNKS,
  sanitizeArenaChatText,
  sanitizeArenaFileName,
  sanitizeArenaMime,
} from './arenaModeration.ts';
import { getArenaFileChunkCount } from '../src/arena/fileTransfer.ts';
import {
  applyCardStudyUpdateToDeck,
  normalizeRoomCode,
  sanitizeDisplayText,
  sanitizeSyncedAnkiDeckInput,
  type SyncedAnkiDeckState,
} from '../src/ankiSync.ts';
import { isArenaMapId } from '../src/arena/arenaMaps.ts';
import {
  DEFAULT_ARENA_ELO,
  balanceLobbyParticipants,
  clampElo,
  computeQueueEloTolerance,
  computeRankedEloUpdates,
  getArenaRankTier,
  selectBalancedQueueCohort,
  type RankedParticipantStats,
} from '../src/arena/arenaRanked.ts';
import { createArenaMatchState, stepArenaMatch } from '../src/arena/arenaSimulation.ts';
import {
  ARENA_FACTIONS,
  MAX_ARENA_PLAYERS,
  type ArenaClientMessage,
  type ArenaFactionId,
  type ArenaInputFrame,
  type ArenaLobbyBalanceSummary,
  type ArenaLobbyPlayerSummary,
  type ArenaMapId,
  type ArenaMatchMode,
  type ArenaMatchState,
  type ArenaPublicRoomListing,
  type ArenaQueueType,
  type ArenaRankedPlayerProfile,
  type ArenaRoomChatMessage,
  type ArenaRoomFileTransfer,
  type ArenaTicTacToeState,
  type ArenaRpsChoice,
  type ArenaRpsState,
  type ArenaRoomSnapshot,
  type ArenaServerMessage,
  type SkillSlotIndex,
} from '../src/arena/arenaTypes.ts';

const MAX_ARENA_FILE_RELAY_BUFFERED_BYTES = 4 * 1024 * 1024;
const MAX_OUTBOUND_BUFFER_BYTES = 4 * 1024 * 1024;
const MAX_PENDING_MESSAGES = 32;
const MAX_PENDING_BYTES = 512 * 1024;
const MAX_ANKI_SUBSCRIPTIONS_PER_CLIENT = 4;
const MAX_PROFILE_CACHE = 1024;

function boundedLimit(value: unknown, fallback: number, ceiling: number): number {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof number === 'number' && Number.isSafeInteger(number) && number >= 1 && number <= ceiling ? number : fallback;
}

interface ConnectedClient {
  id: string;
  profileId: string;
  verifiedUid: string | null;
  messageQueue: Promise<void>;
  pendingMessages: number;
  pendingBytes: number;
  alive: boolean;
  ws: WebSocket;
  roomCode: string | null;
  ankiRooms: Set<string>;
  peerName: string;
  surface: 'arena' | 'ocrianano';
}

interface RoomPlayer {
  slot: number;
  clientId: string;
  profileId: string;
  name: string;
  faction: ArenaFactionId;
  elo: number;
  ready: boolean;
  connected: boolean;
  latestInput: ArenaInputFrame;
  lastInputMs: number;
  queuedCastSlot: SkillSlotIndex | null;
  queuedGuard: boolean;
}

interface ArenaRoom {
  roomCode: string;
  isPublic: boolean;
  queueType: ArenaQueueType;
  mapId: ArenaMapId;
  matchMode: ArenaMatchMode;
  maxPlayers: number;
  hostId: string;
  createdAtMs: number;
  players: Array<RoomPlayer | null>;
  match: ArenaMatchState | null;
  eloScored: boolean;
  chatMessages: ArenaRoomChatMessage[];
  ticTacToe: ArenaTicTacToeState;
  rpsChoices: Map<string, ArenaRpsChoice>;
}

interface RoomFileTransferState extends ArenaRoomFileTransfer {
  roomCode: string;
  receivedChunks: Set<number>;
  expiresAtMs: number;
}

interface RankedQueueEntry {
  clientId: string;
  profileId: string;
  name: string;
  faction: ArenaFactionId;
  matchMode: ArenaMatchMode;
  targetPlayers: number;
  preferredMapId: ArenaMapId;
  elo: number;
  queuedAtMs: number;
}

interface AnkiRoomChannel {
  roomCode: string;
  deck: SyncedAnkiDeckState | null;
  subscribers: Set<string>;
}

const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TICK_MS = 40; // 25 Hz server-authoritative combat loop

function generateRoomCode(existing: Map<string, ArenaRoom>): string {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    let code = '';
    for (let i = 0; i < 6; i += 1) {
      code += ROOM_CODE_CHARS[Math.floor(Math.random() * ROOM_CODE_CHARS.length)];
    }
    if (!existing.has(code)) return code;
  }
  return `AR${Date.now().toString(36).slice(-4).toUpperCase()}`;
}

function sanitizePlayerName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/[\r\n\t<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 22);
  return cleaned || fallback;
}

function serializeRps(choices: Map<string, ArenaRpsChoice>): ArenaRpsState {
  const entries = [...choices.entries()];
  if (entries.length < 2) return { submittedPlayerIds: entries.map(([id]) => id), revealed: null, winnerId: null, draw: false };
  const [[a, first], [b, second]] = entries;
  const draw = first === second;
  const firstWins = (first === 'rock' && second === 'scissors') || (first === 'paper' && second === 'rock') || (first === 'scissors' && second === 'paper');
  return { submittedPlayerIds: [a, b], revealed: [{ playerId: a, choice: first }, { playerId: b, choice: second }], winnerId: draw ? null : firstWins ? a : b, draw };
}

function freshTicTacToeState(firstPlayerId: string | null = null): ArenaTicTacToeState {
  return { board: Array(9).fill(null), nextPlayerId: firstPlayerId, xPlayerId: firstPlayerId, oPlayerId: null, winnerId: null, draw: false };
}

function ticTacToeWinner(board: ArenaTicTacToeState['board']): 'X' | 'O' | null {
  const lines = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
  for (const [a, b, c] of lines) if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a];
  return null;
}

function parseFaction(raw: unknown, fallback: ArenaFactionId = 'human'): ArenaFactionId {
  return raw === 'soul_hall' ? 'soul_hall' : raw === 'human' ? 'human' : fallback;
}

function parseMatchMode(raw: unknown, fallback: ArenaMatchMode = 'ffa'): ArenaMatchMode {
  return raw === 'faction' ? 'faction' : raw === 'ffa' ? 'ffa' : fallback;
}

function sanitizeMaxPlayers(raw: unknown, fallback = MAX_ARENA_PLAYERS): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(2, Math.min(MAX_ARENA_PLAYERS, Math.round(raw)));
}

function neutralInput(): ArenaInputFrame {
  return { moveX: 0, moveZ: 0, aimHeading: 0, castSlot: null, guardPressed: false };
}

function sanitizeInputFrame(raw: unknown): ArenaInputFrame {
  if (!raw || typeof raw !== 'object') return neutralInput();
  const r = raw as Partial<ArenaInputFrame>;
  const moveX = typeof r.moveX === 'number' && Number.isFinite(r.moveX) ? Math.max(-1, Math.min(1, r.moveX)) : 0;
  const moveZ = typeof r.moveZ === 'number' && Number.isFinite(r.moveZ) ? Math.max(-1, Math.min(1, r.moveZ)) : 0;
  const aimHeading = typeof r.aimHeading === 'number' && Number.isFinite(r.aimHeading) ? r.aimHeading : 0;
  const castSlot: SkillSlotIndex | null =
    r.castSlot === 0 || r.castSlot === 1 || r.castSlot === 2 || r.castSlot === 3 ? r.castSlot : null;
  const guardPressed = Boolean(r.guardPressed);
  return { moveX, moveZ, aimHeading, castSlot, guardPressed };
}

export interface ArenaWsHandle {
  wss: WebSocketServer;
  /** Process-local resource counts, deliberately not a public endpoint. */
  resourceCounts: () => { clients: number; rooms: number; ankiChannels: number; transfers: number; rankedProfiles: number };
  close: () => void;
}

export interface ArenaWsOptions {
  verifyRankedToken?: (token: unknown) => Promise<string | null>;
  loadRankedProfile?: (uid: string) => Promise<ArenaRankedPlayerProfile | null>;
  saveRankedProfiles?: (profiles: ArenaRankedPlayerProfile[]) => Promise<void>;
  matchmakingGraceMs?: number;
  matchmakingIntervalMs?: number;
  blockedChatTerms?: string[];
  /** Number of trusted reverse-proxy hops in front of the WebSocket server. */
  trustedProxyHops?: number;
  maxConnections?: number;
  maxRooms?: number;
  maxAnkiChannels?: number;
  maxFileBytes?: number;
  maxTransfers?: number;
}

/** Resolve a WebSocket client address without trusting forwarded headers by default. */
export function resolveArenaClientIp(request: IncomingMessage, trustedProxyHops = 0): string {
  const remote = request.socket.remoteAddress?.trim() || 'unknown';
  const hops = Math.max(0, Math.min(4, Math.floor(trustedProxyHops)));
  if (hops === 0) return remote.slice(0, 64);

  const forwarded = request.headers['x-forwarded-for'];
  const forwardedValues = (Array.isArray(forwarded) ? forwarded.join(',') : forwarded || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const chain = [...forwardedValues, remote];
  return (chain[Math.max(0, chain.length - 1 - hops)] || remote).slice(0, 64);
}

export function attachArenaWebSocketServer(
  httpServer: HttpServer,
  options: ArenaWsOptions = {},
): ArenaWsHandle {
  const matchmakingGraceMs =
    typeof options.matchmakingGraceMs === 'number' && options.matchmakingGraceMs >= 0
      ? options.matchmakingGraceMs
      : 4500;
  const verifyRankedToken = options.verifyRankedToken ?? verifyFirebaseRankedToken;
  const loadRankedProfile = options.loadRankedProfile ?? loadFirebaseArenaProfile;
  const saveRankedProfiles = options.saveRankedProfiles ?? saveFirebaseArenaProfiles;
  const matchmakingIntervalMs =
    typeof options.matchmakingIntervalMs === 'number' && options.matchmakingIntervalMs >= 40
      ? options.matchmakingIntervalMs
      : 250;
  const blockedChatTerms = (options.blockedChatTerms ?? (process.env.ARENA_BLOCKED_TERMS || '').split(','))
    .map((term) => term.trim().slice(0, 48))
    .filter(Boolean)
    .slice(0, 64);
  const trustedProxyHops = Math.max(
    0,
    Math.min(4, Number.isFinite(options.trustedProxyHops) ? Math.floor(options.trustedProxyHops!) : 0),
  );

  const maxConnections = boundedLimit(options.maxConnections ?? process.env.ARENA_MAX_CONNECTIONS, 64, 128);
  const maxRooms = boundedLimit(options.maxRooms ?? process.env.ARENA_MAX_ROOMS, 12, 32);
  const maxAnkiChannels = boundedLimit(options.maxAnkiChannels ?? process.env.ARENA_MAX_ANKI_CHANNELS, 32, 64);
  const maxFileBytes = boundedLimit(options.maxFileBytes ?? process.env.ARENA_MAX_FILE_BYTES, 64 * 1024 * 1024, MAX_ARENA_FILE_BYTES);
  const maxTransfers = boundedLimit(options.maxTransfers ?? process.env.ARENA_MAX_TRANSFERS, 8, 32);
  let closing = false;
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 262_144, // 256 KB allows full Ocrianano Anki flashcard decks
  });

  const clients = new Map<string, ConnectedClient>();
  const rooms = new Map<string, ArenaRoom>();
  // Key by match identity so resets/disconnects cannot inherit a stale deadline.
  // performance.now() is monotonic and independent of wall-clock changes.
  const countdownDeadlines = new WeakMap<ArenaMatchState, number>();
  const fileTransfers = new Map<string, RoomFileTransferState>();
  const ankiChannels = new Map<string, AnkiRoomChannel>();
  const rankedQueue = new Map<string, RankedQueueEntry>();
  const profilesById = new Map<string, ArenaRankedPlayerProfile>();
  const connectionRateLimiter = new SlidingWindowRateLimiter(20, 60_000);
  const messageRateLimiter = new SlidingWindowRateLimiter(180, 10_000);
  const chatRateLimiter = new SlidingWindowRateLimiter(8, 10_000);
  const pokeRateLimiter = new SlidingWindowRateLimiter(4, 10_000);
  const fileStartRateLimiter = new SlidingWindowRateLimiter(4, 60_000);
  const connectionCountsByIp = new Map<string, number>();
  let nextClientSeq = 1;

  const requestIp = (request: IncomingMessage): string => resolveArenaClientIp(request, trustedProxyHops);
  const allowedOrigins = new Set(
    (process.env.ARENA_ALLOWED_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean),
  );
  const isAllowedOrigin = (request: IncomingMessage): boolean => {
    const origin = request.headers.origin;
    if (!origin) return process.env.ARENA_REQUIRE_ORIGIN !== 'true';
    if (allowedOrigins.size > 0) return allowedOrigins.has(origin);
    const host = request.headers.host;
    return host ? origin === `http://${host}` || origin === `https://${host}` : false;
  };

  httpServer.on('upgrade', (request, socket, head) => {
    let pathname = '';
    try {
      pathname = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`).pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname !== '/ws/arena') return;
    const ip = requestIp(request);
    const rate = connectionRateLimiter.check(`arena-connection:${ip}`);
    const active = connectionCountsByIp.get(ip) ?? 0;
    if (!isAllowedOrigin(request)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (closing || !rate.allowed || active >= 32 || clients.size >= maxConnections) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nRetry-After: 10\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  const getActivePlayers = (room: ArenaRoom): RoomPlayer[] =>
    room.players.filter((p): p is RoomPlayer => p !== null);

  const getOrCreateAnkiChannel = (roomCode: string): AnkiRoomChannel | null => {
    const existing = ankiChannels.get(roomCode);
    if (existing) return existing;
    if (ankiChannels.size >= maxAnkiChannels) return null;
    const created: AnkiRoomChannel = {
      roomCode,
      deck: null,
      subscribers: new Set<string>(),
    };
    ankiChannels.set(roomCode, created);
    return created;
  };

  const getAnkiAudienceIds = (roomCode: string): Set<string> => {
    const ids = new Set<string>();
    const room = rooms.get(roomCode);
    if (room) {
      for (const p of room.players) {
        if (p) ids.add(p.clientId);
      }
    }
    const ch = ankiChannels.get(roomCode);
    if (ch) {
      for (const subId of ch.subscribers) {
        ids.add(subId);
      }
    }
    return ids;
  };

  const cleanupAnkiChannelIfEmpty = (roomCode: string) => {
    if (rooms.has(roomCode)) return;
    const ch = ankiChannels.get(roomCode);
    if (ch && ch.subscribers.size === 0) {
      ankiChannels.delete(roomCode);
    }
  };

  const pruneProfiles = () => {
    if (profilesById.size <= MAX_PROFILE_CACHE) return;
    const retained = new Set(Array.from(clients.values(), client => client.profileId));
    for (const room of rooms.values()) {
      for (const player of room.players) if (player) retained.add(player.profileId);
    }
    for (const id of profilesById.keys()) {
      if (profilesById.size <= MAX_PROFILE_CACHE) break;
      if (!retained.has(id)) profilesById.delete(id);
    }
  };

  const resolveOrCreateProfile = (
    client: ConnectedClient,
  ): ArenaRankedPlayerProfile => {
    const pid = client.verifiedUid ?? client.id;
    client.profileId = pid;
    const existing = profilesById.get(pid);
    if (existing) return existing;

    // Ranked state is server-authoritative. Never accept localStorage/client
    // values as seeds for ELO, wins, losses, or match history.
    const initialElo = DEFAULT_ARENA_ELO;
    const matchesPlayed = 0;
    const wins = 0;
    const losses = 0;

    const created: ArenaRankedPlayerProfile = {
      profileId: pid,
      elo: initialElo,
      peakElo: initialElo,
      matchesPlayed,
      wins,
      losses,
      rankTier: getArenaRankTier(initialElo).label,
    };
    if (client.verifiedUid) { profilesById.set(pid, created); pruneProfiles(); }
    return created;
  };

  const computeRoomBalance = (room: ArenaRoom): ArenaLobbyBalanceSummary => {
    const active = getActivePlayers(room);
    return balanceLobbyParticipants(
      active.map((p) => ({
        id: p.clientId,
        name: p.name,
        elo: p.elo,
        preferredFaction: p.faction,
      })),
      room.matchMode,
    ).summary;
  };

  const applyDynamicLobbyBalancing = (room: ArenaRoom): ArenaLobbyBalanceSummary => {
    const active = getActivePlayers(room);
    const balanced = balanceLobbyParticipants(
      active.map((p) => ({
        id: p.clientId,
        name: p.name,
        elo: p.elo,
        preferredFaction: p.faction,
      })),
      room.matchMode,
    );
    const byId = new Map(active.map((p) => [p.clientId, p]));
    room.players = Array.from({ length: MAX_ARENA_PLAYERS }, () => null);
    for (const assign of balanced.assignments) {
      const rp = byId.get(assign.id);
      if (!rp) continue;
      rp.slot = assign.slot;
      if (room.matchMode === 'faction') {
        rp.faction = assign.faction;
      }
      room.players[assign.slot] = rp;
    }
    return balanced.summary;
  };

  const serializeRoom = (room: ArenaRoom): ArenaRoomSnapshot => {
    const players: ArenaLobbyPlayerSummary[] = [];
    for (const p of room.players) {
      if (!p) continue;
      players.push({
        slot: p.slot,
        id: p.clientId,
        name: p.name,
        faction: p.faction,
        ready: p.ready,
        connected: p.connected,
        elo: p.elo,
        rankTier: getArenaRankTier(p.elo).label,
      });
    }
    const ch = ankiChannels.get(room.roomCode);
    return {
      roomCode: room.roomCode,
      isPublic: room.isPublic,
      queueType: room.queueType,
      mapId: room.mapId,
      matchMode: room.matchMode,
      maxPlayers: room.maxPlayers,
      hostId: room.hostId,
      players,
      balanceSummary: computeRoomBalance(room),
      match: room.match,
      ankiDeck: ch?.deck ?? null,
      ankiPeerCount: getAnkiAudienceIds(room.roomCode).size,
      chatMessages: room.chatMessages.slice(-80),
      ticTacToe: room.ticTacToe,
      rockPaperScissors: serializeRps(room.rpsChoices),
    };
  };

  const sendToClient = (client: ConnectedClient | undefined, msg: ArenaServerMessage, encoded?: string) => {
    if (!client || client.ws.readyState !== WebSocket.OPEN) return;
    if (client.ws.bufferedAmount > MAX_OUTBOUND_BUFFER_BYTES) {
      client.ws.terminate();
      return;
    }
    try {
      const payload = encoded ?? JSON.stringify(msg);
      if (client.ws.bufferedAmount + Buffer.byteLength(payload) > MAX_OUTBOUND_BUFFER_BYTES) {
        client.ws.terminate();
        return;
      }
      client.ws.send(payload);
    } catch {
      // ignore closed socket error
    }
  };

  const broadcastAnkiMessage = (roomCode: string, msg: ArenaServerMessage) => {
    for (const targetId of getAnkiAudienceIds(roomCode)) {
      sendToClient(clients.get(targetId), msg);
    }
  };

  const broadcastRoomState = (room: ArenaRoom) => {
    const payload: ArenaServerMessage = {
      type: 'room_state',
      room: serializeRoom(room),
    };
    for (const p of room.players) {
      if (p) sendToClient(clients.get(p.clientId), payload);
    }
  };

  const broadcastRoomChat = (room: ArenaRoom, senderClient: ConnectedClient, kind: ArenaRoomChatMessage['kind'], text: string) => {
    const clean = sanitizeArenaChatText(text, blockedChatTerms);
    if (!clean) return;
    const sender = getActivePlayers(room).find((p) => p.clientId === senderClient.id);
    const message: ArenaRoomChatMessage = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      senderId: sender?.clientId ?? senderClient.id,
      senderName: sender?.name ?? senderClient.peerName,
      kind,
      text: clean,
      createdAtMs: Date.now(),
    };
    room.chatMessages.push(message);
    if (room.chatMessages.length > 100) room.chatMessages.splice(0, room.chatMessages.length - 100);
    for (const p of room.players) {
      if (p) sendToClient(clients.get(p.clientId), { type: 'room_chat', message });
    }
  };

  const sendArenaError = (client: ConnectedClient, message: string) => {
    sendToClient(client, { type: 'error', message });
  };

  const activeTransfersFor = (clientId: string): RoomFileTransferState[] =>
    Array.from(fileTransfers.values()).filter((transfer) => transfer.senderId === clientId);

  const cleanupExpiredFileTransfers = (now = Date.now()) => {
    for (const [transferId, transfer] of fileTransfers.entries()) {
      if (transfer.expiresAtMs <= now) {
        fileTransfers.delete(transferId);
        const room = rooms.get(transfer.roomCode);
        const message: ArenaServerMessage = {type:'room_file_abort', transferId, reason:'File transfer expired.'};
        if (room) broadcastFileMessage(room, transfer.senderId, message);
        sendToClient(clients.get(transfer.senderId), message);
      }
    }
  };

  const cleanupFileTransfersForSender = (senderId: string) => {
    for (const [transferId, transfer] of fileTransfers.entries()) {
      if (transfer.senderId === senderId) {
        fileTransfers.delete(transferId);
        const room = rooms.get(transfer.roomCode);
        if (room) broadcastFileMessage(room, senderId, {type:'room_file_abort',transferId,reason:'File sender left the room.'});
      }
    }
  };

  const broadcastFileMessage = (room: ArenaRoom, senderId: string, msg: ArenaServerMessage) => {
    for (const p of room.players) {
      if (p && p.clientId !== senderId) sendToClient(clients.get(p.clientId), msg);
    }
  };

  const broadcastTicTacToe = (room: ArenaRoom) => {
    for (const p of room.players) {
      if (p) sendToClient(clients.get(p.clientId), { type: 'room_ttt_state', state: room.ticTacToe });
    }
  };

  const listPublicRooms = (): ArenaPublicRoomListing[] => {
    const out: ArenaPublicRoomListing[] = [];
    for (const room of rooms.values()) {
      if (!room.isPublic) continue;
      const active = getActivePlayers(room);
      const host = active.find((p) => p.clientId === room.hostId) ?? active[0];
      if (!host) continue;
      const ch = ankiChannels.get(room.roomCode);
      const balance = computeRoomBalance(room);
      out.push({
        roomCode: room.roomCode,
        hostName: host.name,
        hostFaction: host.faction,
        queueType: room.queueType,
        mapId: room.mapId,
        matchMode: room.matchMode,
        playerCount: active.length,
        maxPlayers: room.maxPlayers,
        averageElo: balance.averageElo,
        phase: room.match?.phase ?? 'lobby',
        createdAtMs: room.createdAtMs,
        ankiCardCount: ch?.deck?.cards.length ?? 0,
      });
    }
    out.sort((a, b) => b.createdAtMs - a.createdAtMs);
    return out.slice(0, 24);
  };

  const finalizeRankedMatchElo = (room: ArenaRoom) => {
    const match = room.match;
    if (!match || match.phase !== 'finished' || room.eloScored) return;
    if (room.queueType !== 'ranked') return;
    room.eloScored = true;

    const statsMap = new Map<string, RankedParticipantStats>();
    for (const p of getActivePlayers(room)) {
      const prof = profilesById.get(p.profileId);
      statsMap.set(p.clientId, {
        profileId: p.profileId,
        elo: prof?.elo ?? p.elo,
        matchesPlayed: prof?.matchesPlayed ?? 0,
      });
    }
    for (const f of match.fighters) {
      if (!statsMap.has(f.id)) {
        const clientRec = clients.get(f.id);
        const pid = clientRec?.profileId ?? f.id;
        const prof = profilesById.get(pid);
        statsMap.set(f.id, {
          profileId: pid,
          elo: prof?.elo ?? f.elo ?? DEFAULT_ARENA_ELO,
          matchesPlayed: prof?.matchesPlayed ?? 0,
        });
      }
    }

    const updates = computeRankedEloUpdates(match, statsMap);
    match.eloUpdates = updates;

    for (const u of updates) {
      const pid = u.profileId;
      const existing = profilesById.get(pid) ?? {
        profileId: pid,
        elo: u.oldElo,
        peakElo: u.oldElo,
        matchesPlayed: 0,
        wins: 0,
        losses: 0,
        rankTier: getArenaRankTier(u.oldElo).label,
      };
      const isWinner =
        match.winnerSlot !== 'draw' &&
        (match.matchMode === 'faction'
          ? match.winnerFaction === u.faction
          : match.winnerSlot === u.slot);
      const isDraw = match.winnerSlot === 'draw';
      const nextProfile: ArenaRankedPlayerProfile = {
        profileId: pid,
        elo: u.newElo,
        peakElo: Math.max(existing.peakElo, u.newElo),
        matchesPlayed: existing.matchesPlayed + 1,
        wins: existing.wins + (isWinner ? 1 : 0),
        losses: existing.losses + (!isWinner && !isDraw ? 1 : 0),
        rankTier: u.tierLabel,
      };
      profilesById.set(pid, nextProfile);

      const rp = room.players.find((pl) => pl?.clientId === u.id);
      if (rp) rp.elo = u.newElo;
      const fighter = match.fighters[u.slot];
      if (fighter) fighter.elo = u.newElo;

      sendToClient(clients.get(u.id), {
        type: 'elo_profile_updated',
        profile: nextProfile,
      });
    }
    void saveRankedProfiles(updates.map((update) => profilesById.get(update.profileId)).filter(
      (profile): profile is ArenaRankedPlayerProfile => Boolean(profile),
    )).catch((error: unknown) => {
      console.error('Failed to persist authoritative Arena rankings.', error);
    });
    pruneProfiles();
  };

  const resolveMatchAfterDisconnect = (room: ArenaRoom, departedName: string, reason: string) => {
    const match = room.match;
    if (!match || (match.phase !== 'countdown' && match.phase !== 'fighting')) return;

    const alive = match.fighters.filter((f) => f.alive);
    if (match.matchMode === 'faction') {
      const aliveHumans = alive.filter((f) => f.faction === 'human');
      const aliveSouls = alive.filter((f) => f.faction === 'soul_hall');
      if (alive.length === 0) {
        match.phase = 'finished';
        match.winnerSlot = 'draw';
        match.winnerFaction = null;
        match.winReason = `${departedName} left · Draw`;
      } else if (aliveHumans.length > 0 && aliveSouls.length === 0) {
        const mvp = aliveHumans[0];
        match.phase = 'finished';
        match.winnerSlot = mvp.slot;
        match.winnerFaction = 'human';
        match.winReason =
          match.fighters.length === 2
            ? `${mvp.name} Wins (${reason})`
            : `Human Cultivators Victory (${reason})`;
      } else if (aliveSouls.length > 0 && aliveHumans.length === 0) {
        const mvp = aliveSouls[0];
        match.phase = 'finished';
        match.winnerSlot = mvp.slot;
        match.winnerFaction = 'soul_hall';
        match.winReason =
          match.fighters.length === 2
            ? `${mvp.name} Wins (${reason})`
            : `Hall of Soul Victory (${reason})`;
      }
    } else {
      if (alive.length === 0) {
        match.phase = 'finished';
        match.winnerSlot = 'draw';
        match.winnerFaction = null;
        match.winReason = `${departedName} left · Draw`;
      } else if (alive.length === 1) {
        const champ = alive[0];
        match.phase = 'finished';
        match.winnerSlot = champ.slot;
        match.winnerFaction = champ.faction;
        match.winReason = `${champ.name} (${ARENA_FACTIONS[champ.faction].name}) Wins (${reason})`;
      }
    }
  };

  const removeClientFromRoom = (client: ConnectedClient, reason = 'Opponent left the arena.') => {
    cleanupFileTransfersForSender(client.id);
    const code = client.roomCode;
    if (!code) return;
    client.roomCode = null;
    const room = rooms.get(code);
    if (!room) return;

    const slotIdx = room.players.findIndex((p) => p?.clientId === client.id);
    const departing = slotIdx !== -1 ? room.players[slotIdx] : null;
    if (slotIdx !== -1) {
      room.players[slotIdx] = null;
    }

    room.rpsChoices.clear();
    const active = getActivePlayers(room);
    if (active.length === 0) {
      rooms.delete(code);
      const ch = ankiChannels.get(code);
      if (ch && ch.subscribers.size > 0) {
        broadcastAnkiMessage(code, {
          type: 'anki_deck_state',
          roomCode: code,
          deck: ch.deck,
          peerCount: getAnkiAudienceIds(code).size,
          reason: 'Battle room duelists disconnected.',
        });
      }
      cleanupAnkiChannelIfEmpty(code);
      return;
    }

    if (room.hostId === client.id) {
      room.hostId = active[0].clientId;
    }
    if (room.ticTacToe.xPlayerId === client.id || room.ticTacToe.oPlayerId === client.id) {
      room.ticTacToe = freshTicTacToeState(room.hostId);
    }

    if (room.match && (room.match.phase === 'countdown' || room.match.phase === 'fighting')) {
      const fighter = room.match.fighters.find((f) => f.id === client.id);
      if (fighter && fighter.alive) {
        fighter.alive = false;
        fighter.hp = 0;
        room.match.killFeed.unshift(`${fighter.name} retreated from the arena.`);
        if (room.match.killFeed.length > 6) room.match.killFeed.length = 6;
      }
      resolveMatchAfterDisconnect(room, departing?.name ?? 'Warrior', reason);
      const resolvedPhase = room.match.phase as ArenaMatchState['phase'];
      if (resolvedPhase === 'finished') {
        finalizeRankedMatchElo(room);
      }
    } else if (active.length < 2) {
      room.match = null;
      active[0].ready = false;
    }

    broadcastRoomState(room);
  };

  const unsubscribeAnkiRoom = (client: ConnectedClient, roomCodeRaw?: string) => {
    const targetCodes = roomCodeRaw ? [normalizeRoomCode(roomCodeRaw)] : Array.from(client.ankiRooms);
    for (const code of targetCodes) {
      if (!code) continue;
      client.ankiRooms.delete(code);
      const ch = ankiChannels.get(code);
      if (ch) {
        ch.subscribers.delete(client.id);
        const room = rooms.get(code);
        if (room) {
          broadcastRoomState(room);
        } else {
          cleanupAnkiChannelIfEmpty(code);
        }
      }
    }
  };

  const isClientAuthorizedForAnkiRoom = (client: ConnectedClient, roomCode: string): boolean => {
    if (client.roomCode === roomCode) return true;
    return client.ankiRooms.has(roomCode);
  };

  const resolveActorName = (client: ConnectedClient, roomCode: string): string => {
    const room = rooms.get(roomCode);
    const p = room?.players.find((pl) => pl?.clientId === client.id);
    if (p) return p.name;
    return client.peerName || 'Ocrianano';
  };

  const tryStartRoomMatch = (room: ArenaRoom, broadcast = true) => {
    // Repeated host starts, ready packets or rematch requests cannot restart an
    // active countdown or a fight, including on congested connections.
    if (room.match?.phase === 'countdown' || room.match?.phase === 'fighting') return;
    const active = getActivePlayers(room);
    if (active.length < 2) return;
    if (room.queueType === 'ranked') {
      applyDynamicLobbyBalancing(room);
    }
    const balancedActive = getActivePlayers(room);
    for (const p of balancedActive) {
      p.latestInput = neutralInput();
      p.lastInputMs = -Infinity;
      p.queuedCastSlot = null;
      p.queuedGuard = false;
    }
    room.eloScored = false;
    room.match = createArenaMatchState(
      room.mapId,
      balancedActive.map((p) => ({
        id: p.clientId,
        name: p.name,
        faction: p.faction,
        elo: p.elo,
      })),
      {
        startImmediately: false,
        matchMode: room.matchMode,
        queueType: room.queueType,
      },
    );
    countdownDeadlines.set(room.match, performance.now() + room.match.countdownSec * 1000);
    if (broadcast) {
      broadcastRoomState(room);
    }
  };

  const compactRoomSlots = (room: ArenaRoom) => {
    const active = getActivePlayers(room);
    room.players = Array.from({ length: MAX_ARENA_PLAYERS }, () => null);
    active.forEach((p, idx) => {
      p.slot = idx;
      room.players[idx] = p;
    });
  };

  const broadcastRankedQueueStatuses = () => {
    const now = Date.now();
    const list = Array.from(rankedQueue.values()).sort((a, b) => a.queuedAtMs - b.queuedAtMs);
    list.forEach((entry, idx) => {
      const waitSec = Math.max(0, Math.round((now - entry.queuedAtMs) / 1000));
      const tol = computeQueueEloTolerance(waitSec);
      const compatible = list.filter((other) => {
        if (other.matchMode !== entry.matchMode) return false;
        const otherWait = Math.max(0, (now - other.queuedAtMs) / 1000);
        return Math.abs(other.elo - entry.elo) <= Math.max(tol, computeQueueEloTolerance(otherWait));
      });
      const avgElo = Math.round(
        compatible.reduce((acc, c) => acc + c.elo, 0) / Math.max(1, compatible.length),
      );
      const estimatedWaitSec =
        compatible.length >= entry.targetPlayers
          ? 0
          : compatible.length >= 2
            ? Math.max(1, Math.ceil((matchmakingGraceMs - (now - compatible[0].queuedAtMs)) / 1000))
            : Math.max(2, Math.ceil(matchmakingGraceMs / 1000));

      sendToClient(clients.get(entry.clientId), {
        type: 'ranked_queue_status',
        status: {
          queued: true,
          matchMode: entry.matchMode,
          targetPlayers: entry.targetPlayers,
          queuePosition: idx + 1,
          compatibleCount: compatible.length,
          waitSec,
          currentTolerance: tol,
          averageQueueElo: avgElo,
          estimatedWaitSec,
        },
      });
    });
  };

  const removeFromRankedQueue = (client: ConnectedClient, notify = false) => {
    const removed = rankedQueue.delete(client.id);
    if (notify) {
      sendToClient(client, {
        type: 'ranked_queue_status',
        status: {
          queued: false,
          matchMode: 'ffa',
          targetPlayers: MAX_ARENA_PLAYERS,
          queuePosition: 0,
          compatibleCount: 0,
          waitSec: 0,
          currentTolerance: 150,
          averageQueueElo: DEFAULT_ARENA_ELO,
          estimatedWaitSec: 0,
        },
      });
    }
    if (removed && rankedQueue.size > 0) {
      broadcastRankedQueueStatuses();
    }
  };

  const processRankedQueue = () => {
    if (rankedQueue.size < 2) {
      if (rankedQueue.size === 1) broadcastRankedQueueStatuses();
      return;
    }

    const now = Date.now();
    let formedAny = false;

    while (rankedQueue.size >= 2 && rooms.size < maxRooms) {
      const candidates = Array.from(rankedQueue.values()).map((e) => ({
        id: e.clientId,
        elo: e.elo,
        matchMode: e.matchMode,
        targetPlayers: e.targetPlayers,
        queuedAtMs: e.queuedAtMs,
      }));
      const cohort = selectBalancedQueueCohort(candidates, now, matchmakingGraceMs);
      if (!cohort || cohort.length < 2) break;

      const entries = cohort
        .map((c) => rankedQueue.get(c.id))
        .filter((e): e is RankedQueueEntry => Boolean(e));
      if (entries.length < 2) break;

      for (const e of entries) {
        rankedQueue.delete(e.clientId);
      }

      // Vote on map preference among matched warriors
      const mapCounts = new Map<ArenaMapId, number>();
      for (const e of entries) {
        mapCounts.set(e.preferredMapId, (mapCounts.get(e.preferredMapId) ?? 0) + 1);
      }
      let chosenMap: ArenaMapId = entries[0].preferredMapId;
      let bestMapVotes = -1;
      for (const [mId, votes] of mapCounts.entries()) {
        if (votes > bestMapVotes) {
          bestMapVotes = votes;
          chosenMap = mId;
        }
      }

      const matchMode = entries[0].matchMode;
      const balanced = balanceLobbyParticipants(
        entries.map((e) => ({
          id: e.clientId,
          name: e.name,
          elo: e.elo,
          preferredFaction: e.faction,
        })),
        matchMode,
      );

      const entryById = new Map(entries.map((e) => [e.clientId, e]));
      const roomCode = generateRoomCode(rooms);
      const players = Array.from<RoomPlayer | null>({ length: MAX_ARENA_PLAYERS }).fill(null);
      let hostId = entries[0].clientId;

      for (const assign of balanced.assignments) {
        const entry = entryById.get(assign.id);
        if (!entry) continue;
        if (assign.slot === 0) hostId = entry.clientId;
        players[assign.slot] = {
          slot: assign.slot,
          clientId: entry.clientId,
          profileId: entry.profileId,
          name: entry.name,
          faction: assign.faction,
          elo: entry.elo,
          ready: true,
          connected: true,
          latestInput: neutralInput(),
          lastInputMs: -Infinity,
          queuedCastSlot: null,
          queuedGuard: false,
        };
      }

      const room: ArenaRoom = {
        roomCode,
        isPublic: false,
        queueType: 'ranked',
        mapId: chosenMap,
        matchMode,
        maxPlayers: entries.length,
        hostId,
        createdAtMs: now,
        players,
        match: null,
        eloScored: false,
        chatMessages: [],
        ticTacToe: freshTicTacToeState(hostId),
        rpsChoices: new Map(),
      };
      rooms.set(roomCode, room);

      for (const p of getActivePlayers(room)) {
        const cli = clients.get(p.clientId);
        if (cli) cli.roomCode = roomCode;
      }

      // Initialize ranked match countdown immediately for the balanced cohort
      tryStartRoomMatch(room, false);
      const snapshot = serializeRoom(room);

      for (const p of getActivePlayers(room)) {
        const cli = clients.get(p.clientId);
        if (!cli) continue;
        sendToClient(cli, {
          type: 'ranked_queue_status',
          status: {
            queued: false,
            matchMode,
            targetPlayers: entries.length,
            queuePosition: 0,
            compatibleCount: entries.length,
            waitSec: 0,
            currentTolerance: 150,
            averageQueueElo: balanced.summary.averageElo,
            estimatedWaitSec: 0,
          },
        });
        sendToClient(cli, {
          type: 'ranked_match_found',
          yourSlot: p.slot,
          room: snapshot,
          balanceSummary: balanced.summary,
        });
        sendToClient(cli, {
          type: 'room_joined',
          yourSlot: p.slot,
          room: snapshot,
        });
      }

      formedAny = true;
    }

    if (rankedQueue.size > 0 && !formedAny) {
      broadcastRankedQueueStatuses();
    } else if (rankedQueue.size > 0) {
      broadcastRankedQueueStatuses();
    }
  };

  const handleMessage = async (client: ConnectedClient, msg: ArenaClientMessage) => {
    switch (msg.type) {
      case 'list_rooms': {
        sendToClient(client, { type: 'room_list', rooms: listPublicRooms() });
        break;
      }

      case 'register_profile': {
        const uid = await verifyRankedToken(msg.idToken);
        if (!uid || client.ws.readyState !== WebSocket.OPEN) {
          sendArenaError(client, 'Verified Google sign-in is required for ranked identity.');
          break;
        }
        if (client.verifiedUid && client.verifiedUid !== uid) {
          sendArenaError(client, 'Ranked identity cannot change during this connection.');
          break;
        }
        const persistedProfile = await loadRankedProfile(uid);
        if (client.ws.readyState !== WebSocket.OPEN) break;
        client.verifiedUid = uid;
        client.profileId = uid;
        if (msg.name) {
          client.peerName = sanitizePlayerName(msg.name, client.peerName);
        }
        if (persistedProfile) { profilesById.set(uid, persistedProfile); pruneProfiles(); }
        const profile = resolveOrCreateProfile(client);
        sendToClient(client, { type: 'elo_profile_updated', profile });
        break;
      }

      case 'join_ranked_queue': {
        if (!client.verifiedUid || client.verifiedUid !== client.profileId) {
          sendArenaError(client, 'Register a verified account before joining ranked matchmaking.');
          break;
        }
        if (client.roomCode) removeClientFromRoom(client);
        const name = sanitizePlayerName(msg.name, 'Cultivator');
        client.peerName = name;
        const faction = parseFaction(msg.faction, 'human');
        const matchMode = parseMatchMode(msg.matchMode, 'ffa');
        const targetPlayers = sanitizeMaxPlayers(msg.targetPlayers, MAX_ARENA_PLAYERS);
        const preferredMapId: ArenaMapId = isArenaMapId(msg.preferredMapId)
          ? msg.preferredMapId
          : 'crimson_graveyard';
        const profile = resolveOrCreateProfile(client);

        rankedQueue.set(client.id, {
          clientId: client.id,
          profileId: profile.profileId,
          name,
          faction,
          matchMode,
          targetPlayers,
          preferredMapId,
          elo: profile.elo,
          queuedAtMs: Date.now(),
        });
        processRankedQueue();
        break;
      }

      case 'leave_ranked_queue': {
        removeFromRankedQueue(client, true);
        break;
      }

      case 'create_room': {
        const previous = client.roomCode ? rooms.get(client.roomCode) : undefined;
        const freesRoom = previous !== undefined && getActivePlayers(previous).length === 1;
        if (rooms.size >= maxRooms && !freesRoom) {
          sendArenaError(client, 'Room capacity reached. Join an existing room or try again shortly.');
          break;
        }
        removeFromRankedQueue(client, false);
        if (client.roomCode) removeClientFromRoom(client);
        const roomCode = generateRoomCode(rooms);
        const faction = parseFaction(msg.faction, 'human');
        const mapId: ArenaMapId = isArenaMapId(msg.mapId) ? msg.mapId : 'crimson_graveyard';
        const maxPlayers = sanitizeMaxPlayers(msg.maxPlayers, MAX_ARENA_PLAYERS);
        const matchMode = parseMatchMode(msg.matchMode, 'ffa');
        const queueType: ArenaQueueType = 'casual'; // Ranked rooms are created only by verified matchmaking.
        const name = sanitizePlayerName(msg.name, 'Cultivator');
        client.peerName = name;
        const profile = resolveOrCreateProfile(client);

        const player0: RoomPlayer = {
          slot: 0,
          clientId: client.id,
          profileId: profile.profileId,
          name,
          faction,
          elo: profile.elo,
          ready: false,
          connected: true,
          latestInput: neutralInput(),
          lastInputMs: -Infinity,
          queuedCastSlot: null,
          queuedGuard: false,
        };
        const players = Array.from<RoomPlayer | null>({ length: MAX_ARENA_PLAYERS }).fill(null);
        players[0] = player0;
        const room: ArenaRoom = {
          roomCode,
          isPublic: msg.isPublic !== false,
          queueType,
          mapId,
          matchMode,
          maxPlayers,
          hostId: client.id,
          createdAtMs: Date.now(),
          players,
          match: null,
          eloScored: false,
          chatMessages: [],
          ticTacToe: freshTicTacToeState(client.id),
          rpsChoices: new Map(),
        };
        rooms.set(roomCode, room);
          client.roomCode = roomCode;
        sendToClient(client, {
          type: 'room_joined',
          yourSlot: 0,
          room: serializeRoom(room),
        });
        break;
      }

      case 'join_room': {
        removeFromRankedQueue(client, false);
        const targetCode = normalizeRoomCode(msg.roomCode);
        const room = rooms.get(targetCode);
        if (!room) {
          sendToClient(client, { type: 'error', message: `Room "${targetCode}" not found.` });
          return;
        }
        if (room.match && (room.match.phase === 'countdown' || room.match.phase === 'fighting')) {
          sendToClient(client, {
            type: 'error',
            message: `Room "${targetCode}" is currently in battle. Wait for the round to finish.`,
          });
          return;
        }
        if (room.queueType === 'ranked' && client.roomCode !== targetCode) {
          sendArenaError(client, 'Ranked rooms are reserved for their matched players.');
          return;
        }
        if (client.roomCode === targetCode) {
          const current = room.players.find(p => p?.clientId === client.id);
          if (current) sendToClient(client, {type:'room_joined', yourSlot: current.slot, room:serializeRoom(room)});
          return;
        }
        let openIdx = -1;
        for (let i = 0; i < room.maxPlayers; i += 1) {
          if (room.players[i] === null) {
            openIdx = i;
            break;
          }
        }
        if (openIdx === -1) {
          sendToClient(client, {
            type: 'error',
            message: `Room "${targetCode}" is already full (${room.maxPlayers}/${room.maxPlayers}).`,
          });
          return;
        }
        if (client.roomCode) removeClientFromRoom(client);

        const activeBefore = getActivePlayers(room);
        const humanCount = activeBefore.filter((p) => p.faction === 'human').length;
        const soulCount = activeBefore.filter((p) => p.faction === 'soul_hall').length;
        const defaultFaction: ArenaFactionId = soulCount < humanCount ? 'soul_hall' : 'human';
        const faction = parseFaction(msg.faction, defaultFaction);
        const name = sanitizePlayerName(msg.name, `Challenger ${openIdx + 1}`);
        client.peerName = name;
        const profile = resolveOrCreateProfile(client);
        room.players[openIdx] = {
          slot: openIdx,
          clientId: client.id,
          profileId: profile.profileId,
          name,
          faction,
          elo: profile.elo,
          ready: false,
          connected: true,
          latestInput: neutralInput(),
          lastInputMs: -Infinity,
          queuedCastSlot: null,
          queuedGuard: false,
        };
        if (room.match && room.match.phase === 'finished') {
          room.match = null;
          room.eloScored = false;
          for (const p of room.players) {
            if (p) p.ready = false;
          }
        }
        client.roomCode = targetCode;
        sendToClient(client, {
          type: 'room_joined',
          yourSlot: openIdx,
          room: serializeRoom(room),
        });
        broadcastRoomState(room);
        // Notify Ocrianano peers in the same room of updated peerCount
        const ch = ankiChannels.get(targetCode);
        if (ch && ch.subscribers.size > 0) {
          const peerCount = getAnkiAudienceIds(targetCode).size;
          for (const subId of ch.subscribers) {
            if (subId === client.id) continue;
            sendToClient(clients.get(subId), {
              type: 'anki_deck_state',
              roomCode: targetCode,
              deck: ch.deck,
              peerCount,
            });
          }
        }
        break;
      }

      case 'room_chat': {
        const room = client.roomCode ? rooms.get(client.roomCode) : undefined;
        if (!room) break;
        const rate = chatRateLimiter.check(`arena-chat:${client.id}`);
        if (!rate.allowed) {
          sendArenaError(client, 'Chat is being sent too quickly. Please slow down.');
          break;
        }
        if (sanitizeArenaChatText(msg.text, blockedChatTerms)) broadcastRoomChat(room, client, 'message', msg.text);
        break;
      }

      case 'room_poke': {
        const room = client.roomCode ? rooms.get(client.roomCode) : undefined;
        if (!room) break;
        const rate = pokeRateLimiter.check(`arena-poke:${client.id}`);
        if (!rate.allowed) {
          sendArenaError(client, 'Pokes are limited briefly to keep the room comfortable.');
          break;
        }
        const target = getActivePlayers(room).find((player) => player.clientId === msg.targetId && player.clientId !== client.id);
        if (target) broadcastRoomChat(room, client, 'poke', `${client.peerName} poked ${target.name} 👋`);
        break;
      }

      case 'room_rps_choose': {
        const room = client.roomCode ? rooms.get(client.roomCode) : undefined;
        if (!room || !getActivePlayers(room).some((player) => player.clientId === client.id)) break;
        if (msg.choice !== 'rock' && msg.choice !== 'paper' && msg.choice !== 'scissors') break;
        if (room.rpsChoices.has(client.id) || room.rpsChoices.size >= 2) break;
        room.rpsChoices.set(client.id, msg.choice);
        broadcastRoomState(room);
        break;
      }
      case 'room_rps_reset': {
        const room = client.roomCode ? rooms.get(client.roomCode) : undefined;
        if (!room || room.hostId !== client.id) break;
        room.rpsChoices.clear();
        broadcastRoomState(room);
        break;
      }
      case 'room_ttt_reset': {
        const room = client.roomCode ? rooms.get(client.roomCode) : undefined;
        if (!room || room.hostId !== client.id) break;
        room.ticTacToe = freshTicTacToeState(client.id);
        broadcastTicTacToe(room);
        break;
      }

      case 'room_ttt_move': {
        const room = client.roomCode ? rooms.get(client.roomCode) : undefined;
        const index = Number(msg.index);
        if (!room || !Number.isInteger(index) || index < 0 || index > 8) break;
        const state = room.ticTacToe;
        if (state.winnerId || state.draw || state.board[index]) break;
        const isFirstOAssignment = !state.oPlayerId && state.nextPlayerId === null && state.xPlayerId !== client.id;
        if (!isFirstOAssignment && state.nextPlayerId !== client.id) break;
        let mark: 'X' | 'O';
        if (state.xPlayerId === client.id) mark = 'X';
        else if (state.oPlayerId === client.id) mark = 'O';
        else if (!state.oPlayerId) {
          state.oPlayerId = client.id;
          mark = 'O';
        } else break;
        state.board[index] = mark;
        const winningMark = ticTacToeWinner(state.board);
        if (winningMark) state.winnerId = winningMark === 'X' ? state.xPlayerId : state.oPlayerId;
        else if (state.board.every(Boolean)) state.draw = true;
        else state.nextPlayerId = mark === 'X' ? state.oPlayerId : state.xPlayerId;
        broadcastTicTacToe(room);
        break;
      }

      case 'room_file_offer': {
        const room = client.roomCode ? rooms.get(client.roomCode) : undefined;
        if (!room) break;
        const rate = fileStartRateLimiter.check(`arena-file-offer:${client.id}`);
        if (!rate.allowed) {
          sendArenaError(client, 'File sharing is temporarily rate limited.');
          break;
        }
        const fileName = sanitizeArenaFileName(msg.name);
        const size = typeof msg.size === 'number' && Number.isFinite(msg.size) ? Math.max(0, Math.min(msg.size, 50 * 1024 * 1024 * 1024)) : 0;
        if (!fileName || size <= 0 || size > maxFileBytes) {
          sendArenaError(client, `Shared files must be between 1 byte and ${Math.floor(maxFileBytes / (1024 * 1024))} MB on this server.`);
          break;
        }
        const mime = sanitizeArenaMime(msg.mime);
        broadcastRoomChat(room, client, 'file', `${client.peerName} shared ${fileName || 'a file'} (${Math.round(size / 1024 / 1024)} MB, ${mime || 'unknown type'})`);
        break;
      }

      case 'room_file_start': {
        const room = client.roomCode ? rooms.get(client.roomCode) : undefined;
        const rate = fileStartRateLimiter.check(`arena-file-start:${client.id}`);
        if (!rate.allowed) {
          sendArenaError(client, 'File sharing is temporarily rate limited.');
          break;
        }
        const name = sanitizeArenaFileName(msg.name);
        const size = typeof msg.size === 'number' && Number.isFinite(msg.size) ? Math.max(0, Math.min(msg.size, 50 * 1024 * 1024 * 1024)) : 0;
        const totalChunks = Number.isInteger(msg.totalChunks) ? Math.max(1, Math.min(msg.totalChunks, MAX_ARENA_FILE_CHUNKS)) : 0;
        const transferId = sanitizeArenaFileName(msg.transferId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
        const expectedChunks = getArenaFileChunkCount(size);
        const rejectTransfer = (reason: string) => {
          sendArenaError(client, reason);
          if (transferId) sendToClient(client, {type:'room_file_abort', transferId, reason});
        };
        if (!room || !name || !transferId || !totalChunks || totalChunks !== expectedChunks || size <= 0 || size > maxFileBytes) {
          rejectTransfer(`Shared files must be between 1 byte and ${maxFileBytes} bytes (up to ${(maxFileBytes / 1048576).toFixed(0)} MB) on this server.`);
          break;
        }
        if (fileTransfers.has(transferId)) {
          rejectTransfer('That file transfer id is already in use.');
          break;
        }
        if (fileTransfers.size >= maxTransfers || activeTransfersFor(client.id).length >= MAX_ACTIVE_FILE_TRANSFERS_PER_CLIENT) {
          rejectTransfer('Finish the current file transfers before starting another.');
          break;
        }
        const transfer: RoomFileTransferState = {
          transferId,
          roomCode: room.roomCode,
          senderId: client.id,
          senderName: client.peerName,
          name,
          size,
          mime: sanitizeArenaMime(msg.mime),
          totalChunks,
          receivedChunks: new Set<number>(),
          expiresAtMs: Date.now() + 15 * 60_000,
        };
        fileTransfers.set(transferId, transfer);
        sendToClient(client, { type: 'room_file_accepted', transferId });
        broadcastFileMessage(room, client.id, { type: 'room_file_start', transfer });
        break;
      }

      case 'room_file_chunk': {
        const transfer = fileTransfers.get(msg.transferId);
        const room = client.roomCode ? rooms.get(client.roomCode) : undefined;
        if (!transfer || !room || transfer.roomCode !== room.roomCode || transfer.senderId !== client.id) return;
        if (Date.now() > transfer.expiresAtMs || !Number.isInteger(msg.index) || msg.index < 0 || msg.index >= transfer.totalChunks) return;
        if (!isSafeArenaBase64Chunk(msg.data)) return;
        const expectedBytes = Math.min(ARENA_FILE_CHUNK_BYTES, transfer.size - msg.index * ARENA_FILE_CHUNK_BYTES);
        if (msg.data.length !== 4 * Math.ceil(expectedBytes / 3) || msg.data.length / 4 * 3 - (msg.data.endsWith('==') ? 2 : msg.data.endsWith('=') ? 1 : 0) !== expectedBytes) return;
        if (transfer.receivedChunks.has(msg.index)) return;
        const hasSlowRecipient = room.players.some((player) => {
          if (!player || player.clientId === client.id) return false;
          const recipient = clients.get(player.clientId);
          return Boolean(recipient && recipient.ws.readyState === WebSocket.OPEN && recipient.ws.bufferedAmount > MAX_ARENA_FILE_RELAY_BUFFERED_BYTES);
        });
        if (hasSlowRecipient) {
          const reason = 'File transfer stopped because a room member’s connection is receiving too slowly.';
          fileTransfers.delete(transfer.transferId);
          broadcastFileMessage(room, client.id, { type: 'room_file_abort', transferId: transfer.transferId, reason });
          sendToClient(client, { type: 'room_file_abort', transferId: transfer.transferId, reason });
          break;
        }
        transfer.receivedChunks.add(msg.index);
        broadcastFileMessage(room, client.id, { type: 'room_file_chunk', transferId: transfer.transferId, index: msg.index, data: msg.data });
        if (transfer.receivedChunks.size >= transfer.totalChunks) {
          fileTransfers.delete(transfer.transferId);
          sendToClient(client, {type:'room_file_complete', transferId:transfer.transferId});
        }
        break;
      }

      case 'leave_room': {
        removeClientFromRoom(client);
        break;
      }

      case 'update_selection': {
        const room = client.roomCode ? rooms.get(client.roomCode) : undefined;
        if (!room) return;
        const player = room.players.find((p) => p?.clientId === client.id);
        if (!player) return;

        if (room.match && (room.match.phase === 'countdown' || room.match.phase === 'fighting')) {
          return;
        }

        if (msg.faction !== undefined) {
          player.faction = parseFaction(msg.faction, player.faction);
        }
        if (room.hostId === client.id) {
          if (msg.mapId !== undefined && isArenaMapId(msg.mapId)) {
            room.mapId = msg.mapId;
          }
          if (msg.matchMode !== undefined) {
            room.matchMode = parseMatchMode(msg.matchMode, room.matchMode);
          }
          if (msg.maxPlayers !== undefined) {
            const activeCount = getActivePlayers(room).length;
            room.maxPlayers = Math.max(activeCount, sanitizeMaxPlayers(msg.maxPlayers, room.maxPlayers));
            compactRoomSlots(room);
          }
        }
        if (typeof msg.ready === 'boolean') {
          player.ready = msg.ready;
        }
        broadcastRoomState(room);

        const active = getActivePlayers(room);
        if (active.length >= 2 && active.every((p) => p.ready)) {
          tryStartRoomMatch(room);
        }
        break;
      }

      case 'balance_lobby': {
        const room = client.roomCode ? rooms.get(client.roomCode) : undefined;
        if (!room || room.hostId !== client.id) return;
        if (room.match && (room.match.phase === 'countdown' || room.match.phase === 'fighting')) {
          return;
        }
        applyDynamicLobbyBalancing(room);
        broadcastRoomState(room);
        break;
      }

      case 'start_match': {
        const room = client.roomCode ? rooms.get(client.roomCode) : undefined;
        if (!room || room.hostId !== client.id) return;
        const active = getActivePlayers(room);
        if (active.length < 2) {
          sendToClient(client, { type: 'error', message: 'Waiting for at least 2 players to start battle.' });
          return;
        }
        tryStartRoomMatch(room);
        break;
      }

      case 'rematch': {
        const room = client.roomCode ? rooms.get(client.roomCode) : undefined;
        if (!room || room.match?.phase === 'countdown' || room.match?.phase === 'fighting') return;
        const active = getActivePlayers(room);
        if (active.length < 2) {
          room.match = null;
          if (active[0]) active[0].ready = false;
          broadcastRoomState(room);
          return;
        }
        tryStartRoomMatch(room);
        break;
      }

      case 'input': {
        const room = client.roomCode ? rooms.get(client.roomCode) : undefined;
        // A pre-fight packet is not input for a later round.
        if (!room || room.match?.phase !== 'fighting') return;
        const player = room.players.find((p) => p?.clientId === client.id);
        if (!player) return;
        const frame = sanitizeInputFrame(msg.frame);
        player.latestInput = frame;
        player.lastInputMs = performance.now();
        if (frame.castSlot !== null && player.queuedCastSlot === null) {
          player.queuedCastSlot = frame.castSlot;
        }
        if (frame.guardPressed) {
          player.queuedGuard = true;
        }
        break;
      }

      case 'anki_subscribe': {
        const roomCode = normalizeRoomCode(msg.roomCode);
        if (!roomCode) {
          sendToClient(client, { type: 'error', message: 'Valid battle room code required for Anki sync.' });
          return;
        }
        client.peerName = sanitizeDisplayText(msg.name, 22, client.peerName || 'Ocrianano');
        if (msg.surface === 'arena' || msg.surface === 'ocrianano') {
          client.surface = msg.surface;
        }
        if (!client.ankiRooms.has(roomCode) && client.ankiRooms.size >= MAX_ANKI_SUBSCRIPTIONS_PER_CLIENT) {
          sendArenaError(client, 'Study room subscription limit reached. Leave another study room first.');
          break;
        }
        const ch = getOrCreateAnkiChannel(roomCode);
        if (!ch) { sendArenaError(client, 'Study room capacity reached. Try again shortly.'); break; }
        ch.subscribers.add(client.id);
        client.ankiRooms.add(roomCode);

        const peerCount = getAnkiAudienceIds(roomCode).size;
        sendToClient(client, {
          type: 'anki_subscribed',
          roomCode,
          deck: ch.deck,
          peerCount,
          roomExists: rooms.has(roomCode),
        });
        const room = rooms.get(roomCode);
        if (room) {
          broadcastRoomState(room);
        }
        break;
      }

      case 'anki_unsubscribe': {
        unsubscribeAnkiRoom(client, msg.roomCode);
        break;
      }

      case 'anki_push_deck': {
        const roomCode = normalizeRoomCode(msg.roomCode);
        if (!roomCode) return;
        if (!isClientAuthorizedForAnkiRoom(client, roomCode)) {
          sendToClient(client, {
            type: 'error',
            message: `Join or subscribe to Room "${roomCode}" before pushing an Anki deck.`,
          });
          return;
        }
        const ch = getOrCreateAnkiChannel(roomCode);
        if (!ch) { sendArenaError(client, 'Study room capacity reached. Try again shortly.'); break; }
        const actorName = resolveActorName(client, roomCode);
        const sanitized = sanitizeSyncedAnkiDeckInput(
          roomCode,
          msg,
          actorName,
          ch.deck?.revision ?? 0,
        );
        if (!sanitized) {
          sendToClient(client, {
            type: 'error',
            message: 'Anki deck must include at least one valid flashcard.',
          });
          return;
        }
        ch.deck = sanitized;
        const peerCount = getAnkiAudienceIds(roomCode).size;
        broadcastAnkiMessage(roomCode, {
          type: 'anki_deck_state',
          roomCode,
          deck: sanitized,
          peerCount,
          reason: `Deck "${sanitized.deckName}" synced by ${actorName}`,
        });
        const room = rooms.get(roomCode);
        if (room) {
          broadcastRoomState(room);
        }
        break;
      }

      case 'anki_study_card': {
        const roomCode = normalizeRoomCode(msg.roomCode);
        if (!roomCode) return;
        if (!isClientAuthorizedForAnkiRoom(client, roomCode)) return;
        const ch = ankiChannels.get(roomCode);
        if (!ch || !ch.deck) return;

        const actorName = resolveActorName(client, roomCode);
        const res = applyCardStudyUpdateToDeck(ch.deck, {
          cardId: String(msg.cardId ?? ''),
          deckId: msg.deckId,
          flipped: msg.flipped,
          rating: msg.rating,
          mastery: msg.mastery,
          actorName,
          updatedAtMs: msg.updatedAtMs,
        });
        if (!res || !res.applied) return;

        ch.deck = res.deck;
        const peerCount = getAnkiAudienceIds(roomCode).size;
        broadcastAnkiMessage(roomCode, {
          type: 'anki_card_synced',
          roomCode,
          deckId: res.deck.deckId,
          revision: res.deck.revision,
          card: res.card,
          actorName,
          peerCount,
        });
        break;
      }
    }
  };

  wss.on('connection', (ws, request: IncomingMessage) => {
    const ip = requestIp(request);
    connectionCountsByIp.set(ip, (connectionCountsByIp.get(ip) ?? 0) + 1);
    const id = `duelist-${nextClientSeq++}-${Math.random().toString(36).slice(2, 6)}`;
    const client: ConnectedClient = {
      id,
      profileId: id,
      verifiedUid: null,
      messageQueue: Promise.resolve(),
      pendingMessages: 0,
      pendingBytes: 0,
      alive: true,
      ws,
      roomCode: null,
      ankiRooms: new Set<string>(),
      peerName: 'Cultivator',
      surface: 'arena',
    };
    clients.set(client.id, client);

    sendToClient(client, {
      type: 'welcome',
      clientId: client.id,
      serverTimeMs: Date.now(),
      maxFileBytes,
      fileAdmission: true,
    });

    ws.on('pong', () => { client.alive = true; });
    ws.on('error', () => ws.terminate());
    ws.on('message', (rawData) => {
      const messageRate = messageRateLimiter.check(`arena-message:${client.id}`);
      if (!messageRate.allowed) {
        sendToClient(client, { type: 'error', message: 'Arena message rate limit exceeded.' });
        ws.close(1008, 'Rate limit exceeded');
        return;
      }
      if (closing || ws.readyState !== WebSocket.OPEN) return;
      const bytes = Array.isArray(rawData) ? rawData.reduce((sum, buf) => sum + buf.byteLength, 0) : rawData.byteLength;
      if (client.pendingMessages >= MAX_PENDING_MESSAGES || client.pendingBytes + bytes > MAX_PENDING_BYTES) {
        ws.close(1008, 'Arena message queue limit exceeded');
        return;
      }
      try {
        const text = typeof rawData === 'string' ? rawData : rawData.toString('utf8');
        const parsed = JSON.parse(text) as ArenaClientMessage;
        if (parsed && typeof parsed === 'object' && typeof parsed.type === 'string') {
          client.pendingMessages++;
          client.pendingBytes += bytes;
          client.messageQueue = client.messageQueue
            .then(() => { if (!closing && ws.readyState === WebSocket.OPEN) return handleMessage(client, parsed); })
            .catch(() => sendArenaError(client, 'Arena message could not be processed.'))
            .finally(() => { client.pendingMessages--; client.pendingBytes -= bytes; });
        }
      } catch {
        sendToClient(client, { type: 'error', message: 'Malformed arena message payload.' });
      }
    });

    ws.on('close', () => {
      const nextCount = Math.max(0, (connectionCountsByIp.get(ip) ?? 1) - 1);
      if (nextCount === 0) connectionCountsByIp.delete(ip);
      else connectionCountsByIp.set(ip, nextCount);
      removeFromRankedQueue(client, false);
      unsubscribeAnkiRoom(client);
      removeClientFromRoom(client);
      clients.delete(client.id);
      pruneProfiles();
    });
  });

  const matchmakingTimer = setInterval(() => {
    if (rankedQueue.size > 0) {
      processRankedQueue();
    }
  }, matchmakingIntervalMs);

  const heartbeatTimer = setInterval(() => {
    for (const client of clients.values()) {
      if (!client.alive || client.ws.readyState !== WebSocket.OPEN) {
        client.ws.terminate();
      } else {
        client.alive = false;
        client.ws.ping();
      }
    }
  }, 30_000);
  const fileCleanupTimer = setInterval(() => cleanupExpiredFileTransfers(), 30_000);

  const tickTimer = setInterval(() => {
    const now = Date.now();
    for (const room of rooms.values()) {
      if (!room.match) continue;
      if (room.match.phase !== 'countdown' && room.match.phase !== 'fighting') continue;
      const active = getActivePlayers(room);
      if (active.length === 0) continue;

      const playerById = new Map<string, RoomPlayer>();
      for (const p of active) {
        playerById.set(p.clientId, p);
      }

      const inputs: ArenaInputFrame[] = room.match.fighters.map((f) => {
        const p = playerById.get(f.id);
        if (!p) return neutralInput();
        if (performance.now() - p.lastInputMs > ARENA_INPUT_STALE_MS) {
          p.queuedCastSlot = null;
          p.queuedGuard = false;
          return { ...neutralInput(), aimHeading: p.latestInput.aimHeading };
        }
        const frame: ArenaInputFrame = {
          ...p.latestInput,
          castSlot: p.queuedCastSlot,
          guardPressed: p.queuedGuard,
        };
        p.queuedCastSlot = null;
        p.queuedGuard = false;
        return frame;
      });

      let countdownRemaining: number | undefined;
      if (room.match.phase === 'countdown') {
        const monotonicNow = performance.now();
        let deadline = countdownDeadlines.get(room.match);
        if (deadline === undefined) {
          deadline = monotonicNow + room.match.countdownSec * 1000;
          countdownDeadlines.set(room.match, deadline);
        }
        countdownRemaining = Math.max(0, (deadline - monotonicNow) / 1000);
      }
      stepArenaMatch(room.match, TICK_MS / 1000, inputs, countdownRemaining);
      if (room.match.phase !== 'countdown') countdownDeadlines.delete(room.match);

      const postStepPhase = room.match.phase as ArenaMatchState['phase'];
      if (postStepPhase === 'finished') {
        finalizeRankedMatchElo(room);
      }

      const snapMsg: ArenaServerMessage = {
        type: 'match_snapshot',
        match: room.match,
        serverTimeMs: now,
      };
      const encoded = JSON.stringify(snapMsg);
      for (const p of active) {
        sendToClient(clients.get(p.clientId), snapMsg, encoded);
      }

      if (postStepPhase === 'finished') {
        broadcastRoomState(room);
      }
    }
  }, TICK_MS);

  return {
    wss,
    resourceCounts: () => ({clients: clients.size, rooms: rooms.size, ankiChannels: ankiChannels.size, transfers: fileTransfers.size, rankedProfiles: profilesById.size}),
    close: () => {
      closing = true;
      clearInterval(matchmakingTimer);
      clearInterval(tickTimer);
      clearInterval(fileCleanupTimer);
      clearInterval(heartbeatTimer);
      fileTransfers.clear();
      for (const client of clients.values()) {
        client.ws.close();
      }
      wss.close();
    },
  };
}
