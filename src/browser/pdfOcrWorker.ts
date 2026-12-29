import {createWorker,OEM,PSM} from 'tesseract.js';
import type {PdfOcrLanguage} from './pdfOcr';
type Job={png:ArrayBuffer;language:PdfOcrLanguage;assetBase:string};
const workerScope=self as unknown as {onmessage:((event:MessageEvent<Job>)=>void)|null;postMessage:(value:unknown)=>void};
workerScope.onmessage=async({data})=>{
  workerScope.onmessage=null;
  let worker:Awaited<ReturnType<typeof createWorker>>|null=null;
  const fail=(err:unknown)=>workerScope.postMessage({type:'error',message:err instanceof Error?err.message:String(err)});
  try{
    const base=new URL(data.assetBase);
    if(base.origin!==self.location.origin)throw Error('OCR assets must be same-origin');
    worker=await createWorker(data.language,OEM.LSTM_ONLY,{
      workerPath:new URL('worker.min.js',base).href,
      corePath:new URL('core/',base).href,
      langPath:new URL('lang/',base).href,
      workerBlobURL:false,cacheMethod:'none',gzip:true,
      logger:msg=>workerScope.postMessage({type:'progress',status:msg.status,progress:msg.progress}),
      errorHandler:fail,
    });
    await worker.setParameters({tessedit_pageseg_mode:PSM.AUTO});
    const result=await worker.recognize(new Blob([data.png],{type:'image/png'}));
    workerScope.postMessage({type:'result',text:result.data.text,confidence:result.data.confidence});
  }catch(err){fail(err);}
  finally{if(worker)await worker.terminate();}
};
