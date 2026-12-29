import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
const endpoint=process.env.SPATIAL_CDP_URL||'http://127.0.0.1:9228';
const base=process.env.SPATIAL_TEST_URL||'http://127.0.0.1:4197';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const dir=await fs.mkdtemp('/tmp/snake-pdf-study-');
await fs.mkdir(dir+'/a');await fs.mkdir(dir+'/b');
const fixture=dir+'/a/textbook.pdf',different=dir+'/b/textbook.pdf',protectedFile=dir+'/protected.pdf';
const doc=await PDFDocument.create();const font=await doc.embedFont(StandardFonts.Helvetica);
for(let i=1;i<=18;i++){
 const p=doc.addPage([612,792]);p.drawText('Classroom exercise page '+i,{x:36,y:730,size:20,font});if(i===7)p.drawText('Centripetal acceleration points toward the center of a circle.',{x:36,y:680,size:14,font});
 if(i===9)p.drawText('Linear acceleration changes the velocity of an object.',{x:36,y:680,size:14,font});
}
const docBytes=await doc.save();await fs.writeFile(fixture,docBytes);
const other=await PDFDocument.create();other.addPage([612,792]).drawText('Unrelated workbook');await fs.writeFile(different,await other.save());
const {encryptPdfBytes}=await import('../src/pdfSecurity.ts');
const locked=await encryptPdfBytes(docBytes,{enabled:true,userPassword:'test-open',ownerPassword:'test-owner',allowPrinting:false,allowCopying:false,allowModifying:false});
await fs.writeFile(protectedFile,locked.bytes);
async function connect(url){const ws=new WebSocket(url);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});let id=0;const calls=new Map();ws.onmessage=event=>{const m=JSON.parse(event.data);if(m.id){const c=calls.get(m.id);if(c){calls.delete(m.id);m.error?c.reject(Error(JSON.stringify(m.error))):c.resolve(m.result);}}};return {call:(method,params={})=>new Promise((resolve,reject)=>{calls.set(++id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));}),close:()=>ws.close()};}
const target=(await(await fetch(endpoint+'/json/list')).json()).find(t=>t.type==='page'&&(t.url==='about:blank'||t.url.startsWith(base)));assert(target);
const page=await connect(target.webSocketDebuggerUrl);
const evaluate=async expression=>{const r=await page.call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
const wait=async(expression,timeout=15000)=>{const end=Date.now()+timeout;while(Date.now()<end){if(await evaluate(expression))return;await sleep(80);}throw Error('timeout '+expression+'; '+await evaluate('document.body.innerText.slice(-1200)'));};
const click=s=>evaluate(`document.querySelector(${JSON.stringify(s)}).click()`);
const show=s=>evaluate(`!!document.querySelector(${JSON.stringify(s)})?.getClientRects().length`);
const jump=n=>evaluate(`{const e=document.querySelector('#btReaderPageInp');e.value=${n};document.querySelector('#btReaderJumpForm').requestSubmit();}`);
const measure=()=>evaluate(`(()=>{const c=document.querySelector('#btReaderCanvas'),v=document.querySelector('#btReaderViewport'),t=document.querySelector('.bt-reader-toolbar');return {pixels:c.width*c.height,width:c.width,height:c.height,viewport:v.clientHeight,toolbar:t.clientHeight,docWidth:document.documentElement.scrollWidth,windowWidth:innerWidth,thumbs:document.querySelectorAll('[data-thumb-canvas]').length}})()`);
async function open(file){
 const root=await page.call('DOM.getDocument');const input=await page.call('DOM.querySelector',{nodeId:root.root.nodeId,selector:'#btGlobalFileInput'});
 await page.call('DOM.setFileInputFiles',{nodeId:input.nodeId,files:[file]});
}
const setInput=(selector,value)=>evaluate(`{const e=document.querySelector(${JSON.stringify(selector)});e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));}`);
try{
 await page.call('Page.enable');
 await page.call('Page.setDownloadBehavior',{behavior:'allow',downloadPath:dir});
 await page.call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:2,mobile:false});
 await page.call('Page.navigate',{url:base+'/?mode=study'});await wait('!!document.querySelector("#btGlobalFileInput")');
 await open(fixture);await wait('document.querySelector(".bt-reader-titleline small")?.textContent.includes("18") && document.querySelector("#btReaderCanvas")?.width>300');
 assert.equal(await show('[data-reader-options="study"]'),false);
 await jump(7);await click('[data-reader-panel="study"]');
 await setInput('#btStudyNote','My note: centripetal acceleration < points inward');
 await click('#btStudyBookmark');
 await wait('document.querySelector("#btStudyStatus")?.textContent.includes("Saved on this device")');
 await jump(2);
 await setInput('#btStudyQuery','What is centripetal acceleration?');
 await evaluate(`{const e=document.querySelector('#btStudyScope');e.value='nearby';e.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('#btStudyPassageForm').requestSubmit();}`);
 await wait('!!document.querySelector(".bt-study-passage")');
 assert.equal(await evaluate('document.querySelector(".bt-study-passage").dataset.studyPage'),'7');
 assert.ok(await evaluate('document.querySelector(".bt-study-passage").innerText.includes("Centripetal acceleration points toward the center")'));
 await click('.bt-study-passage');
 await wait('document.querySelector("#btReaderPageInp")?.value==="7"');
 assert.equal(await evaluate('document.querySelector("#btStudyNote").value'),'My note: centripetal acceleration < points inward');
 assert.equal(await evaluate('document.querySelector("#btStudyBookmark").getAttribute("aria-pressed")'),'true');
 await click('#btStudyExport');for(let i=0;i<40;i++){try{if((await fs.stat(dir+'/textbook-notes.txt')).size>0)break;}catch{}await sleep(100);}
 assert.match(await fs.readFile(dir+'/textbook-notes.txt','utf8'),/Page 7 ---\nMy note: centripetal acceleration/);
 // Portrait and landscape real browser layout; PDF remains present and scrollable.
 await page.call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:3,mobile:true});await sleep(400);const portrait=await measure();
 assert.ok(portrait.docWidth<=portrait.windowWidth+1&&portrait.viewport>100);
 await page.call('Emulation.setDeviceMetricsOverride',{width:844,height:390,deviceScaleFactor:2,mobile:true});await sleep(400);const landscape=await measure();
 assert.ok(landscape.docWidth<=landscape.windowWidth+1&&landscape.viewport>=180,JSON.stringify(landscape));
 assert.ok(await evaluate('document.querySelector("#btStudyBookmarks").getBoundingClientRect().height>20'),'saved-page list must not collapse in landscape');
 const shot=await page.call('Page.captureScreenshot',{format:'png'});await fs.writeFile('/tmp/snake-study-notes-landscape.png',Buffer.from(shot.data,'base64'));
 await jump(12);await setInput('#btStudyNote','Immediate reload note');
 await page.call('Page.reload');await wait('!!document.querySelector("#btGlobalFileInput")');
 await open(fixture);await wait('document.querySelector("#btReaderPageInp")?.value==="12"');
 await click('[data-reader-panel="study"]');assert.equal(await evaluate('document.querySelector("#btStudyNote").value'),'Immediate reload note');
 await click('[data-study-page="7"]');await wait('document.querySelector("#btReaderPageInp")?.value==="7"');
 assert.ok(await evaluate('document.querySelector("#btStudyNote").value.includes("centripetal acceleration")'));
 await open(different);await wait('document.querySelector(".bt-reader-titleline small")?.textContent.includes("of 1 ")');
 await click('[data-reader-panel="study"]');
 assert.equal(await evaluate('document.querySelector("#btStudyNote").value'),'');
 assert.equal(await evaluate('document.querySelectorAll("[data-study-page]").length'),0);
 const keys=await evaluate('Object.keys(localStorage).filter(x=>x.startsWith("snakecity.pdf-study.v1.")).length');
 await open(protectedFile);await wait('!!document.querySelector("#btReaderUnlockInp")');
 await evaluate(`{document.querySelector('#btReaderUnlockInp').value='test-open';document.querySelector('#btReaderUnlockForm').requestSubmit();}`);
 await wait('document.querySelector(".bt-reader-filename")?.textContent.includes("protected.pdf")');
 await click('[data-reader-panel="study"]');
 assert.equal(await evaluate('document.querySelector("#btStudyQuery").disabled'),true);
 assert.equal(await evaluate('!!document.querySelector("[data-ocr-action=recognize]")'),false);
 assert.equal(await evaluate('!!document.querySelector("[data-ocr-action=batch]")'),false);
 await setInput('#btStudyNote','Protected session note');await sleep(400);
 assert.equal(await evaluate('Object.keys(localStorage).filter(x=>x.startsWith("snakecity.pdf-study.v1.")).length'),keys);
 assert.ok(await evaluate('document.querySelector("#btStudyStatus").textContent.toLowerCase().includes("session")'));
 console.log(JSON.stringify({portrait,landscape,verified:'local PDF notes, bookmark, passage citation, export, immediate-reload resume, same-name document isolation, protected-document session-only notes and restricted extraction'},null,2));
}finally{page.close();await fs.rm(dir,{recursive:true,force:true});}
