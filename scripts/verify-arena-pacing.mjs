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
 await channel.call('Page.enable');
 await channel.call('Page.addScriptToEvaluateOnNewDocument',{source:`window.testArenaPackets=[];window.testArenaSnapshots=[];const original=WebSocket.prototype.send;WebSocket.prototype.send=function(msg){try{const frame=JSON.parse(msg);if(frame.type==='input')window.testArenaPackets.push({time:performance.now(),frame:frame.frame});}catch{}return original.call(this,msg);};const O=window.WebSocket;window.WebSocket=class extends O{constructor(...args){super(...args);this.addEventListener('message',e=>{try{const m=JSON.parse(e.data);if(m.type==='match_snapshot'){window.testArenaSnapshots.push(m.match);if(window.testArenaSnapshots.length>100)window.testArenaSnapshots.shift();}}catch{}});}};`});
 await channel.call('Emulation.setDeviceMetricsOverride',mobile?{width:390,height:844,deviceScaleFactor:1,mobile:true}:{width:1280,height:800,deviceScaleFactor:1,mobile:false});
 await channel.call('Page.navigate',{url:base+'/?mode=arena'});
 await wait('document.querySelector("#arenaCreateRoomBtn")&&!document.querySelector("#arenaCreateRoomBtn").disabled',30000);
 assert.equal(await evaluate('document.querySelectorAll(".arena-webgl-host canvas").length'),0);
 return player;
}
try {
 const guest=await newPlayer(false), host=await newPlayer(true);
 await host.channel.call('Page.bringToFront');
 await host.channel.call('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
 await host.channel.call('Emulation.setDeviceMetricsOverride',{width:844,height:390,deviceScaleFactor:1,mobile:true});
 const started=Date.now();
 await host.click('#arenaSoloPracticeBtn');
 await host.wait('!!document.querySelector("#arenaClockVal")&&document.querySelector("#arenaCenterBanner").classList.contains("hidden")',20000);
 const startupAndCountdownMs=Date.now()-started;
 const countdownMs=await host.evaluate(`(()=>{const d=document.querySelector(".arena-webgl-host").dataset;return +d.practiceCountdownFinishedMs- +d.practiceCountdownStartedMs})()`);
 assert.ok(countdownMs>=2500&&countdownMs<6500,'practice countdown must not depend on graphics FPS: '+countdownMs);
 const layout=await host.evaluate(`(()=>{const s=document.querySelector('#arenaTouchStick').getBoundingClientRect(),d=document.querySelector('.arena-skill-dock').getBoundingClientRect();return {w:innerWidth,h:innerHeight,stick:[s.x,s.y,s.width,s.height],dock:[d.x,d.y,d.width,d.height]}})()`);
 assert.ok(layout.stick[0]>=0&&layout.stick[1]>=0&&layout.stick[0]+layout.stick[2]<=layout.w&&layout.stick[1]+layout.stick[3]<=layout.h);
 assert.ok(layout.dock[0]>=0&&layout.dock[1]>=0&&layout.dock[0]+layout.dock[2]<=layout.w&&layout.dock[1]+layout.dock[3]<=layout.h);
 const shot=await host.channel.call('Page.captureScreenshot',{format:'png'});await fs.writeFile('/tmp/snake-pacing-landscape.png',Buffer.from(shot.data,'base64'));
 await host.click('#arenaLeaveCombatBtn');await host.wait('!!document.querySelector("#arenaCreateRoomBtn")');
 await host.input('#arenaNameInput','Motion Host');await host.click('#arenaCreateRoomBtn');await host.wait('!!document.querySelector(".arena-room-code")');
 const code=await host.evaluate('document.querySelector(".arena-room-code").textContent');
 await guest.input('#arenaNameInput','Motion Guest');await guest.input('#arenaJoinCodeInput',code);await guest.click('#arenaJoinRoomBtn');
 await guest.wait('!!document.querySelector(".arena-room-code")');
 await host.wait('document.querySelectorAll(".arena-roster-slot").length===2');
 await host.click('[data-room-game="battle"]');await host.click('#arenaStartMatchBtn');
 await host.wait('window.testArenaSnapshots.at(-1)?.phase==="fighting"&&!!document.querySelector("#arenaTouchStick")',30000);
 const stick=await host.evaluate(`(()=>{const r=document.querySelector('#arenaTouchStick').getBoundingClientRect();return {x:r.x+r.width/2+30,y:r.y+r.height/2}})()`);
 await host.channel.call('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[stick]});
 await host.wait('window.testArenaPackets.some(p=>p.frame.moveX>0.3)');
 await host.channel.call('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
 await host.wait('window.testArenaPackets.at(-1)?.frame.moveX===0');
 const time=Date.now();
 // Exercise ability button bursts while preserving the actual client rate limiter.
 while(Date.now()-time<12500){await host.click('[data-cast-slot="0"]');await sleep(80);}
 const result=await host.evaluate(`(()=>{const p=window.testArenaPackets;let max=0;for(let i=0,j=0;i<p.length;i++){while(p[i].time-p[j].time>=10000)j++;max=Math.max(max,i-j+1)}return {packets:p.length,maxIn10s:max,phase:window.testArenaSnapshots.at(-1)?.phase,elapsed:window.testArenaSnapshots.at(-1)?.elapsedSec,connected:!!document.querySelector('#arenaLeaveCombatBtn'),casts:p.filter(x=>x.frame.castSlot===0).length}})()`);
 assert.ok(result.packets>=10&&result.maxIn10s<=100&&result.connected&&result.elapsed>10&&result.casts>=5,JSON.stringify(result));
 console.log(JSON.stringify({startupAndCountdownMs,countdownMs,layout,result,notes:'Real local two-client Chromium WebSocket match, simulated Android-sized viewport and CDP touch; not physical phone measurements.'}));
}finally{for(const player of pages){player.channel.close();await browser.call('Target.closeTarget',{targetId:player.targetId}).catch(()=>{});}browser.close();}
