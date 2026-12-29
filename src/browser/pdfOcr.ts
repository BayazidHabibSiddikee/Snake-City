import {readerRasterScale} from './pdfReaderBudget.ts';
export type PdfOcrLanguage='eng'|'ben'|'eng+ben';
export interface PdfOcrResult {text:string;confidence:number;language:PdfOcrLanguage}
export function pdfOcrLanguage(value:unknown):PdfOcrLanguage{return value==='ben'||value==='eng+ben'?value:'eng';}
export function pdfOcrRasterScale(width:number,height:number):number{return readerRasterScale(width,height,3,3_000_000,4096);}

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
  clear():void{this.entries.clear();this.chars=0;}
}

/** One isolated, cancellable worker per page. All engine/model URLs are local.
 * Terminate the outer worker (and its nested recognition worker) on every exit. */
export function recognizePdfPage(png:ArrayBuffer,language:PdfOcrLanguage,signal:AbortSignal,onProgress:(status:string,progress:number)=>void):Promise<PdfOcrResult>{
  if(signal.aborted)return Promise.reject(new DOMException('OCR canceled','AbortError'));
  const worker=new Worker(new URL('./pdfOcrWorker.ts',import.meta.url),{type:'module'});
  const assetBase=new URL('assets/ocr/v7/',new URL((import.meta as ImportMeta&{env?:{BASE_URL?:string}}).env?.BASE_URL??'/',location.href)).href;
  return new Promise((resolve,reject)=>{
    let finished=false;
    const finish=(error?:Error,result?:PdfOcrResult)=>{
      if(finished)return;finished=true;clearTimeout(timer);signal.removeEventListener('abort',abort);worker.terminate();
      if(error)reject(error);else if(result)resolve(result);else reject(Error('No OCR result'));
    };
    const abort=()=>finish(new DOMException('OCR canceled','AbortError'));
    const timer=window.setTimeout(()=>finish(Error('OCR timed out. Try again or choose a single language.')),90_000);
    signal.addEventListener('abort',abort,{once:true});
    worker.onerror=()=>finish(Error('Local OCR engine failed to load.'));
    worker.onmessage=(event:MessageEvent)=>{
      const msg=event.data;
      if(msg?.type==='progress')onProgress(String(msg.status),Number(msg.progress));
      else if(msg?.type==='result')finish(undefined,{text:String(msg.text??'').slice(0,100_000),confidence:Number.isFinite(msg.confidence)?Math.max(0,Math.min(100,msg.confidence)):0,language});
      else if(msg?.type==='error')finish(Error(String(msg.message||'Recognition failed')));
    };
    try{worker.postMessage({png,language,assetBase},[png]);}catch(error){finish(error instanceof Error?error:Error('Could not start OCR'));}
  });
}
