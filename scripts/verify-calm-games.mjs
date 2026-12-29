import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const endpoint=process.env.SPATIAL_CDP_URL||'http://127.0.0.1:9228';
const base=process.env.SPATIAL_TEST_URL||'http://127.0.0.1:4197';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function connect(url){const ws=new WebSocket(url);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});let id=0;const calls=new Map();ws.onmessage=event=>{const m=JSON.parse(event.data);if(m.id){const c=calls.get(m.id);if(c){calls.delete(m.id);m.error?c.reject(Error(JSON.stringify(m.error))):c.resolve(m.result);}}};return {call:(method,params={})=>new Promise((resolve,reject)=>{calls.set(++id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));}),close:()=>ws.close()};}
const browser=await connect((await(await fetch(endpoint+'/json/version')).json()).webSocketDebuggerUrl);
const pages=[];
async function newPlayer(mobile){
 const {targetId}=await browser.call('Target.createTarget',{url:'about:blank'});
 const target=(await(await fetch(endpoint+'/json/list')).json()).find(t=>t.id===targetId);assert(target);
 const channel=await connect(target.webSocketDebuggerUrl);
 const evaluate=async expression=>{const r=await channel.call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
 const wait=async(expression,timeout=15000)=>{const end=Date.now()+timeout;while(Date.now()<end){if(await evaluate(expression))return;await sleep(80);}throw Error('timeout '+expression+'; '+await evaluate('document.body.innerText.slice(-1400)'));};
 const click=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
 const input=(selector,value)=>evaluate(`{const e=document.querySelector(${JSON.stringify(selector)});e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));}`);
 const player={targetId,channel,evaluate,wait,click,input};pages.push(player);
 await channel.call('Page.enable');await channel.call('Emulation.setDeviceMetricsOverride',mobile?{width:390,height:844,deviceScaleFactor:1,mobile:true}:{width:1280,height:800,deviceScaleFactor:1,mobile:false});
 await channel.call('Page.navigate',{url:base+'/?mode=arena'});
 await wait('document.querySelector("#arenaCreateRoomBtn")&&!document.querySelector("#arenaCreateRoomBtn").disabled',30000);
 assert.equal(await evaluate('document.querySelectorAll(".arena-webgl-host canvas").length'),0);
 return player;
}
try{
 const host=await newPlayer(false), guest=await newPlayer(true);
 assert.equal(await host.evaluate('document.querySelectorAll(".arena-lobby-disclosure[open]").length'),0);
 await host.input('#arenaNameInput','Local Host');
 await host.click('#arenaCreateRoomBtn');await host.wait('!!document.querySelector(".arena-room-code")');
 const code=await host.evaluate('document.querySelector(".arena-room-code").textContent');assert.match(code,/^[A-Z0-9]{6}$/);
 await guest.input('#arenaNameInput','Study Friend');await guest.input('#arenaJoinCodeInput',code);await guest.click('#arenaJoinRoomBtn');
 await guest.wait('document.querySelector(".arena-room-code")?.textContent===' + JSON.stringify(code));
 await host.wait('document.querySelectorAll(".arena-roster-slot").length===2');
 assert.equal(await guest.evaluate('document.querySelectorAll(".arena-roster-slot").length'),2);
 assert.equal(await host.evaluate('document.querySelectorAll("[data-ttt-index]").length'),9);
 assert.equal(await host.evaluate('document.querySelectorAll("[data-rps-choice]").length'),0);
 await host.click('[data-ttt-index="0"]');await guest.wait(`document.querySelector('[data-ttt-index="0"]')?.textContent==='X'`);
 await guest.click('[data-ttt-index="4"]');await host.wait(`document.querySelector('[data-ttt-index="4"]')?.textContent==='O'`);
 for(const player of [host,guest])await player.click('[data-room-game="rps"]');
 assert.equal(await host.evaluate('document.querySelectorAll("[data-ttt-index]").length'),0);
 await host.click('[data-rps-choice="rock"]');await guest.click('[data-rps-choice="scissors"]');
 await host.wait('document.querySelector(".arena-games-hub").innerText.includes("You win")');
 await guest.click('[data-lobby-section="chat"] summary');await guest.input('#arenaRoomChatInput','Draft is still here');
 await guest.evaluate('document.querySelector("#arenaRoomChatInput").focus()');
 await host.click('[data-lobby-section="chat"] summary');await host.input('#arenaRoomChatInput','Hello friend');
 await host.evaluate('document.querySelector("#arenaRoomChatForm").requestSubmit()');
 await guest.wait('document.querySelector(".arena-room-chat-log").innerText.includes("Hello friend")');
 assert.equal(await guest.evaluate('document.querySelector("#arenaRoomChatInput").value'),'Draft is still here');
 assert.equal(await guest.evaluate('document.querySelector("[data-lobby-section=chat]").open'),true);
 assert.equal(await guest.evaluate('document.activeElement.id'),'arenaRoomChatInput');
 assert.equal(await guest.evaluate('document.documentElement.scrollWidth'),390);
 assert.equal(await guest.evaluate('document.querySelectorAll(".arena-webgl-host canvas").length'),0);
 const shot=await guest.channel.call('Page.captureScreenshot',{format:'png'});await fs.writeFile('/tmp/snake-calm-games-phone.png',Buffer.from(shot.data,'base64'));
 await guest.click('#arenaLeaveRoomBtn');await guest.wait('!!document.querySelector("#arenaCreateRoomBtn")');
 await host.click('#arenaLeaveRoomBtn');await host.wait('!!document.querySelector("#arenaCreateRoomBtn")');
 await host.click('#arenaSoloPracticeBtn');
 if(process.env.SNAKE_EXPECT_WEBGL==='1'){
   await host.wait('document.querySelectorAll(".arena-webgl-host canvas").length===1&&!!document.querySelector("#arenaLeaveCombatBtn")',45000);
   await host.click('#arenaLeaveCombatBtn');await host.wait('!!document.querySelector("#arenaCreateRoomBtn")');
   assert.equal(await host.evaluate('document.querySelector(".arena-webgl-host").hidden'),true);
 }else{
   await host.wait('document.querySelector(".arena-notice")?.textContent.includes("3D graphics are unavailable")');
   assert.equal(await host.evaluate('document.querySelectorAll(".arena-webgl-host canvas").length'),0);
 }
 console.log('Two real Chromium clients: private-room create/join, Tic-Tac-Toe, rock-paper-scissors, chat draft/focus and disclosure, mobile width, zero WebGL lobby, '+(process.env.SNAKE_EXPECT_WEBGL==='1'?'real 3D practice then return':'graceful no-WebGL recovery')+'.');
}finally{for(const player of pages){player.channel.close();await browser.call('Target.closeTarget',{targetId:player.targetId}).catch(()=>{});}browser.close();}
