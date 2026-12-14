import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocket } from 'ws';

import {
  applyCardStudyUpdateToDeck,
  computeDeckMasteryStats,
  deriveStableCardId,
  normalizeRoomCode,
  sanitizeSyncedAnkiDeckInput,
} from '../src/ankiSync.ts';
import type { ArenaServerMessage } from '../src/arena/arenaTypes.ts';
import { attachArenaWebSocketServer } from '../server/arenaServer.ts';

function createMsgQueue(ws: WebSocket) {
  const queue: ArenaServerMessage[] = [];
  const waiters: Array<(msg: ArenaServerMessage) => void> = [];

  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString('utf8')) as ArenaServerMessage;
    const waiter = waiters.shift();
    if (waiter) waiter(msg);
    else queue.push(msg);
  });

  async function nextWhere(
    predicate: (msg: ArenaServerMessage) => boolean,
    timeoutMs = 3000,
  ): Promise<ArenaServerMessage> {
    for (let i = 0; i < queue.length; i += 1) {
      if (predicate(queue[i])) return queue.splice(i, 1)[0];
    }
    return await new Promise<ArenaServerMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Timed out waiting for WebSocket message'));
      }, timeoutMs);
      const pump = (msg: ArenaServerMessage) => {
        if (predicate(msg)) {
          clearTimeout(timer);
          resolve(msg);
        } else {
          waiters.push(pump);
        }
      };
      waiters.push(pump);
    });
  }

  return { queue, nextWhere };
}

describe('Anki Sync Model & Sanitization (src/ankiSync.ts)', () => {
  it('normalizes room codes, derives deterministic card IDs, and sanitizes deck payloads', () => {
    assert.equal(normalizeRoomCode(' ab-12_cd! '), 'AB12CD');
    const id1 = deriveStableCardId('What is F = ma?', 'Force = mass * acceleration', 0);
    const id2 = deriveStableCardId('What is F = ma?', 'Force = mass * acceleration', 0);
    assert.equal(id1, id2);

    const deck = sanitizeSyncedAnkiDeckInput(
      'ab12cd',
      {
        deckName: 'Ocrianano :: Physics',
        sourceName: 'Physics.pdf',
        cards: [
          { q: '  Q1  ', a: '  A1  ', mastery: 99, reviewCount: -5 },
          { q: '', a: 'invalid empty question' },
          { q: 'Q2', a: 'A2', flipped: true, mastery: 2, lastRating: 'good' },
        ],
      },
      'Xiao Yan',
      2,
      1700000000000,
    );

    assert.ok(deck);
    assert.equal(deck.roomCode, 'AB12CD');
    assert.equal(deck.revision, 3);
    assert.equal(deck.lastSyncedBy, 'Xiao Yan');
    assert.equal(deck.cards.length, 2);
    assert.equal(deck.cards[0].mastery, 5);
    assert.equal(deck.cards[0].reviewCount, 0);
    assert.equal(deck.cards[1].flipped, true);
    assert.equal(deck.cards[1].lastRating, 'good');
  });

  it('applies idempotent card flips and spaced-repetition ratings with LWW timestamp protection', () => {
    const baseDeck = sanitizeSyncedAnkiDeckInput(
      'ROOM1',
      {
        deckId: 'deck_test',
        deckName: 'Test Deck',
        sourceName: 'Test.txt',
        cards: [
          { id: 'c1', q: 'Prompt 1', a: 'Answer 1', updatedAtMs: 1000 },
          { id: 'c2', q: 'Prompt 2', a: 'Answer 2', mastery: 2, updatedAtMs: 1000 },
        ],
      },
      'Host',
      0,
      1000,
    );
    assert.ok(baseDeck);

    // Rate c1 'good' -> mastery 1, reviewCount 1
    const r1 = applyCardStudyUpdateToDeck(
      baseDeck,
      { cardId: 'c1', flipped: true, rating: 'good', actorName: 'Guest', updatedAtMs: 2000 },
      2000,
    );
    assert.ok(r1 && r1.applied);
    assert.equal(r1.card.flipped, true);
    assert.equal(r1.card.mastery, 1);
    assert.equal(r1.card.reviewCount, 1);
    assert.equal(r1.card.lastReviewedBy, 'Guest');

    // Stale update (timestamp < 2000) is ignored cleanly
    const stale = applyCardStudyUpdateToDeck(
      r1.deck,
      { cardId: 'c1', flipped: false, rating: 'again', actorName: 'OldPeer', updatedAtMs: 1500 },
      1500,
    );
    assert.ok(stale);
    assert.equal(stale.applied, false);
    assert.equal(stale.card.mastery, 1);

    // Rate c2 'easy' -> mastery 4 -> counts as mastered (>= 3)
    const r2 = applyCardStudyUpdateToDeck(
      r1.deck,
      { cardId: 'c2', rating: 'easy', actorName: 'Ocrianano', updatedAtMs: 3000 },
      3000,
    );
    assert.ok(r2 && r2.applied);
    assert.equal(r2.card.mastery, 4);

    const stats = computeDeckMasteryStats(r2.deck);
    assert.equal(stats.total, 2);
    assert.equal(stats.mastered, 1);
    assert.equal(stats.reviewed, 2);
    assert.equal(stats.percent, 50);
  });
});

describe('Direct WebSocket Anki Synchronization Across Multiplayer Battle Rooms (/ws/arena)', () => {
  it('syncs Ocrianano decks and live study updates across battle room duelists with room isolation', async () => {
    const httpServer = http.createServer();
    const arenaHandle = attachArenaWebSocketServer(httpServer);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = httpServer.address();
    assert.ok(addr && typeof addr !== 'string');
    const wsUrl = `ws://127.0.0.1:${addr.port}/ws/arena`;

    const wsHostA = new WebSocket(wsUrl);
    const wsGuestA = new WebSocket(wsUrl);
    const wsOcriA = new WebSocket(wsUrl);
    const wsHostB = new WebSocket(wsUrl);
    const wsLateOcri = new WebSocket(wsUrl);

    const qHostA = createMsgQueue(wsHostA);
    const qGuestA = createMsgQueue(wsGuestA);
    const qOcriA = createMsgQueue(wsOcriA);
    const qHostB = createMsgQueue(wsHostB);
    const qLateOcri = createMsgQueue(wsLateOcri);

    try {
      await Promise.all([
        qHostA.nextWhere((m) => m.type === 'welcome'),
        qGuestA.nextWhere((m) => m.type === 'welcome'),
        qOcriA.nextWhere((m) => m.type === 'welcome'),
        qHostB.nextWhere((m) => m.type === 'welcome'),
        qLateOcri.nextWhere((m) => m.type === 'welcome'),
      ]);

      // 1. Create Battle Room A & Battle Room B
      wsHostA.send(
        JSON.stringify({
          type: 'create_room',
          name: 'Xiao Yan',
          faction: 'human',
          mapId: 'crimson_graveyard',
          isPublic: true,
        }),
      );
      const joinedA = await qHostA.nextWhere((m) => m.type === 'room_joined');
      assert.equal(joinedA.type, 'room_joined');
      const roomCodeA = joinedA.room.roomCode;

      wsHostB.send(
        JSON.stringify({
          type: 'create_room',
          name: 'Other Host',
          faction: 'soul_hall',
          mapId: 'soul_foundry',
          isPublic: true,
        }),
      );
      const joinedB = await qHostB.nextWhere((m) => m.type === 'room_joined');
      assert.equal(joinedB.type, 'room_joined');
      const roomCodeB = joinedB.room.roomCode;
      assert.notEqual(roomCodeA, roomCodeB);

      // 2. Guest joins Battle Room A
      wsGuestA.send(
        JSON.stringify({
          type: 'join_room',
          roomCode: roomCodeA,
          name: 'Protector Wu',
          faction: 'soul_hall',
        }),
      );
      await qGuestA.nextWhere((m) => m.type === 'room_joined');

      // 3. Unsubscribed client cannot push into Room A
      wsLateOcri.send(
        JSON.stringify({
          type: 'anki_push_deck',
          roomCode: roomCodeA,
          deckName: 'Unauthorized',
          sourceName: 'Hack.txt',
          cards: [{ q: 'Q', a: 'A' }],
        }),
      );
      const unauthErr = await qLateOcri.nextWhere((m) => m.type === 'error');
      assert.equal(unauthErr.type, 'error');

      // 4. Ocrianano client subscribes to Room A without occupying a combat slot
      wsOcriA.send(
        JSON.stringify({
          type: 'anki_subscribe',
          roomCode: roomCodeA,
          name: 'Ocrianano Scholar',
          surface: 'ocrianano',
        }),
      );
      const subAck = await qOcriA.nextWhere((m) => m.type === 'anki_subscribed');
      assert.equal(subAck.type, 'anki_subscribed');
      assert.equal(subAck.roomCode, roomCodeA);
      assert.equal(subAck.roomExists, true);
      assert.equal(subAck.peerCount, 3); // 2 duelists + 1 Ocrianano client

      // 5. Ocrianano pushes an Anki deck -> Host A and Guest A instantly receive it
      wsOcriA.send(
        JSON.stringify({
          type: 'anki_push_deck',
          roomCode: roomCodeA,
          deckId: 'deck_bio_101',
          deckName: 'Ocrianano :: Cell Biology',
          sourceName: 'CellBiology.pdf',
          cards: [
            { id: 'c_mito', q: 'What is the powerhouse of the cell?', a: 'Mitochondria' },
            { id: 'c_atp', q: 'Primary cellular energy currency?', a: 'ATP' },
          ],
          updatedAtMs: Date.now(),
        }),
      );

      const [deckHostA, deckGuestA, deckOcriA] = await Promise.all([
        qHostA.nextWhere((m) => m.type === 'anki_deck_state'),
        qGuestA.nextWhere((m) => m.type === 'anki_deck_state'),
        qOcriA.nextWhere((m) => m.type === 'anki_deck_state'),
      ]);
      assert.equal(deckHostA.type, 'anki_deck_state');
      assert.equal(deckGuestA.type, 'anki_deck_state');
      assert.equal(deckOcriA.type, 'anki_deck_state');
      assert.equal(deckHostA.deck?.cards.length, 2);
      assert.equal(deckGuestA.deck?.deckName, 'Ocrianano :: Cell Biology');

      // 6. Guest A studies a card in Battle Room -> Ocrianano & Host A instantly sync
      wsGuestA.send(
        JSON.stringify({
          type: 'anki_study_card',
          roomCode: roomCodeA,
          deckId: 'deck_bio_101',
          cardId: 'c_mito',
          flipped: true,
          rating: 'good',
          updatedAtMs: Date.now() + 50,
        }),
      );

      const [cardOcriA, cardHostA] = await Promise.all([
        qOcriA.nextWhere((m) => m.type === 'anki_card_synced'),
        qHostA.nextWhere((m) => m.type === 'anki_card_synced'),
      ]);
      assert.equal(cardOcriA.type, 'anki_card_synced');
      assert.equal(cardHostA.type, 'anki_card_synced');
      assert.equal(cardOcriA.card.id, 'c_mito');
      assert.equal(cardOcriA.card.flipped, true);
      assert.equal(cardOcriA.card.mastery, 1);
      assert.equal(cardOcriA.card.reviewCount, 1);
      assert.equal(cardOcriA.actorName, 'Protector Wu');

      // 7. Ocrianano rates second card 'easy' -> Host A & Guest A immediately receive update
      wsOcriA.send(
        JSON.stringify({
          type: 'anki_study_card',
          roomCode: roomCodeA,
          deckId: 'deck_bio_101',
          cardId: 'c_atp',
          flipped: true,
          rating: 'easy',
          updatedAtMs: Date.now() + 100,
        }),
      );

      const guestCardUpdate = await qGuestA.nextWhere(
        (m) => m.type === 'anki_card_synced' && m.card.id === 'c_atp',
      );
      assert.equal(guestCardUpdate.type, 'anki_card_synced');
      assert.equal(guestCardUpdate.card.mastery, 2);
      assert.equal(guestCardUpdate.actorName, 'Ocrianano Scholar');

      // 8. Late subscriber receives authoritative synced state immediately
      wsLateOcri.send(
        JSON.stringify({
          type: 'anki_subscribe',
          roomCode: roomCodeA,
          name: 'Late Peer',
          surface: 'ocrianano',
        }),
      );
      const lateAck = await qLateOcri.nextWhere((m) => m.type === 'anki_subscribed');
      assert.equal(lateAck.type, 'anki_subscribed');
      assert.ok(lateAck.deck);
      assert.equal(lateAck.deck.cards[0].mastery, 1);
      assert.equal(lateAck.deck.cards[1].mastery, 2);

      // 9. Room B isolation: Room B host never received Room A deck/card broadcasts
      const leaked = qHostB.queue.some(
        (m) => m.type === 'anki_deck_state' || m.type === 'anki_card_synced',
      );
      assert.equal(leaked, false, 'Room B must remain isolated from Room A Anki deck sync');
    } finally {
      wsHostA.close();
      wsGuestA.close();
      wsOcriA.close();
      wsHostB.close();
      wsLateOcri.close();
      arenaHandle.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  });
});
