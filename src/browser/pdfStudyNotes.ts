/** Local, bounded, document-specific study state. Never stores PDF bytes or source text. */
export const PDF_STUDY_PREFIX='snakecity.pdf-study.v1.';
export const MAX_NOTE_LENGTH=4000;
const MAX_NOTES=200, MAX_BOOKMARKS=400, MAX_NOTE_CHARS=200_000;
export interface PdfStudyRecord {version:1;lastPage:number;bookmarks:number[];notes:Array<{page:number;text:string}>}
export function emptyPdfStudyRecord():PdfStudyRecord{return {version:1,lastPage:1,bookmarks:[],notes:[]};}
function validPage(p:unknown,total:number):p is number {return typeof p==='number'&&Number.isSafeInteger(p)&&p>=1&&p<=total;}
export async function pdfStudyStorageKey(bytes:Uint8Array):Promise<string|null>{
  if(!globalThis.crypto?.subtle)return null;
  try {
    const digest=await crypto.subtle.digest('SHA-256',bytes.buffer instanceof ArrayBuffer ? bytes as Uint8Array<ArrayBuffer> : bytes.slice());
    return PDF_STUDY_PREFIX+Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
  }catch{return null;}
}
export function parsePdfStudyRecord(raw:string|null,total:number):PdfStudyRecord{
  if(raw===null)return emptyPdfStudyRecord();
  if(raw.length>1_300_000)throw Error('Study data too large');
  const value:unknown=JSON.parse(raw);
  if(!value||typeof value!=='object')throw Error('Invalid study data');
  const v=value as Partial<PdfStudyRecord>;
  if(v.version!==1||!validPage(v.lastPage,total)||!Array.isArray(v.bookmarks)||!Array.isArray(v.notes)||v.bookmarks.length>MAX_BOOKMARKS||v.notes.length>MAX_NOTES)throw Error('Invalid study data');
  const notes:PdfStudyRecord['notes']=[];
  let chars=0;
  for(const n of v.notes){
    if(!n||!validPage(n.page,total)||typeof n.text!=='string'||n.text.length>MAX_NOTE_LENGTH||notes.some(x=>x.page===n.page))throw Error('Invalid study note');
    chars+=n.text.length;
    notes.push({page:n.page,text:n.text});
  }
  if(chars>MAX_NOTE_CHARS||v.bookmarks.some(p=>!validPage(p,total)))throw Error('Invalid study data');
  return {version:1,lastPage:v.lastPage,bookmarks:[...new Set(v.bookmarks)].sort((a,b)=>a-b),notes};
}
export function updatePdfStudyNote(record:PdfStudyRecord,page:number,text:string,total:number):boolean{
  if(!validPage(page,total)||text.length>MAX_NOTE_LENGTH)return false;
  const notes=record.notes.filter(n=>n.page!==page);
  if(text.trim())notes.push({page,text});
  if(notes.length>MAX_NOTES||notes.reduce((n,x)=>n+x.text.length,0)>MAX_NOTE_CHARS)return false;
  record.notes=notes.sort((a,b)=>a.page-b.page);return true;
}
export function togglePdfStudyBookmark(record:PdfStudyRecord,page:number,total:number):boolean{
  if(!validPage(page,total))return false;
  if(record.bookmarks.includes(page))record.bookmarks=record.bookmarks.filter(p=>p!==page);
  else {if(record.bookmarks.length>=MAX_BOOKMARKS)return false;record.bookmarks=[...record.bookmarks,page].sort((a,b)=>a-b);}
  return true;
}
export function exportPdfStudyNotes(name:string,record:PdfStudyRecord):string{
  const safeName=name.replace(/[\r\n]/g,' ');
  const lines=[`Study notes: ${safeName}`,`Last page: ${record.lastPage}`,`Bookmarks: ${record.bookmarks.join(', ')||'None'}`,''];
  for(const note of record.notes){lines.push(`--- Page ${note.page} ---`,note.text,'');}
  return lines.join('\n');
}

export interface PdfPassage {page:number;text:string;score:number}
const STOP=new Set('a an the of in on at to is are was were what which who when how why does do did can could would should and or for from with about explain tell me this that it i you please'.split(' '));
function words(text:string):string[]{return (text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu)??[]);}
export function passageQueryTerms(query:string):string[]{return [...new Set(words(query.slice(0,240)).filter(t=>!STOP.has(t)))].slice(0,16);}
export function rankPdfPagePassages(page:number,text:string,query:string):PdfPassage[]{
  const terms=passageQueryTerms(query);if(!terms.length)return [];
  const normalized=text.slice(0,100_000).replace(/\s+/g,' ').trim();
  const tokens=normalized.split(' ');
  const found:PdfPassage[]=[];
  // Overlapping short excerpts retain context without inventing an answer.
  for(let i=0;i<tokens.length;i+=32){
    const snippet=tokens.slice(i,i+48).join(' ').slice(0,420);
    if(!snippet)continue;
    const set=new Set(words(snippet));
    const hits=terms.filter(t=>set.has(t)).length;
    if(!hits)continue;
    const score=hits*10+(hits===terms.length?5:0);
    found.push({page,text:snippet,score});
    if(i+48>=tokens.length)break;
  }
  return found.sort((a,b)=>b.score-a.score).slice(0,2);
}
export function pdfPassagePageRange(current:number,total:number,scope:'page'|'nearby'):number[]{
  if(!validPage(current,total))return [];
  if(scope==='page')return [current];
  const count=Math.min(total,50),first=Math.max(1,Math.min(total-count+1,current-Math.floor(count/2)));
  return Array.from({length:count},(_,i)=>first+i);
}
