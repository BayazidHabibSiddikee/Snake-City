import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { WebSocket } from 'ws';
import { attachArenaWebSocketServer, type ArenaWsOptions } from '../server/arenaServer.ts';
import type { ArenaServerMessage } from '../src/arena/arenaTypes.ts';

async function server(options: ArenaWsOptions) {
  const httpServer = http.createServer();
  const handle = attachArenaWebSocketServer(httpServer, options);
  httpServer.listen(0,'127.0.0.1');
  await once(httpServer,'listening');
  const address = httpServer.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'ws://127.0.0.1:' + address.port + '/ws/arena';
  const sockets: WebSocket[] = [];
  async function connect() {
    const ws = new WebSocket(url);
    sockets.push(ws);
    const messages: ArenaServerMessage[] = [];
    ws.on('message', raw => messages.push(JSON.parse(raw.toString())));
    await once(ws,'open');
    return {ws, messages, send: (msg: object) => ws.send(JSON.stringify(msg)),
      async next<T extends ArenaServerMessage['type']>(type: T, condition: (message: Extract<ArenaServerMessage,{type:T}>)=>boolean = ()=>true) {
        const deadline = Date.now()+6000;
        while (Date.now()<deadline) {
          const i = messages.findIndex(m=>m.type===type && condition(m as Extract<ArenaServerMessage,{type:T}>));
          if (i>=0) return messages.splice(i,1)[0] as Extract<ArenaServerMessage,{type:T}>;
          await delay(10);
        }
        throw new Error('Missing '+type+'; buffered '+messages.slice(-8).map(m=>m.type).join(','));
      }};
  }
  return {handle,url,connect,async stop(){
    for (const ws of sockets) ws.terminate();
    handle.close(); await new Promise<void>(resolve=>httpServer.close(()=>resolve()));
  }};
}
async function until(predicate: ()=>boolean) {
  const deadline=Date.now()+5000;
  while(!predicate()) { assert.ok(Date.now()<deadline,'resource cleanup timed out'); await delay(10); }
}
test('global connection and room caps reject excess and free slots after disconnect', async()=>{
  const s=await server({maxConnections:4,maxRooms:2,maxAnkiChannels:2,maxFileBytes:1024*1024,maxTransfers:1});
  try {
    const [a,b,c,d]=await Promise.all([s.connect(),s.connect(),s.connect(),s.connect()]);
    const rejected=new WebSocket(s.url);
    const code=await new Promise<number>((resolve,reject)=>{
      rejected.on('unexpected-response',(_,res)=>{res.resume(); rejected.terminate(); resolve(res.statusCode!);});
      rejected.on('error',reject);
    });
    assert.equal(code,503);
    for (const peer of [a,b]) peer.send({type:'create_room',name:'Host',isPublic:true});
    const ra=await a.next('room_joined'), rb=await b.next('room_joined');
    assert.notEqual(ra.room.roomCode,rb.room.roomCode);
    c.send({type:'create_room',name:'Third'});
    assert.match((await c.next('error')).message,/capacity/i);
    c.send({type:'join_room',roomCode:ra.room.roomCode,name:'Guest'});
    await c.next('room_joined');
    // Existing player cannot lose their current room by asking for a full server's new one.
    c.send({type:'create_room',name:'Guest'});
    await c.next('error');
    c.send({type:'join_room',roomCode:ra.room.roomCode,name:'Guest'});
    assert.equal((await c.next('room_joined')).room.roomCode,ra.room.roomCode);
    // A file consuming the one global transfer slot prevents another sender.
    a.send({type:'room_file_start',transferId:'first',name:'one.bin',size:1,totalChunks:1,mime:'application/octet-stream'});
    await a.next('room_file_accepted');
    await c.next('room_file_start');
    c.send({type:'room_file_start',transferId:'second',name:'two.bin',size:1,totalChunks:1,mime:'application/octet-stream'});
    assert.match((await c.next('error')).message,/transfers/i);
    a.send({type:'room_file_chunk',transferId:'first',index:0,data:'AAEC'}); // wrong decoded length
    await delay(40);
    assert.equal(s.handle.resourceCounts().transfers,1);
    a.send({type:'room_file_chunk',transferId:'first',index:0,data:'AA=='});
    await c.next('room_file_chunk');
    await a.next('room_file_complete');
    await until(()=>s.handle.resourceCounts().transfers===0);
    c.send({type:'room_file_start',transferId:'too-large',name:'large.bin',size:2*1024*1024,totalChunks:13});
    assert.match((await c.next('error')).message,/1 MB/);
    // Separate Anki-only channel capacity also cleans up after unsubscribe.
    a.send({type:'anki_subscribe',roomCode:'ABCDEF'});
    await a.next('anki_subscribed');
    b.send({type:'anki_subscribe',roomCode:'ABCDEF'});
    await b.next('anki_subscribed');
    d.send({type:'anki_subscribe',roomCode:'GHJKLM'});
    await d.next('anki_subscribed');
    c.send({type:'anki_subscribe',roomCode:'NPQRST'});
    assert.match((await c.next('error')).message,/capacity/i);
    d.send({type:'anki_unsubscribe',roomCode:'GHJKLM'});
    await until(()=>s.handle.resourceCounts().ankiChannels===1);
    c.send({type:'anki_subscribe',roomCode:'NPQRST'});
    await c.next('anki_subscribed');
    b.ws.close();
    await until(()=>s.handle.resourceCounts().rooms===1 && s.handle.resourceCounts().clients===3);
    const e=await s.connect();
    e.send({type:'create_room',name:'Recovered'});
    await e.next('room_joined');
    assert.equal(s.handle.resourceCounts().rooms,2);
    assert.equal(s.handle.resourceCounts().rankedProfiles,0);
  } finally { await s.stop(); }
});
test('four simultaneous 4-player matches advance and remain isolated', {timeout:20000}, async()=>{
  const s=await server({maxConnections:16,maxRooms:4});
  const baseline=process.memoryUsage();
  try {
    const clients=await Promise.all(Array.from({length:16},()=>s.connect()));
    const roomCodes:string[]=[];
    for(let i=0;i<4;i++){
      const host=clients[i*4];
      host.send({type:'create_room',name:'Host '+i,maxPlayers:4,isPublic:false});
      const msg=await host.next('room_joined');
      roomCodes.push(msg.room.roomCode);
      for (let j=1;j<4;j++) {
        const peer=clients[i*4+j];
        peer.send({type:'join_room',roomCode:msg.room.roomCode,name:'Room '+i+' player '+j});
        await peer.next('room_joined');
      }
    }
    assert.equal(new Set(roomCodes).size,4);
    assert.equal(s.handle.resourceCounts().clients,16);
    assert.equal(s.handle.resourceCounts().rooms,4);
    const start=performance.now();
    for(let i=0;i<4;i++) clients[i*4].send({type:'start_match'});
    await Promise.all(clients.map((peer,i)=>peer.next('match_snapshot',msg=>msg.match.phase==='fighting').then(msg=>{
      assert.equal(msg.match.fighters.length,4);
      assert.ok(msg.match.fighters.every(f=>f.name==='Host '+Math.floor(i/4)||f.name.startsWith('Room '+Math.floor(i/4)+' player ')));
    })));
    const elapsed=performance.now()-start;
    const snapshotCounts=clients.map(peer=>peer.messages.filter(m=>m.type==='match_snapshot').length);
    assert.ok(Math.min(...snapshotCounts)>20,'every client received the live countdown');
    for (let step=0;step<20;step++) {
      for (const [i,peer] of clients.entries()) peer.send({type:'input',frame:{
        moveX:step%2===0?1:0, moveZ:i%2===0?0:1, aimHeading:0, castSlot:null, guardPressed:false,
      }});
      await delay(100);
    }
    await Promise.all(clients.map(peer=>peer.next('match_snapshot',msg=>msg.match.phase==='fighting' && msg.match.elapsedSec>=1.5)));
    console.log('4 rooms / 16 players, countdown ms='+Math.round(elapsed)+', min snapshots='+Math.min(...snapshotCounts)+', process RSS delta MiB='+((process.memoryUsage().rss-baseline.rss)/1048576).toFixed(1));
    for (const peer of clients) peer.ws.close();
    await until(()=>s.handle.resourceCounts().clients===0 && s.handle.resourceCounts().rooms===0);
    assert.deepEqual(s.handle.resourceCounts(),{clients:0,rooms:0,ankiChannels:0,transfers:0,rankedProfiles:0});
  } finally {await s.stop();}
});

test('queued ranked players wait for room capacity and recover when a room closes', async()=>{
  const s=await server({maxRooms:1,matchmakingIntervalMs:40,matchmakingGraceMs:0,
    verifyRankedToken:async token=>typeof token==='string'?token:null,loadRankedProfile:async()=>null,
    saveRankedProfiles:async()=>{}});
  try {
    const host=await s.connect(), a=await s.connect(), b=await s.connect();
    host.send({type:'create_room',queueType:'ranked',name:'Casual'});
    assert.equal((await host.next('room_joined')).room.queueType,'casual');
    for (const [index,peer] of [a,b].entries()) {
      peer.send({type:'register_profile',idToken:'verified-'+index});
      await peer.next('elo_profile_updated');
      peer.send({type:'join_ranked_queue',targetPlayers:2,name:'Ranked '+index});
    }
    await delay(180);
    assert.equal(s.handle.resourceCounts().rooms,1);
    assert.ok(!a.messages.some(m=>m.type==='ranked_match_found'));
    host.ws.close();
    const found=await a.next('ranked_match_found');
    assert.equal(found.room.queueType,'ranked');
    assert.equal((await b.next('ranked_match_found')).room.roomCode,found.room.roomCode);
  } finally {await s.stop();}
});

test('blocked identity work cannot accumulate unbounded queued messages or create a ghost room', async()=>{
  let unblock!: ()=>void;
  const blocked=new Promise<void>(resolve=>{unblock=resolve;});
  const s=await server({verifyRankedToken:async()=>{await blocked;return 'verified-stalled';},loadRankedProfile:async()=>null});
  try {
    const peer=await s.connect();
    peer.send({type:'register_profile',idToken:'stalled'});
    for(let i=0;i<40;i++) peer.send({type:'create_room',name:'Queued '+i});
    await once(peer.ws,'close');
    unblock();
    await until(()=>s.handle.resourceCounts().clients===0);
    await delay(50);
    assert.equal(s.handle.resourceCounts().rooms,0);
  } finally {unblock();await s.stop();}
});
