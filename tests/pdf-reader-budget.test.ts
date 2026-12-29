import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readerRasterScale, readerThumbnailPages, ReaderTextCache, PDF_PAGE_MAX_PIXELS, PDF_PAGE_MAX_EDGE, PDF_THUMB_MAX_PIXELS, PDF_THUMB_MAX_EDGE } from '../src/browser/pdfReaderBudget.ts';

test('PDF reader raster uses native density when small and bounds large zoom canvases',()=>{
  assert.equal(readerRasterScale(300,400,2),2);
  for(const [w,h] of [[2000,3000],[12000,800],[800,20000],[612,792]]){
    const scale=readerRasterScale(w,h,2);
    assert.ok(Math.floor(w*scale)*Math.floor(h*scale)<=PDF_PAGE_MAX_PIXELS);
    assert.ok(Math.floor(w*scale)<=PDF_PAGE_MAX_EDGE&&Math.floor(h*scale)<=PDF_PAGE_MAX_EDGE);
    const thumb=readerRasterScale(w,h,.22,PDF_THUMB_MAX_PIXELS,PDF_THUMB_MAX_EDGE);
    assert.ok(Math.floor(w*thumb)*Math.floor(h*thumb)<=PDF_THUMB_MAX_PIXELS);
  }
});
test('nearby thumbs reach all textbook pages without generating sixty at once',()=>{
  assert.deepEqual(readerThumbnailPages(1,120),[1,2,3,4,5,6,7,8,9]);
  assert.deepEqual(readerThumbnailPages(100,120),[96,97,98,99,100,101,102,103,104]);
  assert.deepEqual(readerThumbnailPages(120,120),[112,113,114,115,116,117,118,119,120]);
  assert.deepEqual(readerThumbnailPages(2,3),[1,2,3]);
});
test('reader text cache bounds pages and characters, preserves recent entries',()=>{
  const cache=new ReaderTextCache();
  for(let i=1;i<=24;i++)cache.set(i,'x');
  assert.equal(cache.get(1),'x');cache.set(25,'y');
  assert.equal(cache.get(2),undefined);assert.equal(cache.get(1),'x');assert.equal(cache.size,24);
  cache.set(26,'x'.repeat(490000));cache.set(27,'y'.repeat(20000));
  assert.equal(cache.get(26),undefined);assert.equal(cache.get(27)?.length,20000);
  cache.set(28,'z'.repeat(500001));assert.equal(cache.get(28),undefined);
  cache.clear();assert.equal(cache.size,0);
});
