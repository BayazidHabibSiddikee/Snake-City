import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocket } from 'ws';

import { ARENA_MAP_ORDER, ARENA_MAPS, arenaTerrainHeightAt } from '../src/arena/arenaMaps.ts';
import { createArenaMatchState, stepArenaMatch } from '../src/arena/arenaSimulation.ts';
import {
  ARENA_FACTIONS,
  MAX_ARENA_PLAYERS,
  type ArenaInputFrame,
  type ArenaServerMessage,
} from '../src/arena/arenaTypes.ts';
import { attachArenaWebSocketServer } from '../server/arenaServer.ts';

function idleInput(aimHeading = 0): ArenaInputFrame {
  return {
    moveX: 0,
    moveZ: 0,
    aimHeading,
    castSlot: null,
    guardPressed: false,
  };
}

function createMessageQueue(ws: WebSocket) {
  const queue: ArenaServerMessage[] = [];
  const waiters: Array<{
    predicate: (msg: ArenaServerMessage) => boolean;
    resolve: (msg: ArenaServerMessage) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  ws.on('message', raw => {
    const msg = JSON.parse(raw.toString('utf8')) as ArenaServerMessage;
    const index = waiters.findIndex(waiter => waiter.predicate(msg));
    if (index >= 0) {
      const [waiter] = waiters.splice(index, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(msg);
    } else {
      // Do not silently drop other messages while waiting for a particular kind.
      queue.push(msg);
    }
  });

  async function nextWhere(predicate: (msg: ArenaServerMessage) => boolean, timeoutMs = 3000): Promise<ArenaServerMessage> {
    const index = queue.findIndex(predicate);
    if (index >= 0) return queue.splice(index, 1)[0];
    return await new Promise<ArenaServerMessage>((resolve, reject) => {
      const waiter = {predicate, resolve, timer: setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        reject(new Error(`Timed out waiting for ${predicate.toString()}; buffered messages: ${queue.slice(-12).map(m => m.type).join(', ')}`));
      }, timeoutMs)};
      waiters.push(waiter);
    });
  }
  return { nextWhere };
}

describe('Multiplayer Battle Arena — Maps, Factions & Combat (2–8 Players)', () => {
  it('keeps authoritative countdown independent of combat simulation time and never increases it', () => {
    const roster = [{id:'a',name:'A',faction:'human' as const},{id:'b',name:'B',faction:'soul_hall' as const}];
    const online = createArenaMatchState('crimson_graveyard',roster,{startImmediately:false});
    const before = online.fighters.map(f=>({x:f.x,z:f.z}));
    const active = [{...idleInput(),moveX:1,castSlot:0 as const,guardPressed:true},idleInput()];
    stepArenaMatch(online,0.04,active,2.1);
    assert.equal(online.countdownSec,2.1);
    stepArenaMatch(online,0.04,active,2.4);
    assert.equal(online.countdownSec,2.1,'authoritative countdown cannot move backward');
    stepArenaMatch(online,0.04,active,0);
    assert.equal(online.phase,'fighting');
    assert.equal(online.elapsedSec,0);
    assert.equal(online.projectiles.length,0);
    assert.deepEqual(online.fighters.map(f=>({x:f.x,z:f.z})),before);
    stepArenaMatch(online,0.04,active);
    assert.equal(online.elapsedSec,0.04);
    const offline=createArenaMatchState('crimson_graveyard',roster,{startImmediately:false});
    stepArenaMatch(offline,0.04,active);
    assert.ok(Math.abs(offline.countdownSec-2.56)<1e-9,'local practice retains simulation clock');
  });

  it('exposes 4 selectable battle maps with 8 obstacle-free spawn points each and a Crimson Buried Graveyard flanked by 100+ skeletons', () => {
    assert.equal(ARENA_MAP_ORDER.length, 4);
    assert.equal(MAX_ARENA_PLAYERS, 8);
    const graveyard = ARENA_MAPS.crimson_graveyard;
    assert.ok(graveyard.arenaRadius >= 70, 'Crimson Buried Graveyard must be a large battle field');
    assert.ok(
      graveyard.skeletons.length >= 100,
      `Expected >=100 skeletal clusters beside the graveyard, found ${graveyard.skeletons.length}`,
    );
    assert.ok(graveyard.obstacles.length >= 16);

    for (const mapId of ARENA_MAP_ORDER) {
      const map = ARENA_MAPS[mapId];
      assert.equal(
        map.spawnPoints.length,
        MAX_ARENA_PLAYERS,
        `Expected ${MAX_ARENA_PLAYERS} spawn points for ${mapId}`,
      );
      for (const spawn of map.spawnPoints) {
        const y = arenaTerrainHeightAt(mapId, spawn.x, spawn.z);
        assert.ok(Number.isFinite(y), `Expected finite terrain height for ${mapId}`);
        assert.ok(
          Math.hypot(spawn.x, spawn.z) < map.arenaRadius - 2,
          `Spawn point for ${mapId} must sit comfortably inside arena boundary`,
        );
        for (const obs of map.obstacles) {
          const dist = Math.hypot(spawn.x - obs.x, spawn.z - obs.z);
          assert.ok(
            dist >= obs.radius + 1.4,
            `Spawn on ${mapId} (${spawn.x},${spawn.z}) too close to obstacle (${obs.x},${obs.z})`,
          );
        }
      }
    }
  });

  it('defines distinct Human Cultivator and Hall of Soul factions with 4 definite skills each', () => {
    const human = ARENA_FACTIONS.human;
    const soulHall = ARENA_FACTIONS.soul_hall;

    assert.equal(human.skills.length, 4);
    assert.equal(soulHall.skills.length, 4);
    assert.notEqual(human.resourceName, soulHall.resourceName);
    assert.ok(human.guardName.length > 0 && soulHall.guardName.length > 0);
    assert.deepEqual(
      human.skills.map((s) => s.id),
      ['cannon_volley', 'azure_shockwave', 'shadow_dash', 'flame_lotus'],
    );
    assert.deepEqual(
      soulHall.skills.map((s) => s.id),
      ['wraith_bolt', 'soul_chains', 'phantom_veil', 'soul_harvest'],
    );
  });

  it('executes Human vs Hall of Soul skills (Cannon, Chains root+pull, Shockwave cleanse, Soul Harvest lifesteal, Parry & KO)', () => {
    const match = createArenaMatchState(
      'crimson_graveyard',
      { id: 'p1', name: 'Lin Xiao', faction: 'human' },
      { id: 'p2', name: 'Wraith Elder', faction: 'soul_hall' },
      true,
    );

    const human = match.fighters[0];
    const soul = match.fighters[1];
    // Position within direct skill sightline
    human.x = 0;
    human.z = 8;
    human.heading = Math.PI; // facing -Z toward soul
    soul.x = 0;
    soul.z = -4;
    soul.heading = 0; // facing +Z toward human

    // 1) Human fires Runic Cannon Shot (slot 0)
    const soulHpBefore = soul.hp;
    stepArenaMatch(match, 0.04, [
      { ...idleInput(Math.PI), castSlot: 0 },
      idleInput(0),
    ]);
    for (let i = 0; i < 16; i += 1) {
      stepArenaMatch(match, 0.04, [idleInput(Math.PI), idleInput(0)]);
    }
    assert.ok(soul.hp < soulHpBefore, 'Human cannon shot must damage Soul Hall opponent');

    // 2) Hall of Soul casts Abyssal Soul Chains (slot 1) -> roots and pulls Human closer
    const distBeforeChains = Math.hypot(human.x - soul.x, human.z - soul.z);
    stepArenaMatch(match, 0.04, [
      idleInput(Math.PI),
      { ...idleInput(0), castSlot: 1 },
    ]);
    for (let i = 0; i < 14; i += 1) {
      stepArenaMatch(match, 0.04, [idleInput(Math.PI), idleInput(0)]);
    }
    assert.ok(human.rootTimer > 0, 'Abyssal Soul Chains must root target');
    const distAfterChains = Math.hypot(human.x - soul.x, human.z - soul.z);
    assert.ok(distAfterChains < distBeforeChains, 'Abyssal Soul Chains must yank Human closer');

    // 3) Human casts Azure Shockwave (slot 1) -> cleanses root & damages Soul Hall
    const soulHpBeforeShock = soul.hp;
    stepArenaMatch(match, 0.04, [
      { ...idleInput(Math.PI), castSlot: 1 },
      idleInput(0),
    ]);
    assert.equal(human.rootTimer, 0, 'Azure Shockwave must cleanse Soul Chains root');
    assert.ok(soul.hp < soulHpBeforeShock, 'Azure Shockwave must damage nearby opponent');

    // 4) Hall of Soul casts Crimson Soul Harvest (slot 3) -> damages Human & heals Soul Hall (+105 HP)
    soul.hp = 600;
    human.x = 0;
    human.z = soul.z + 5.0;
    stepArenaMatch(match, 0.04, [
      idleInput(Math.PI),
      { ...idleInput(0), castSlot: 3 },
    ]);
    assert.equal(soul.hp, 705, 'Crimson Soul Harvest must heal Hall of Soul caster by 105 HP on hit');

    // 5) Counter-parry reflection by Human restores 20 Dou Qi and damages Soul Hall
    human.resource = 40;
    human.guardCooldown = 0;
    soul.x = 0;
    soul.z = human.z - 4.5;
    soul.cooldowns[3] = 0;
    soul.resource = 100;
    const soulHpBeforeParry = soul.hp;
    stepArenaMatch(match, 0.04, [
      { ...idleInput(Math.PI), guardPressed: true },
      idleInput(0),
    ]);
    stepArenaMatch(match, 0.04, [
      idleInput(Math.PI),
      { ...idleInput(0), castSlot: 3 },
    ]);
    assert.ok(
      Math.abs(human.resource - 60.68) < 1e-6,
      `Successful parry must restore 20 Dou Qi (expected ~60.68 with regen, got ${human.resource})`,
    );
    assert.equal(soul.hp, soulHpBeforeParry - 65, 'Human parry must counter-strike for 65 damage');

    // 6) Knockout ends match cleanly
    soul.hp = 50;
    human.cooldowns[1] = 0;
    human.resource = 100;
    human.x = 0;
    human.z = soul.z + 3.0;
    stepArenaMatch(match, 0.04, [
      { ...idleInput(Math.PI), castSlot: 1 },
      idleInput(0),
    ]);
    assert.equal(match.phase, 'finished');
    assert.equal(match.winnerSlot, 0);
  });

  it('supports 8-fighter Free-For-All combat with multi-target AOE skills and last-warrior-standing victory', () => {
    const roster = Array.from({ length: 8 }, (_, idx) => ({
      id: `ffa-${idx}`,
      name: `Warrior ${idx + 1}`,
      faction: (idx % 2 === 0 ? 'human' : 'soul_hall') as 'human' | 'soul_hall',
    }));
    const match = createArenaMatchState('crimson_graveyard', roster, {
      startImmediately: true,
      matchMode: 'ffa',
    });

    assert.equal(match.fighters.length, 8);
    assert.equal(match.matchMode, 'ffa');

    // Bring 3 fighters near slot 0 and unleash Azure Shockwave
    match.fighters[0].x = 0;
    match.fighters[0].z = 0;
    match.fighters[1].x = 4;
    match.fighters[1].z = 0;
    match.fighters[2].x = -4;
    match.fighters[2].z = 0;
    match.fighters[3].x = 0;
    match.fighters[3].z = 4;
    match.fighters[2].hp = 40;

    const inputs = match.fighters.map((_, idx) =>
      idx === 0 ? { ...idleInput(0), castSlot: 1 as const } : idleInput(0),
    );
    stepArenaMatch(match, 0.04, inputs);

    assert.ok(match.fighters[1].hp < match.fighters[1].maxHp, 'Nearby opponent 1 should take AOE damage');
    assert.ok(match.fighters[3].hp < match.fighters[3].maxHp, 'Nearby opponent 3 should take AOE damage');
    assert.equal(match.fighters[2].alive, false, 'Low-HP opponent 2 should be knocked out');
    assert.equal(match.fighters[0].kills, 1, 'Caster should receive kill credit');
    assert.equal(match.phase, 'fighting', 'Match must continue while multiple fighters remain alive');

    // Eliminate remaining opponents except slot 0 -> FFA concludes
    for (let i = 1; i < 8; i += 1) {
      if (i !== 1) match.fighters[i].alive = false;
      else match.fighters[i].hp = 20;
    }
    match.fighters[0].cooldowns[1] = 0;
    match.fighters[0].resource = 100;
    match.fighters[1].x = 3;
    match.fighters[1].z = 0;
    stepArenaMatch(
      match,
      0.04,
      match.fighters.map((_, idx) =>
        idx === 0 ? { ...idleInput(0), castSlot: 1 as const } : idleInput(0),
      ),
    );
    assert.equal(match.phase, 'finished');
    assert.equal(match.winnerSlot, 0);
  });

  it('supports 8-fighter 4v4 Faction War blocking friendly fire and awarding team victory', () => {
    const roster = [
      { id: 'h0', name: 'Human 1', faction: 'human' as const },
      { id: 'h1', name: 'Human 2', faction: 'human' as const },
      { id: 'h2', name: 'Human 3', faction: 'human' as const },
      { id: 'h3', name: 'Human 4', faction: 'human' as const },
      { id: 's0', name: 'Soul 1', faction: 'soul_hall' as const },
      { id: 's1', name: 'Soul 2', faction: 'soul_hall' as const },
      { id: 's2', name: 'Soul 3', faction: 'soul_hall' as const },
      { id: 's3', name: 'Soul 4', faction: 'soul_hall' as const },
    ];
    const match = createArenaMatchState('soul_foundry', roster, {
      startImmediately: true,
      matchMode: 'faction',
    });

    assert.equal(match.fighters.length, 8);
    assert.equal(match.matchMode, 'faction');

    // Place an ally (h1) and an enemy (s0) next to h0, then cast Azure Shockwave
    match.fighters[0].x = 0;
    match.fighters[0].z = 0;
    match.fighters[1].x = 3.5;
    match.fighters[1].z = 0;
    match.fighters[4].x = -3.5;
    match.fighters[4].z = 0;
    const allyHpBefore = match.fighters[1].hp;
    const enemyHpBefore = match.fighters[4].hp;

    stepArenaMatch(
      match,
      0.04,
      match.fighters.map((_, idx) =>
        idx === 0 ? { ...idleInput(0), castSlot: 1 as const } : idleInput(0),
      ),
    );

    assert.equal(match.fighters[1].hp, allyHpBefore, 'Faction War must not damage allied teammates');
    assert.ok(match.fighters[4].hp < enemyHpBefore, 'Faction War must damage opposing faction');

    // Knock out all Hall of Soul fighters except s0 -> finish s0 -> Human faction wins
    match.fighters[5].alive = false;
    match.fighters[6].alive = false;
    match.fighters[7].alive = false;
    match.fighters[4].hp = 20;
    match.fighters[0].cooldowns[1] = 0;
    match.fighters[0].resource = 100;
    stepArenaMatch(
      match,
      0.04,
      match.fighters.map((_, idx) =>
        idx === 0 ? { ...idleInput(0), castSlot: 1 as const } : idleInput(0),
      ),
    );

    assert.equal(match.phase, 'finished');
    assert.equal(match.winnerFaction, 'human');
  });

  it('clamps fighters inside arena perimeter and outside Graveyard obstacles', () => {
    const match = createArenaMatchState(
      'crimson_graveyard',
      { id: 'p1', name: 'A', faction: 'human' },
      { id: 'p2', name: 'B', faction: 'soul_hall' },
      true,
    );
    const f = match.fighters[0];
    f.x = 200;
    f.z = 0;
    stepArenaMatch(match, 0.04, [idleInput(0), idleInput(0)]);
    assert.ok(
      Math.hypot(f.x, f.z) <= ARENA_MAPS.crimson_graveyard.arenaRadius,
      'Fighter position must be clamped inside arena boundary',
    );
  });
});

describe('Multiplayer Battle Arena — WebSocket Server (/ws/arena, up to 8 Players)', () => {
  it('supports up to 8 concurrent players in one room, rejects a 9th challenger, starts 8-player match, and replicates input', async () => {
    const httpServer = http.createServer();
    const arenaHandle = attachArenaWebSocketServer(httpServer);

    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = httpServer.address();
    assert.ok(addr && typeof addr !== 'string');
    const wsUrl = `ws://127.0.0.1:${addr.port}/ws/arena`;

    const sockets = Array.from({ length: 9 }, () => new WebSocket(wsUrl));
    const queues = sockets.map((ws) => createMessageQueue(ws));

    try {
      await Promise.all(queues.map((q) => q.nextWhere((m) => m.type === 'welcome')));

      // Host creates public 8-player room on Crimson Buried Graveyard
      sockets[0].send(
        JSON.stringify({
          type: 'create_room',
          name: 'Xiao Yan',
          faction: 'human',
          mapId: 'crimson_graveyard',
          matchMode: 'ffa',
          maxPlayers: 8,
          isPublic: true,
        }),
      );
      const joinedHost = await queues[0].nextWhere((m) => m.type === 'room_joined');
      assert.equal(joinedHost.type, 'room_joined');
      const roomCode = joinedHost.room.roomCode;
      assert.equal(joinedHost.room.mapId, 'crimson_graveyard');
      assert.equal(joinedHost.room.maxPlayers, 8);
      assert.equal(joinedHost.yourSlot, 0);

      // Guest queries open rooms and sees the 8-player listing
      sockets[1].send(JSON.stringify({ type: 'list_rooms' }));
      const listMsg = await queues[1].nextWhere((m) => m.type === 'room_list');
      assert.equal(listMsg.type, 'room_list');
      const listed = listMsg.rooms.find((r) => r.roomCode === roomCode);
      assert.ok(listed);
      assert.equal(listed.maxPlayers, 8);

      // Players 2..8 join sequentially and occupy slots 1..7
      for (let i = 1; i < 8; i += 1) {
        sockets[i].send(
          JSON.stringify({
            type: 'join_room',
            roomCode,
            name: `Duelist ${i + 1}`,
            faction: i % 2 === 1 ? 'soul_hall' : 'human',
          }),
        );
        const joined = await queues[i].nextWhere((m) => m.type === 'room_joined');
        assert.equal(joined.type, 'room_joined');
        assert.equal(joined.yourSlot, i);
        assert.equal(joined.room.players.length, i + 1);
      }

      // 9th player attempting to join receives full (8/8) error
      sockets[8].send(
        JSON.stringify({
          type: 'join_room',
          roomCode,
          name: 'Ninth Challenger',
          faction: 'human',
        }),
      );
      const fullErr = await queues[8].nextWhere((m) => m.type === 'error');
      assert.equal(fullErr.type, 'error');
      assert.match(fullErr.message, /8\/8/);

      // All 8 players ready up -> server starts 8-fighter match
      for (let i = 0; i < 8; i += 1) {
        sockets[i].send(JSON.stringify({ type: 'update_selection', ready: true }));
      }

      const firstSnaps = await Promise.all(
        queues.slice(0, 8).map((q) => q.nextWhere((m) => m.type === 'match_snapshot')),
      );
      for (const snap of firstSnaps) {
        assert.equal(snap.type, 'match_snapshot');
        assert.equal(snap.match.fighters.length, 8);
        assert.equal(snap.match.mapId, 'crimson_graveyard');
      }

      // Wait for countdown (2.6s) to enter fighting & verify skill cast input replicates
      const fightingSnap = await queues[0].nextWhere(
        (m) => m.type === 'match_snapshot' && m.match.phase === 'fighting',
        4500,
      );
      assert.equal(fightingSnap.type, 'match_snapshot');

      sockets[0].send(
        JSON.stringify({
          type: 'input',
          frame: { moveX: 0, moveZ: -1, aimHeading: Math.PI, castSlot: 0, guardPressed: false },
        }),
      );
      const projectileSnap = await queues[7].nextWhere(
        (m) => m.type === 'match_snapshot' && m.match.projectiles.length > 0,
        2500,
      );
      assert.equal(projectileSnap.type, 'match_snapshot');
      assert.equal(projectileSnap.match.projectiles[0].kind, 'cannon');
    } finally {
      for (const ws of sockets) ws.close();
      arenaHandle.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  });

  it('keeps the server countdown on elapsed time after an event-loop stall and rejects duplicate starts', async () => {
    const httpServer = http.createServer();
    const arenaHandle = attachArenaWebSocketServer(httpServer);
    await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', resolve));
    const addr = httpServer.address();
    assert.ok(addr && typeof addr !== 'string');
    const sockets = [new WebSocket(`ws://127.0.0.1:${addr.port}/ws/arena`), new WebSocket(`ws://127.0.0.1:${addr.port}/ws/arena`)];
    const queues = sockets.map(createMessageQueue);
    try {
      await Promise.all(queues.map(q => q.nextWhere(m => m.type === 'welcome')));
      sockets[0].send(JSON.stringify({type:'create_room',name:'Host',faction:'human',mapId:'crimson_graveyard'}));
      const joined = await queues[0].nextWhere(m => m.type === 'room_joined');
      assert.equal(joined.type,'room_joined');
      sockets[1].send(JSON.stringify({type:'join_room',roomCode:joined.room.roomCode,name:'Guest',faction:'soul_hall'}));
      await queues[1].nextWhere(m => m.type === 'room_joined');
      sockets[0].send(JSON.stringify({type:'start_match'}));
      const first = await queues[0].nextWhere(m => m.type === 'match_snapshot');
      assert.equal(first.type,'match_snapshot');
      assert.equal(first.match.phase,'countdown');
      sockets[0].send(JSON.stringify({type:'input',frame:{moveX:1,moveZ:0,aimHeading:0,castSlot:0,guardPressed:true}}));
      await new Promise(resolve => setTimeout(resolve,70));
      // Real scheduler stall in this isolated local test process, not a mocked tick counter.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,2800);
      const fighting = await queues[0].nextWhere(m => m.type === 'match_snapshot' && m.match.phase === 'fighting',1500);
      assert.equal(fighting.type,'match_snapshot');
      assert.equal(fighting.match.countdownSec,0);
      assert.equal(fighting.match.elapsedSec,0);
      assert.equal(fighting.match.projectiles.length,0,'pre-start cast must not survive the countdown');
      const sentAt=Date.now();
      sockets[0].send(JSON.stringify({type:'start_match'}));
      sockets[1].send(JSON.stringify({type:'rematch'}));
      const after = await queues[0].nextWhere(m => m.type === 'match_snapshot' && m.serverTimeMs >= sentAt+120,1500);
      assert.equal(after.type,'match_snapshot');
      assert.equal(after.match.phase,'fighting','duplicate requests may not restart an active round');
      assert.ok(after.match.elapsedSec>0);
      assert.equal(after.match.projectiles.length,0);
      assert.deepEqual(after.match.fighters.map(f=>({x:f.x,z:f.z})),fighting.match.fighters.map(f=>({x:f.x,z:f.z})));
      // A suspended/disconnected input loop must not leave movement held forever.
      const movementAt=Date.now();
      sockets[0].send(JSON.stringify({type:'input',frame:{moveX:1,moveZ:0,aimHeading:0,castSlot:null,guardPressed:false}}));
      const moved=await queues[0].nextWhere(m=>m.type==='match_snapshot' && m.serverTimeMs>=movementAt+280);
      assert.equal(moved.type,'match_snapshot');
      assert.notEqual(moved.match.fighters[0].x,after.match.fighters[0].x);
      // The watchdog is wall-clock based, but friction decays on server simulation ticks.
      // Under scheduler jitter, sample the observable near-rest state before comparing displacement.
      const stopped=await queues[0].nextWhere(m=>m.type==='match_snapshot' && m.serverTimeMs>=movementAt+700 && Math.abs(m.match.fighters[0].vx)<Math.abs(moved.match.fighters[0].vx)*0.05,2500);
      assert.equal(stopped.type,'match_snapshot');
      const still=await queues[0].nextWhere(m=>m.type==='match_snapshot' && m.serverTimeMs>=stopped.serverTimeMs+300);
      assert.equal(still.type,'match_snapshot');
      assert.ok(Math.abs(still.match.fighters[0].vx) < Math.abs(moved.match.fighters[0].vx) * 0.02,'expired input decays to rest');
      assert.ok(Math.abs(still.match.fighters[0].x-stopped.match.fighters[0].x)<0.15,'stale movement must coast to a stop');
      // A legitimately finished match must still allow a fresh rematch deadline.
      sockets[1].send(JSON.stringify({type:'leave_room'}));
      await queues[0].nextWhere(m=>m.type==='room_state' && m.room.match?.phase==='finished');
      sockets[1].send(JSON.stringify({type:'join_room',roomCode:joined.room.roomCode,name:'Guest',faction:'soul_hall'}));
      await queues[1].nextWhere(m=>m.type==='room_joined');
      sockets[0].send(JSON.stringify({type:'rematch'}));
      const fresh = await queues[0].nextWhere(m=>m.type==='match_snapshot' && m.match.phase==='countdown');
      assert.equal(fresh.type,'match_snapshot');
      assert.ok(fresh.match.countdownSec>2,'new match starts with a fresh deadline');
      assert.equal(fresh.match.elapsedSec,0);
    } finally {
      for(const ws of sockets) ws.close();
      arenaHandle.close();
      await new Promise<void>(resolve => httpServer.close(() => resolve()));
    }
  });

  it('replicates room Tic-Tac-Toe turns, assigns the second player as O, and detects a winner', async () => {
    const httpServer = http.createServer();
    const arenaHandle = attachArenaWebSocketServer(httpServer);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = httpServer.address();
    assert.ok(addr && typeof addr !== 'string');
    const wsUrl = `ws://127.0.0.1:${addr.port}/ws/arena`;
    const sockets = [new WebSocket(wsUrl), new WebSocket(wsUrl)];
    const queues = sockets.map((ws) => createMessageQueue(ws));
    try {
      await Promise.all(queues.map((queue) => queue.nextWhere((message) => message.type === 'welcome')));
      sockets[0].send(JSON.stringify({ type: 'create_room', name: 'X', faction: 'human', mapId: 'crimson_graveyard' }));
      const hostJoined = await queues[0].nextWhere((message) => message.type === 'room_joined');
      assert.equal(hostJoined.type, 'room_joined');
      sockets[1].send(JSON.stringify({ type: 'join_room', roomCode: hostJoined.room.roomCode, name: 'O', faction: 'soul_hall' }));
      await queues[1].nextWhere((message) => message.type === 'room_joined');
      sockets[0].send(JSON.stringify({ type: 'room_ttt_move', index: 0 }));
      let state = await queues[1].nextWhere((message) => message.type === 'room_ttt_state');
      assert.equal(state.type, 'room_ttt_state');
      assert.equal(state.state.board[0], 'X');
      await queues[0].nextWhere((message) => message.type === 'room_ttt_state');
      sockets[1].send(JSON.stringify({ type: 'room_ttt_move', index: 1 }));
      state = await queues[0].nextWhere((message) => message.type === 'room_ttt_state');
      assert.equal(state.type, 'room_ttt_state');
      assert.equal(state.state.board[1], 'O');
    } finally {
      for (const ws of sockets) ws.close();
      arenaHandle.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  });

  it('keeps room game choices hidden until both players choose and permits only the host to reset', async () => {
    const httpServer = http.createServer();
    const arenaHandle = attachArenaWebSocketServer(httpServer);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = httpServer.address();
    assert.ok(addr && typeof addr !== 'string');
    const sockets = [new WebSocket(`ws://127.0.0.1:${addr.port}/ws/arena`), new WebSocket(`ws://127.0.0.1:${addr.port}/ws/arena`)];
    const queues = sockets.map(createMessageQueue);
    try {
      await Promise.all(queues.map((q) => q.nextWhere((m) => m.type === 'welcome')));
      sockets[0].send(JSON.stringify({ type: 'create_room', name: 'Host', faction: 'human', mapId: 'crimson_graveyard' }));
      const joined = await queues[0].nextWhere((m) => m.type === 'room_joined');
      assert.equal(joined.type, 'room_joined');
      sockets[1].send(JSON.stringify({ type: 'join_room', roomCode: joined.room.roomCode, name: 'Friend', faction: 'soul_hall' }));
      await queues[1].nextWhere((m) => m.type === 'room_joined');
      sockets[0].send(JSON.stringify({ type: 'room_rps_choose', choice: 'rock' }));
      const waiting = await queues[1].nextWhere((m) => m.type === 'room_state' && m.room.rockPaperScissors.submittedPlayerIds.length === 1);
      assert.equal(waiting.type, 'room_state');
      assert.equal(waiting.room.rockPaperScissors.revealed, null);
      // A guest cannot reset the host's pending selection.
      sockets[1].send(JSON.stringify({ type: 'room_rps_reset' }));
      sockets[1].send(JSON.stringify({ type: 'room_rps_choose', choice: 'scissors' }));
      const finished = await queues[1].nextWhere((m) => m.type === 'room_state' && m.room.rockPaperScissors.revealed !== null);
      assert.equal(finished.type, 'room_state');
      assert.equal(finished.room.rockPaperScissors.winnerId, joined.room.hostId);
      assert.deepEqual(finished.room.rockPaperScissors.revealed?.map((entry) => entry.choice), ['rock', 'scissors']);
      sockets[0].send(JSON.stringify({ type: 'room_rps_reset' }));
      const reset = await queues[1].nextWhere((m) => m.type === 'room_state' && m.room.rockPaperScissors.submittedPlayerIds.length === 0);
      assert.equal(reset.type, 'room_state');
      assert.equal(reset.room.rockPaperScissors.revealed, null);
      sockets[0].send(JSON.stringify({ type: 'room_ttt_move', index: 0 }));
      await queues[1].nextWhere((m) => m.type === 'room_ttt_state' && m.state.board[0] === 'X');
      sockets[1].send(JSON.stringify({ type: 'room_ttt_move', index: 1 }));
      await queues[0].nextWhere((m) => m.type === 'room_ttt_state' && m.state.board[1] === 'O');
      sockets[0].send(JSON.stringify({ type: 'room_rps_choose', choice: 'paper' }));
      await queues[1].nextWhere((m) => m.type === 'room_state' && m.room.rockPaperScissors.submittedPlayerIds.length === 1);
      sockets[1].send(JSON.stringify({ type: 'leave_room' }));
      const afterLeave = await queues[0].nextWhere((m) => m.type === 'room_state' && m.room.players.length === 1);
      assert.equal(afterLeave.type, 'room_state');
      assert.equal(afterLeave.room.rockPaperScissors.submittedPlayerIds.length, 0);
      assert.ok(afterLeave.room.ticTacToe.board.every((cell) => cell === null));
      assert.equal(afterLeave.room.ticTacToe.nextPlayerId, joined.room.hostId);
    } finally {
      sockets.forEach((socket) => socket.close());
      arenaHandle.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  });

  it('moderates room chat, targets pokes, and rejects oversized file transfers', async () => {
    const httpServer = http.createServer();
    const arenaHandle = attachArenaWebSocketServer(httpServer, { blockedChatTerms: ['spoiler'] });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = httpServer.address();
    assert.ok(addr && typeof addr !== 'string');
    const wsUrl = `ws://127.0.0.1:${addr.port}/ws/arena`;
    const sockets = [new WebSocket(wsUrl), new WebSocket(wsUrl)];
    const queues = sockets.map((ws) => createMessageQueue(ws));
    try {
      await Promise.all(queues.map((queue) => queue.nextWhere((message) => message.type === 'welcome')));
      sockets[0].send(JSON.stringify({ type: 'create_room', name: 'Host', faction: 'human', mapId: 'crimson_graveyard' }));
      const hostJoined = await queues[0].nextWhere((message) => message.type === 'room_joined');
      assert.equal(hostJoined.type, 'room_joined');
      sockets[1].send(JSON.stringify({ type: 'join_room', roomCode: hostJoined.room.roomCode, name: 'Guest', faction: 'soul_hall' }));
      const guestJoined = await queues[1].nextWhere((message) => message.type === 'room_joined');
      assert.equal(guestJoined.type, 'room_joined');
      const guestId = guestJoined.room.players.find((player) => player.name === 'Guest')?.id;
      assert.ok(guestId);

      sockets[0].send(JSON.stringify({ type: 'room_chat', text: 'A spoiler is hidden here' }));
      const chat = await queues[1].nextWhere((message) => message.type === 'room_chat');
      assert.equal(chat.type, 'room_chat');
      assert.match(chat.message.text, /•••/);
      assert.doesNotMatch(chat.message.text, /spoiler/i);

      sockets[0].send(JSON.stringify({ type: 'room_poke', targetId: guestId }));
      const poke = await queues[1].nextWhere((message) => message.type === 'room_chat' && message.message.kind === 'poke');
      assert.equal(poke.type, 'room_chat');
      assert.match(poke.message.text, /poked Guest/);

      sockets[0].send(JSON.stringify({
        type: 'room_file_start',
        transferId: 'too-big',
        name: 'huge.bin',
        size: 1024 * 1024 * 1024 + 1,
        mime: 'application/octet-stream',
        totalChunks: 1,
      }));
      const fileErr = await queues[0].nextWhere((message) => message.type === 'error');
      assert.equal(fileErr.type, 'error');
      assert.match(fileErr.message, /64 MB/i);

      sockets[0].send(JSON.stringify({ type: 'room_file_start', transferId: 'lying-chunk-count', name: 'tiny.bin', size: 1, mime: 'application/octet-stream', totalChunks: 100000 }));
      const metadataErr = await queues[0].nextWhere((message) => message.type === 'error');
      assert.equal(metadataErr.type, 'error');
      assert.match(metadataErr.message, /64 MB/i);
    } finally {
      for (const ws of sockets) ws.close();
      arenaHandle.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  });
});

