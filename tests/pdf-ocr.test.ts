import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PdfOcrSessionCache,pdfOcrRasterScale,pdfOcrLanguage,pdfOcrPageRange} from '../src/browser/pdfOcr.ts';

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

test('OCR batch range is explicit, inclusive and capped at ten pages',()=>{
  assert.deepEqual(pdfOcrPageRange(3,5,100),[3,4,5]);
  assert.deepEqual(pdfOcrPageRange(90,99,100),[90,91,92,93,94,95,96,97,98,99]);
  for(const [first,last,total] of [[0,5,10],[8,2,10],[1,11,30],[1,12,10],[1.5,4,10],[NaN,3,10]])assert.equal(pdfOcrPageRange(first,last,total),null);
});
test('recognized-page export uses sorted OCR page labels, never pretending to contain the full book',()=>{
  const c=new PdfOcrSessionCache();c.set(8,{text:'eight',confidence:85,language:'eng'});c.set(3,{text:'three',confidence:90,language:'eng'});
  assert.deepEqual(c.pages(),[3,8]);assert.match(c.exportText(),/Page 3 \(OCR; review against original\) ---\nthree[\s\S]*Page 8/);
});


test('OCR edits replace a retained page in-place, preserve engine metadata and export immediately',()=>{
  const c=new PdfOcrSessionCache();c.set(3,{text:'original',confidence:87,language:'ben'});
  assert.equal(c.updateText(6,'not recognized'),false);
  assert.equal(c.updateText(3,'corrected বাংলা'),true);
  assert.deepEqual(c.get(3),{text:'corrected বাংলা',confidence:87,language:'ben'});
  assert.match(c.exportText(),/corrected বাংলা/);
  assert.equal(c.updateText(3,'a'.repeat(100_001)),false);
  assert.equal(c.get(3)?.text,'corrected বাংলা');
  assert.equal(c.updateText(3,''),true);
  assert.equal(c.get(3)?.text,'');
  c.clear();assert.equal(c.updateText(3,'not from this document'),false);
});
