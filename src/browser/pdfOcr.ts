import {readerRasterScale} from './pdfReaderBudget.ts';
export type PdfOcrLanguage='eng'|'ben'|'eng+ben';
export interface PdfOcrResult {text:string;confidence:number;language:PdfOcrLanguage}
export const PDF_OCR_MAX_BATCH_PAGES=10;
export function pdfOcrLanguage(value:unknown):PdfOcrLanguage{return value==='ben'||value==='eng+ben'?value:'eng';}
export function pdfOcrRasterScale(width:number,height:number):number{return readerRasterScale(width,height,3,3_000_000,4096);}
export function pdfOcrPageRange(first:number,last:number,total:number):number[]|null{
  if(![first,last,total].every(Number.isSafeInteger)||first<1||last<first||last>total||last-first+1>PDF_OCR_MAX_BATCH_PAGES)return null;
  return Array.from({length:last-first+1},(_,i)=>first+i);
}
export class PdfOcrSessionCache {
  private entries=new Map<number,PdfOcrResult>();
  private chars=0;
  get(page:number):PdfOcrResult|undefined{
    const v=this.entries.get(page);if(v){this.entries.delete(page);this.entries.set(page,v);}return v;
  }
  set(page:number,result:PdfOcrResult):void{
    const previous=this.entries.get(page);if(previous){this.chars-=previous.text.length;this.entries.delete(page);}
    const bounded={...result,text:result.text.slice(0,100_000)};
    this.entries.set(page,bounded);this.chars+=bounded.text.length;
    while(this.entries.size>12||this.chars>500_000){
      const k=this.entries.keys().next().value;if(k===undefined)break;
      this.chars-=this.entries.get(k)!.text.length;this.entries.delete(k);
    }
  }
  /** Keep a student's correction in the same bounded session entry, without
   * creating a second unbounded draft or changing the engine confidence. */
  updateText(page:number,text:string):boolean{
    const result=this.get(page);
    if(!result||text.length>100_000)return false;
    this.set(page,{...result,text});
    return true;
  }
  pages():number[]{return [...this.entries.keys()].sort((a,b)=>a-b);}
  exportText():string{return this.pages().map(p=>`--- Page ${p} (OCR; review against original) ---\n${this.entries.get(p)!.text}`).join('\n\n');}
  clear():void{this.entries.clear();this.chars=0;}
}

export interface PdfOcrWorkerSession {
  recognize(png:ArrayBuffer):Promise<PdfOcrResult>;
  close():void;
}
/** One isolated worker and one warm recognition engine per batch. Sequential
 * requests, bounded timeout per page, no CDN or document upload. */
export function createPdfOcrSession(language:PdfOcrLanguage,signal:AbortSignal,onProgress:(status:string,progress:number)=>void):PdfOcrWorkerSession{
  if(signal.aborted)throw new DOMException('OCR canceled','AbortError');
  const worker=new Worker(new URL('./pdfOcrWorker.ts',import.meta.url),{type:'module'});
  const assetBase=new URL('assets/ocr/v7/',new URL((import.meta as ImportMeta&{env?:{BASE_URL?:string}}).env?.BASE_URL??'/',location.href)).href;
  let closed=false,nextId=0;
  let pending:{id:number;timer:number;resolve:(r:PdfOcrResult)=>void;reject:(e:Error)=>void}|null=null;
  const fail=(error:Error)=>{
    if(closed)return;
    closed=true;
    const current=pending;pending=null;
    if(current){window.clearTimeout(current.timer);current.reject(error);}
    signal.removeEventListener('abort',abort);worker.terminate();
  };
  const abort=()=>fail(new DOMException('OCR canceled','AbortError'));
  signal.addEventListener('abort',abort,{once:true});
  worker.onerror=()=>fail(Error('Local OCR engine failed to load.'));
  worker.onmessage=(event:MessageEvent)=>{
    const msg=event.data;
    if(closed||!pending||msg?.id!==pending.id)return;
    if(msg.type==='progress')onProgress(String(msg.status),Number(msg.progress));
    else if(msg.type==='error')fail(Error(String(msg.message||'Recognition failed')));
    else if(msg.type==='result'){
      const current=pending;pending=null;window.clearTimeout(current.timer);
      current.resolve({text:String(msg.text??'').slice(0,100_000),confidence:Number.isFinite(msg.confidence)?Math.max(0,Math.min(100,msg.confidence)):0,language});
    }
  };
  return {
    recognize(png:ArrayBuffer):Promise<PdfOcrResult>{
      if(closed||signal.aborted)return Promise.reject(new DOMException('OCR canceled','AbortError'));
      if(pending)return Promise.reject(Error('OCR is already recognizing a page'));
      const id=++nextId;
      return new Promise((resolve,reject)=>{
        const timer=window.setTimeout(()=>fail(Error('OCR page timed out. Try again or choose a single language.')),90_000);
        pending={id,timer,resolve,reject};
        try{worker.postMessage({id,png,language,assetBase},[png]);}
        catch(error){fail(error instanceof Error?error:Error('Could not start OCR'));}
      });
    },
    close:()=>fail(new DOMException('OCR session closed','AbortError')),
  };
}

export async function recognizePdfPage(png:ArrayBuffer,language:PdfOcrLanguage,signal:AbortSignal,onProgress:(status:string,progress:number)=>void):Promise<PdfOcrResult>{
  const session=createPdfOcrSession(language,signal,onProgress);
  try{return await session.recognize(png);}finally{session.close();}
}
