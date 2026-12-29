import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PdfOcrSessionCache,pdfOcrRasterScale,pdfOcrLanguage} from '../src/browser/pdfOcr.ts';

test('OCR raster is independently bounded and language choices cannot inject model paths',()=>{
  for(const [w,h] of [[612,792],[2400,3200],[50,40000],[8000,8000]]){
    const s=pdfOcrRasterScale(w,h);
    assert.ok(w*h*s*s<=3_000_000.01&&w*s<=4096.01&&h*s<=4096.01);
  }
  assert.equal(pdfOcrLanguage('eng+ben'),'eng+ben');
  assert.equal(pdfOcrLanguage('ben'),'ben');
  assert.equal(pdfOcrLanguage('../../remote'),'eng');
});
test('OCR session text is bounded, replaceable, and cleared between documents',()=>{
  const c=new PdfOcrSessionCache();
  for(let p=1;p<=20;p++)c.set(p,{text:'word '.repeat(20000),confidence:90,language:'eng'});
  assert.equal(c.get(1),undefined);
  assert.equal(c.get(20)?.text.length,100000);
  c.set(20,{text:'reviewed',confidence:90,language:'eng'});
  assert.equal(c.get(20)?.text,'reviewed');
  c.clear();assert.equal(c.get(20),undefined);
});
