export type AnkiStudyRating = 'again' | 'hard' | 'good' | 'easy';

export interface SyncedAnkiCard {
  id: string;
  q: string;
  a: string;
  tags: string[];
  flipped: boolean;
  mastery: number; // 0..5
  reviewCount: number;
  lastRating: AnkiStudyRating | null;
  lastReviewedBy: string | null;
  updatedAtMs: number;
}

export interface SyncedAnkiDeckState {
  roomCode: string;
  deckId: string;
  deckName: string;
  sourceName: string;
  revision: number;
  updatedAtMs: number;
  lastSyncedBy: string;
  cards: SyncedAnkiCard[];
}

export interface AnkiSyncPeerInfo {
  clientId: string;
  name: string;
  surface: 'arena' | 'ocrianano';
}

export interface AnkiCardInputPayload {
  id?: string;
  q: string;
  a: string;
  tags?: string[];
  flipped?: boolean;
  mastery?: number;
  reviewCount?: number;
  lastRating?: AnkiStudyRating | null;
  lastReviewedBy?: string | null;
  updatedAtMs?: number;
}

export const ACTIVE_ARENA_ROOM_STORAGE_KEY = 'SERPENT_PEAKS_ACTIVE_ARENA_ROOM_V1';
export const OCRI_LOCAL_DECK_STORAGE_KEY = 'SERPENT_PEAKS_OCRI_DECK_V1';
export const MAX_SYNCED_ANKI_CARDS = 120;

const VALID_RATINGS: ReadonlySet<string> = new Set(['again', 'hard', 'good', 'easy']);

export function normalizeRoomCode(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
}

export function sanitizeDisplayText(raw: unknown, maxLen: number, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
  return cleaned || fallback;
}

export function sanitizeCardText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\t/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Deterministic 32-bit FNV-1a card ID generator so identical Q/A flashcards
 * parsed in Ocrianano preserve stable IDs across reloads and room syncs.
 */
export function deriveStableCardId(q: string, a: string, index = 0): string {
  const input = `${q.trim()}\u001f${a.trim()}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const hex = (hash >>> 0).toString(36);
  return `card_${hex}_${Math.max(0, Math.floor(index))}`;
}

export function sanitizeAnkiRating(raw: unknown): AnkiStudyRating | null {
  return typeof raw === 'string' && VALID_RATINGS.has(raw) ? (raw as AnkiStudyRating) : null;
}

export function sanitizeSyncedAnkiCard(
  raw: unknown,
  fallbackIndex: number,
  nowMs = Date.now(),
): SyncedAnkiCard | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const q = sanitizeCardText(obj.q, 500);
  const a = sanitizeCardText(obj.a, 1200);
  if (!q || !a) return null;

  const rawId = typeof obj.id === 'string' ? obj.id.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) : '';
  const id = rawId || deriveStableCardId(q, a, fallbackIndex);

  const tags = Array.isArray(obj.tags)
    ? obj.tags
        .filter((t): t is string => typeof t === 'string')
        .map((t) => t.trim().replace(/\s+/g, '-').slice(0, 28))
        .filter(Boolean)
        .slice(0, 8)
    : ['ocrianano'];

  const masteryRaw = typeof obj.mastery === 'number' && Number.isFinite(obj.mastery) ? obj.mastery : 0;
  const mastery = Math.max(0, Math.min(5, Math.round(masteryRaw)));

  const reviewRaw = typeof obj.reviewCount === 'number' && Number.isFinite(obj.reviewCount) ? obj.reviewCount : 0;
  const reviewCount = Math.max(0, Math.min(9999, Math.floor(reviewRaw)));

  const updatedRaw = typeof obj.updatedAtMs === 'number' && Number.isFinite(obj.updatedAtMs) ? obj.updatedAtMs : nowMs;
  const lastReviewedBy = sanitizeDisplayText(obj.lastReviewedBy, 28, '') || null;

  return {
    id,
    q,
    a,
    tags: tags.length > 0 ? tags : ['ocrianano'],
    flipped: Boolean(obj.flipped),
    mastery,
    reviewCount,
    lastRating: sanitizeAnkiRating(obj.lastRating),
    lastReviewedBy,
    updatedAtMs: Math.max(0, Math.floor(updatedRaw)),
  };
}

export function sanitizeSyncedAnkiDeckInput(
  roomCode: string,
  raw: unknown,
  senderName: string,
  prevRevision = 0,
  nowMs = Date.now(),
): SyncedAnkiDeckState | null {
  const normRoom = normalizeRoomCode(roomCode);
  if (!normRoom || !raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawCards = Array.isArray(obj.cards) ? obj.cards : [];

  const cards: SyncedAnkiCard[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < rawCards.length && cards.length < MAX_SYNCED_ANKI_CARDS; i += 1) {
    const cleanCard = sanitizeSyncedAnkiCard(rawCards[i], i, nowMs);
    if (!cleanCard) continue;
    let uniqueId = cleanCard.id;
    let suffix = 1;
    while (seenIds.has(uniqueId)) {
      uniqueId = `${cleanCard.id}_${suffix++}`;
    }
    cleanCard.id = uniqueId;
    seenIds.add(uniqueId);
    cards.push(cleanCard);
  }

  if (cards.length === 0) return null;

  const rawDeckId = typeof obj.deckId === 'string' ? obj.deckId.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) : '';
  const deckName = sanitizeDisplayText(obj.deckName, 96, 'Ocrianano Study Deck');
  const sourceName = sanitizeDisplayText(obj.sourceName, 96, deckName);
  const deckId = rawDeckId || `deck_${deriveStableCardId(deckName, cards[0].q, cards.length)}`;
  const cleanSender = sanitizeDisplayText(senderName, 24, 'Scholar');
  const updatedAtMs =
    typeof obj.updatedAtMs === 'number' && Number.isFinite(obj.updatedAtMs)
      ? Math.max(nowMs - 60_000, Math.floor(obj.updatedAtMs))
      : nowMs;

  return {
    roomCode: normRoom,
    deckId,
    deckName,
    sourceName,
    revision: Math.max(1, prevRevision + 1),
    updatedAtMs,
    lastSyncedBy: cleanSender,
    cards,
  };
}

export interface CardStudyUpdateInput {
  cardId: string;
  deckId?: string;
  flipped?: boolean;
  rating?: AnkiStudyRating;
  mastery?: number;
  actorName: string;
  updatedAtMs?: number;
}

/**
 * Applies a single card flip or spaced-repetition rating onto a SyncedAnkiDeckState
 * using idempotent last-write-wins semantics per card.
 */
export function applyCardStudyUpdateToDeck(
  deck: SyncedAnkiDeckState,
  update: CardStudyUpdateInput,
  nowMs = Date.now(),
): { deck: SyncedAnkiDeckState; card: SyncedAnkiCard; applied: boolean } | null {
  if (update.deckId && update.deckId !== deck.deckId) {
    return null;
  }
  const idx = deck.cards.findIndex((c) => c.id === update.cardId);
  if (idx === -1) return null;

  const existing = deck.cards[idx];
  const eventTs =
    typeof update.updatedAtMs === 'number' && Number.isFinite(update.updatedAtMs)
      ? Math.floor(update.updatedAtMs)
      : nowMs;

  // Last-write-wins guard against stale out-of-order updates
  if (eventTs > 0 && existing.updatedAtMs > 0 && eventTs < existing.updatedAtMs) {
    return { deck, card: existing, applied: false };
  }

  let nextMastery = existing.mastery;
  let nextReviewCount = existing.reviewCount;
  let nextLastRating = existing.lastRating;
  const validRating = sanitizeAnkiRating(update.rating);

  if (validRating) {
    nextLastRating = validRating;
    nextReviewCount = Math.min(9999, existing.reviewCount + 1);
    if (validRating === 'again') nextMastery = 0;
    else if (validRating === 'hard') nextMastery = Math.max(1, existing.mastery);
    else if (validRating === 'good') nextMastery = Math.min(5, existing.mastery + 1);
    else if (validRating === 'easy') nextMastery = Math.min(5, existing.mastery + 2);
  } else if (typeof update.mastery === 'number' && Number.isFinite(update.mastery)) {
    nextMastery = Math.max(0, Math.min(5, Math.round(update.mastery)));
  }

  const nextFlipped = typeof update.flipped === 'boolean' ? update.flipped : existing.flipped;
  const actorName = sanitizeDisplayText(update.actorName, 24, existing.lastReviewedBy ?? 'Scholar');

  const updatedCard: SyncedAnkiCard = {
    ...existing,
    flipped: nextFlipped,
    mastery: nextMastery,
    reviewCount: nextReviewCount,
    lastRating: nextLastRating,
    lastReviewedBy: validRating || typeof update.flipped === 'boolean' ? actorName : existing.lastReviewedBy,
    updatedAtMs: Math.max(existing.updatedAtMs, eventTs),
  };

  const nextCards = deck.cards.slice();
  nextCards[idx] = updatedCard;

  const nextDeck: SyncedAnkiDeckState = {
    ...deck,
    revision: deck.revision + 1,
    updatedAtMs: Math.max(deck.updatedAtMs, updatedCard.updatedAtMs),
    lastSyncedBy: actorName,
    cards: nextCards,
  };

  return { deck: nextDeck, card: updatedCard, applied: true };
}

export function computeDeckMasteryStats(deck: SyncedAnkiDeckState | null): {
  total: number;
  mastered: number;
  reviewed: number;
  percent: number;
} {
  if (!deck || deck.cards.length === 0) {
    return { total: 0, mastered: 0, reviewed: 0, percent: 0 };
  }
  let mastered = 0;
  let reviewed = 0;
  for (const card of deck.cards) {
    if (card.mastery >= 3) mastered += 1;
    if (card.reviewCount > 0) reviewed += 1;
  }
  const total = deck.cards.length;
  return {
    total,
    mastered,
    reviewed,
    percent: Math.round((mastered / total) * 100),
  };
}

export interface ActiveArenaRoomRef {
  roomCode: string;
  playerName: string;
  updatedAtMs: number;
}

export function readStoredActiveArenaRoom(): ActiveArenaRoomRef | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(ACTIVE_ARENA_ROOM_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ActiveArenaRoomRef>;
    const roomCode = normalizeRoomCode(parsed.roomCode);
    if (!roomCode) return null;
    return {
      roomCode,
      playerName: sanitizeDisplayText(parsed.playerName, 22, 'Cultivator'),
      updatedAtMs: typeof parsed.updatedAtMs === 'number' ? parsed.updatedAtMs : Date.now(),
    };
  } catch {
    return null;
  }
}

export function writeStoredActiveArenaRoom(roomCode: string | null, playerName = 'Cultivator'): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const norm = normalizeRoomCode(roomCode);
    if (!norm) {
      window.localStorage.removeItem(ACTIVE_ARENA_ROOM_STORAGE_KEY);
      return;
    }
    const payload: ActiveArenaRoomRef = {
      roomCode: norm,
      playerName: sanitizeDisplayText(playerName, 22, 'Cultivator'),
      updatedAtMs: Date.now(),
    };
    window.localStorage.setItem(ACTIVE_ARENA_ROOM_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage errors
  }
}
