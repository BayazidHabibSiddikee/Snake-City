import {createWorker,OEM,PSM} from 'tesseract.js';
import type {PdfOcrLanguage} from './pdfOcr';
type Job={id:number;png:ArrayBuffer;language:PdfOcrLanguage;assetBase:string};
const workerScope=self as unknown as {onmessage:((event:MessageEvent<Job>)=>void)|null;postMessage:(value:unknown)=>void};
let worker:Awaited<ReturnType<typeof createWorker>>|null=null;
let sessionLanguage:PdfOcrLanguage|null=null;
let activeId:number|null=null;
const fail=(err:unknown)=>workerScope.postMessage({type:'error',id:activeId,message:err instanceof Error?err.message:String(err)});
workerScope.onmessage=async({data})=>{
  if(activeId!==null){workerScope.postMessage({type:'error',id:data.id,message:'OCR worker is busy'});return;}
  activeId=data.id;
  try{
    if(!worker){
      const base=new URL(data.assetBase);
      if(base.origin!==self.location.origin)throw Error('OCR assets must be same-origin');
      sessionLanguage=data.language;
      worker=await createWorker(data.language,OEM.LSTM_ONLY,{
        workerPath:new URL('worker.min.js',base).href,
        corePath:new URL('core/',base).href,
        langPath:new URL('lang/',base).href,
        workerBlobURL:false,cacheMethod:'none',gzip:true,
        logger:msg=>workerScope.postMessage({type:'progress',id:activeId,status:msg.status,progress:msg.progress}),
        errorHandler:fail,
      });
      await worker.setParameters({tessedit_pageseg_mode:PSM.AUTO});
      workerScope.postMessage({type:'progress',id:activeId,status:'engine ready',progress:1});
    }else if(sessionLanguage!==data.language)throw Error('Language changed during OCR session');
    const result=await worker.recognize(new Blob([data.png],{type:'image/png'}));
    workerScope.postMessage({type:'result',id:data.id,text:result.data.text,confidence:result.data.confidence});
  }catch(err){
    fail(err);
    if(worker)await worker.terminate();
    worker=null;sessionLanguage=null;
  }finally{activeId=null;}
};
