import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocket } from 'ws';

import {
  DEFAULT_ARENA_ELO,
  balanceLobbyParticipants,
  computeQueueEloTolerance,
  computeRankedEloUpdates,
  getArenaRankTier,
  getEloKFactor,
  selectBalancedQueueCohort,
} from '../src/arena/arenaRanked.ts';
import { createArenaMatchState } from '../src/arena/arenaSimulation.ts';
import type { ArenaServerMessage } from '../src/arena/arenaTypes.ts';
import { attachArenaWebSocketServer } from '../server/arenaServer.ts';
import {
  simulateArenaCreateRule,
  simulateArenaUpdateRule,
  type MockAuth,
} from '../firestore.rules.test.ts';

function createMessageQueue(ws: WebSocket) {
  const queue: ArenaServerMessage[] = [];
  const waiters: Array<{predicate:(msg:ArenaServerMessage)=>boolean; resolve:(msg:ArenaServerMessage)=>void; timer:ReturnType<typeof setTimeout>}> = [];
  ws.on('message',raw=>{
    const msg=JSON.parse(raw.toString()) as ArenaServerMessage;
    const index=waiters.findIndex(w=>w.predicate(msg));
    if(index>=0){const [w]=waiters.splice(index,1);clearTimeout(w.timer);w.resolve(msg);}
    else queue.push(msg);
  });
  async function nextWhere(predicate:(msg:ArenaServerMessage)=>boolean,timeoutMs=4000):Promise<ArenaServerMessage>{
    const index=queue.findIndex(predicate);
    if(index>=0)return queue.splice(index,1)[0];
    return await new Promise((resolve,reject)=>{
      const waiter={predicate,resolve,timer:setTimeout(()=>{
        const i=waiters.indexOf(waiter);if(i>=0)waiters.splice(i,1);
        reject(new Error('Timed out waiting for '+predicate.toString()+'; buffered '+queue.slice(-8).map(m=>m.type==='room_state'?m.type+':'+m.room.balanceSummary.teamEloDiff:m.type).join(', ')));
      },timeoutMs)};
      waiters.push(waiter);
    });
  }
  return {nextWhere};
}

describe('Ranked Elo Math, Tiers & Dynamic 8P Lobby Balancing', () => {
  it('maps Elo ratings to cultivation rank tiers and provisional K-factors', () => {
    assert.equal(getArenaRankTier(850).id, 'initiate');
    assert.equal(getArenaRankTier(1050).id, 'disciple');
    assert.equal(getArenaRankTier(1200).id, 'adept');
    assert.equal(getArenaRankTier(1450).id, 'master');
    assert.equal(getArenaRankTier(1650).id, 'sovereign');
    assert.equal(getArenaRankTier(1900).id, 'celestial');

    assert.equal(getEloKFactor(1200, 0), 40);
    assert.equal(getEloKFactor(1500, 25), 32);
    assert.equal(getEloKFactor(2100, 40), 20);
  });

  it('computes 8-player FFA pairwise Elo and 4v4 Faction War underdog upset Elo', () => {
    const roster = Array.from({ length: 8 }, (_, idx) => ({
      id: `p-${idx}`,
      name: `Fighter ${idx + 1}`,
      faction: (idx < 4 ? 'human' : 'soul_hall') as 'human' | 'soul_hall',
      elo: 1200 + idx * 40,
    }));

    const ffaMatch = createArenaMatchState('crimson_graveyard', roster, {
      startImmediately: true,
      matchMode: 'ffa',
      queueType: 'ranked',
    });
    // Slot 0 (lowest Elo 1200) dominates and wins #1
    ffaMatch.fighters[0].kills = 5;
    ffaMatch.fighters[0].damageDealt = 1400;
    for (let i = 1; i < 8; i += 1) {
      ffaMatch.fighters[i].alive = false;
      ffaMatch.fighters[i].kills = 0;
      ffaMatch.fighters[i].damageDealt = (8 - i) * 60;
    }
    ffaMatch.phase = 'finished';
    ffaMatch.winnerSlot = 0;

    const stats = new Map(
      roster.map((r) => [r.id, { profileId: r.id, elo: r.elo, matchesPlayed: 15 }]),
    );
    const ffaUpdates = computeRankedEloUpdates(ffaMatch, stats);
    assert.equal(ffaUpdates.length, 8);
    const winnerUpd = ffaUpdates.find((u) => u.slot === 0)!;
    const lastUpd = ffaUpdates.find((u) => u.placement === 8)!;
    assert.ok(winnerUpd.delta > 20, `Expected strong #1 upset Elo gain, got ${winnerUpd.delta}`);
    assert.ok(lastUpd.delta < -10, `Expected last place Elo loss, got ${lastUpd.delta}`);

    // Faction War upset: underdogs (1100 avg) defeat favorites (1500 avg)
    const fwMatch = createArenaMatchState(
      'soul_foundry',
      [
        { id: 'u1', name: 'Underdog 1', faction: 'human', elo: 1100 },
        { id: 'u2', name: 'Underdog 2', faction: 'human', elo: 1100 },
        { id: 'f1', name: 'Favorite 1', faction: 'soul_hall', elo: 1500 },
        { id: 'f2', name: 'Favorite 2', faction: 'soul_hall', elo: 1500 },
      ],
      { startImmediately: true, matchMode: 'faction', queueType: 'ranked' },
    );
    fwMatch.phase = 'finished';
    fwMatch.winnerFaction = 'human';
    fwMatch.winnerSlot = 0;

    const fwUpdates = computeRankedEloUpdates(fwMatch, {
      u1: { elo: 1100, matchesPlayed: 20 },
      u2: { elo: 1100, matchesPlayed: 20 },
      f1: { elo: 1500, matchesPlayed: 20 },
      f2: { elo: 1500, matchesPlayed: 20 },
    });
    const underdogGain = fwUpdates.find((u) => u.id === 'u1')!.delta;
    const favoriteLoss = fwUpdates.find((u) => u.id === 'f1')!.delta;
    assert.ok(underdogGain >= 25, `Underdog upset should earn >=25 Elo, got ${underdogGain}`);
    assert.ok(favoriteLoss <= -25, `Favorite upset loss should lose >=25 Elo, got ${favoriteLoss}`);
  });

  it('dynamically balances 8 mixed-Elo players into equal-strength 4v4 Faction War teams and snake-seeds FFA', () => {
    const skewedElos = [1800, 1750, 1500, 1450, 1150, 1100, 950, 900];
    const players = skewedElos.map((elo, idx) => ({
      id: `pl-${idx}`,
      name: `War-${idx}`,
      elo,
      preferredFaction: (idx < 4 ? 'human' : 'soul_hall') as 'human' | 'soul_hall',
    }));

    const fw = balanceLobbyParticipants(players, 'faction');
    assert.equal(fw.assignments.length, 8);
    const humans = fw.assignments.filter((a) => a.faction === 'human');
    const souls = fw.assignments.filter((a) => a.faction === 'soul_hall');
    assert.equal(humans.length, 4);
    assert.equal(souls.length, 4);
    assert.equal(fw.summary.teamEloDiff, 0, 'Exact subset split must balance 4v4 sums to Δ0 Elo');
    assert.equal(fw.summary.balancePercent, 100);

    const ffa = balanceLobbyParticipants(players, 'ffa');
    assert.equal(ffa.assignments.length, 8);
    // Snake seed pairs highest with lowest in adjacent slots (0=1800, 1=900, 2=1750, 3=950...)
    assert.equal(ffa.assignments[0].elo, 1800);
    assert.equal(ffa.assignments[1].elo, 900);
    assert.equal(ffa.assignments[2].elo, 1750);
  });

  it('expands queue Elo tolerance over wait time and forms tightest cohorts first', () => {
    assert.equal(computeQueueEloTolerance(0), 150);
    assert.equal(computeQueueEloTolerance(10), 500);
    assert.equal(computeQueueEloTolerance(60), 1000);

    const now = 100_000;
    // Far-apart Elos at 0s wait should not match before grace/expansion
    const tooWide = selectBalancedQueueCohort(
      [
        { id: 'a', elo: 1000, matchMode: 'ffa', targetPlayers: 8, queuedAtMs: now - 500 },
        { id: 'b', elo: 1700, matchMode: 'ffa', targetPlayers: 8, queuedAtMs: now - 500 },
      ],
      now,
      4500,
    );
    assert.equal(tooWide, null);

    // Compatible cohort meets desired size immediately
    const tightCohort = selectBalancedQueueCohort(
      [
        { id: 'c1', elo: 1200, matchMode: 'ffa', targetPlayers: 2, queuedAtMs: now - 100 },
        { id: 'c2', elo: 1950, matchMode: 'ffa', targetPlayers: 2, queuedAtMs: now - 100 },
        { id: 'c3', elo: 1240, matchMode: 'ffa', targetPlayers: 2, queuedAtMs: now - 100 },
      ],
      now,
      4500,
    );
    assert.ok(tightCohort);
    assert.deepEqual(
      tightCohort.map((c) => c.id).sort(),
      ['c1', 'c3'],
    );
  });
});

describe('Firestore /arenaRankings Security Rules Invariants', () => {
  const verifiedAuth: MockAuth = { uid: 'cultivator_01', token: { email_verified: true } };
  const now = 1_750_000_000;
  const validPayload = {
    userId: 'cultivator_01',
    displayName: 'Xiao Yan',
    elo: 1240,
    peakElo: 1240,
    rankTier: 'Jade Adept',
    matchesPlayed: 3,
    wins: 2,
    losses: 1,
    kills: 5,
    preferredFaction: 'human',
    createdAt: now,
    updatedAt: now,
  };

  it('denies client ranking writes and allows only profile customization after server creation', () => {
    assert.equal(simulateArenaCreateRule('cultivator_01', validPayload, verifiedAuth, now), 'PERMISSION_DENIED');
    assert.equal(
      simulateArenaCreateRule('other_uid', validPayload, verifiedAuth, now),
      'PERMISSION_DENIED',
    );
    assert.equal(
      simulateArenaCreateRule(
        'cultivator_01',
        validPayload,
        { uid: 'cultivator_01', token: { email_verified: false } },
        now,
      ),
      'PERMISSION_DENIED',
    );
    assert.equal(
      simulateArenaCreateRule('cultivator_01', { ...validPayload, elo: 9999 }, verifiedAuth, now),
      'PERMISSION_DENIED',
    );
    assert.equal(
      simulateArenaCreateRule(
        'cultivator_01',
        { ...validPayload, peakElo: 1100 },
        verifiedAuth,
        now,
      ),
      'PERMISSION_DENIED',
    );
    assert.equal(
      simulateArenaCreateRule('cultivator_01', { ...validPayload, isAdmin: true }, verifiedAuth, now),
      'PERMISSION_DENIED',
    );

    const later = now + 10_000;
    assert.equal(
      simulateArenaUpdateRule(
        'cultivator_01',
        validPayload,
        { ...validPayload, displayName: 'New Name', preferredFaction: 'soul_hall', updatedAt: later },
        verifiedAuth,
        later,
      ),
      'ALLOW',
    );
    assert.equal(
      simulateArenaUpdateRule(
        'cultivator_01',
        validPayload,
        { ...validPayload, elo: 1280, peakElo: 1280, updatedAt: later },
        verifiedAuth,
        later,
      ),
      'PERMISSION_DENIED',
    );
    assert.equal(
      simulateArenaUpdateRule(
        'cultivator_01',
        validPayload,
        { ...validPayload, createdAt: later, updatedAt: later },
        verifiedAuth,
        later,
      ),
      'PERMISSION_DENIED',
    );
    assert.equal(
      simulateArenaUpdateRule(
        'cultivator_01',
        validPayload,
        { ...validPayload, matchesPlayed: 1, updatedAt: later },
        verifiedAuth,
        later,
      ),
      'PERMISSION_DENIED',
    );
  });
});

describe('WebSocket /ws/arena — Ranked Matchmaking Queue, Balancing & Elo Payout', () => {
  it('rejects ranked identity and queue access when Firebase token verification fails', async () => {
    const httpServer = http.createServer();
    const arenaHandle = attachArenaWebSocketServer(httpServer, {
      verifyRankedToken: async () => null,
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = httpServer.address();
    assert.ok(addr && typeof addr !== 'string');
    const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws/arena`);
    const queue = createMessageQueue(ws);
    try {
      await queue.nextWhere((m) => m.type === 'welcome');
      ws.send(JSON.stringify({ type: 'register_profile', idToken: 'invalid-token' }));
      const registrationError = await queue.nextWhere((m) => m.type === 'error');
      assert.match(registrationError.type === 'error' ? registrationError.message : '', /Verified Google sign-in/);
      ws.send(JSON.stringify({ type: 'join_ranked_queue', name: 'Guest', faction: 'human' }));
      const queueError = await queue.nextWhere((m) => m.type === 'error');
      assert.match(queueError.type === 'error' ? queueError.message : '', /verified account/);
    } finally {
      ws.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      arenaHandle.close();
    }
  });

  it('queues 8 mixed-Elo duelists into an auto-balanced 4v4 ranked battle and supports host auto-balance', async () => {
    const httpServer = http.createServer();
    const arenaHandle = attachArenaWebSocketServer(httpServer, {
      matchmakingGraceMs: 4000,
      matchmakingIntervalMs: 60,
      verifyRankedToken: async (token) => typeof token === 'string' ? token : null,
      loadRankedProfile: async () => null,
      saveRankedProfiles: async () => {},
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = httpServer.address();
    assert.ok(addr && typeof addr !== 'string');
    const wsUrl = `ws://127.0.0.1:${addr.port}/ws/arena`;

    const sockets = Array.from({ length: 8 }, () => new WebSocket(wsUrl));
    const queues = sockets.map((ws) => createMessageQueue(ws));

    try {
      await Promise.all(queues.map((q) => q.nextWhere((m) => m.type === 'welcome')));
      for (let i = 0; i < sockets.length; i += 1) {
        sockets[i].send(JSON.stringify({ type: 'register_profile', idToken: `ranked-8p-${i}`, profileId: 'spoofed-profile', name: `Ranked_${i + 1}` }));
      }
      await Promise.all(queues.map((q) => q.nextWhere((m) => m.type === 'elo_profile_updated')));

      // Client-supplied Elo hints cannot seed authoritative rankings.
      const elos = [1290, 1270, 1250, 1230, 1210, 1190, 1170, 1150];
      for (let i = 0; i < 8; i += 1) {
        sockets[i].send(
          JSON.stringify({
            type: 'join_ranked_queue',
            profileId: `ranked-8p-${i}`,
            name: `Ranked_${i + 1}`,
            faction: i < 4 ? 'human' : 'soul_hall',
            matchMode: 'faction',
            targetPlayers: 8,
            preferredMapId: 'crimson_graveyard',
            elo: elos[i],
            matchesPlayed: 12,
          }),
        );
      }

      const foundMsgs = await Promise.all(
        queues.map((q) => q.nextWhere((m) => m.type === 'ranked_match_found', 4000)),
      );
      await Promise.all(queues.map((q) => q.nextWhere((m) => m.type === 'room_joined', 4000)));
      const sample = foundMsgs[0];
      assert.equal(sample.type, 'ranked_match_found');
      assert.equal(sample.room.queueType, 'ranked');
      assert.equal(sample.room.players.length, 8);
      assert.equal(sample.room.matchMode, 'faction');
      assert.equal(sample.balanceSummary.teamEloDiff, 0);
      assert.equal(
        sample.room.players.filter((p) => p.faction === 'human').length,
        4,
      );
      assert.equal(
        sample.room.players.filter((p) => p.faction === 'soul_hall').length,
        4,
      );

      // Leave ranked room and verify custom lobby host `balance_lobby`
      for (const s of sockets) {
        s.send(JSON.stringify({ type: 'leave_room' }));
      }
      sockets[0].send(
        JSON.stringify({
          type: 'create_room',
          name: 'HostBalanced',
          faction: 'human',
          mapId: 'crimson_graveyard',
          matchMode: 'faction',
          maxPlayers: 4,
          isPublic: false,
          profileId: 'custom-0',
          elo: 1600,
        }),
      );
      const customHost = await queues[0].nextWhere(
        (m) => m.type === 'room_joined' && m.room.queueType === 'casual',
      );
      assert.equal(customHost.type, 'room_joined');
      const code = customHost.room.roomCode;

      const customElos = [1550, 1150, 1100];
      for (let i = 1; i <= 3; i += 1) {
        sockets[i].send(
          JSON.stringify({
            type: 'join_room',
            roomCode: code,
            name: `Guest_${i}`,
            faction: i === 1 ? 'human' : 'soul_hall',
            profileId: `custom-${i}`,
            elo: customElos[i - 1],
          }),
        );
        await queues[i].nextWhere((m) => m.type === 'room_joined');
      }

      // Verified profiles retain the actual ranked result when entering casual
      // rooms. They no longer become fake fresh profiles via client hints.
      const rosterMsg = await queues[0].nextWhere(m=>m.type==='room_state' && m.room.roomCode===code && m.room.players.length===4);
      assert.equal(rosterMsg.type,'room_state');
      const elosActual = rosterMsg.room.players.map(p=>p.elo);
      const total = elosActual.reduce((sum,elo)=>sum+elo,0);
      const optimum = Math.min(...elosActual.flatMap((elo,i)=>elosActual.slice(i+1).map(other=>Math.abs(2*(elo+other)-total)/2)));
      sockets[0].send(JSON.stringify({ type: 'balance_lobby' }));
      const balancedRoomMsg = await queues[0].nextWhere(
        (m) => m.type === 'room_state' && m.room.roomCode===code && m.room.players.length === 4 && m.room.balanceSummary.teamEloDiff === optimum,
      );
      assert.equal(balancedRoomMsg.type, 'room_state');
      assert.equal(balancedRoomMsg.room.balanceSummary.teamEloDiff, optimum);
    } finally {
      for (const ws of sockets) ws.close();
      arenaHandle.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  });

  it('forms a partial ranked match after grace period and pushes elo_profile_updated when resolved', async () => {
    const httpServer = http.createServer();
    const arenaHandle = attachArenaWebSocketServer(httpServer, {
      matchmakingGraceMs: 180,
      matchmakingIntervalMs: 50,
      verifyRankedToken: async (token) => typeof token === 'string' ? token : null,
      loadRankedProfile: async () => null,
      saveRankedProfiles: async () => {},
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = httpServer.address();
    assert.ok(addr && typeof addr !== 'string');
    const wsUrl = `ws://127.0.0.1:${addr.port}/ws/arena`;

    const wsA = new WebSocket(wsUrl);
    const wsB = new WebSocket(wsUrl);
    const qA = createMessageQueue(wsA);
    const qB = createMessageQueue(wsB);

    try {
      await Promise.all([
        qA.nextWhere((m) => m.type === 'welcome'),
        qB.nextWhere((m) => m.type === 'welcome'),
      ]);
      wsA.send(JSON.stringify({ type: 'register_profile', idToken: 'grace-a', profileId: 'spoof-a', name: 'Alpha' }));
      wsB.send(JSON.stringify({ type: 'register_profile', idToken: 'grace-b', profileId: 'spoof-b', name: 'Beta' }));
      await Promise.all([
        qA.nextWhere((m) => m.type === 'elo_profile_updated'),
        qB.nextWhere((m) => m.type === 'elo_profile_updated'),
      ]);

      // Queue both targeting 8P, compatible Elos -> should wait briefly then form 2P ranked match after 180ms grace
      wsA.send(
        JSON.stringify({
          type: 'join_ranked_queue',
          profileId: 'grace-a',
          name: 'Alpha',
          faction: 'human',
          matchMode: 'ffa',
          targetPlayers: 8,
          preferredMapId: 'crimson_graveyard',
          elo: DEFAULT_ARENA_ELO,
          matchesPlayed: 5,
        }),
      );
      wsB.send(
        JSON.stringify({
          type: 'join_ranked_queue',
          profileId: 'grace-b',
          name: 'Beta',
          faction: 'soul_hall',
          matchMode: 'ffa',
          targetPlayers: 8,
          preferredMapId: 'crimson_graveyard',
          elo: DEFAULT_ARENA_ELO + 60,
          matchesPlayed: 5,
        }),
      );

      const [foundA, foundB] = await Promise.all([
        qA.nextWhere((m) => m.type === 'ranked_match_found', 3000),
        qB.nextWhere((m) => m.type === 'ranked_match_found', 3000),
      ]);
      assert.equal(foundA.type, 'ranked_match_found');
      assert.equal(foundB.type, 'ranked_match_found');
      assert.equal(foundA.room.players.length, 2);

      // Player B retreats -> Alpha wins ranked match & receives elo_profile_updated + room_state eloUpdates
      wsB.send(JSON.stringify({ type: 'leave_room' }));
      const eloPush = await qA.nextWhere((m) => m.type === 'elo_profile_updated', 3000);
      assert.equal(eloPush.type, 'elo_profile_updated');
      assert.equal(eloPush.profile.profileId, 'grace-a');
      assert.ok(eloPush.profile.elo > DEFAULT_ARENA_ELO, 'Winner Elo must increase after ranked victory');
      assert.equal(eloPush.profile.wins, 1);

      const finishedState = await qA.nextWhere(
        (m) => m.type === 'room_state' && m.room.match?.phase === 'finished',
        3000,
      );
      assert.equal(finishedState.type, 'room_state');
      assert.ok(finishedState.room.match?.eloUpdates && finishedState.room.match.eloUpdates.length === 2);
    } finally {
      wsA.close();
      wsB.close();
      arenaHandle.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  });
});
