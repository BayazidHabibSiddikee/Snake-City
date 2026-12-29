import assert from 'node:assert/strict';
import {test} from 'node:test';
import {emptyPdfStudyRecord,parsePdfStudyRecord,pdfStudyStorageKey,updatePdfStudyNote,togglePdfStudyBookmark,exportPdfStudyNotes,rankPdfPagePassages,pdfPassagePageRange,passageQueryTerms} from '../src/browser/pdfStudyNotes.ts';

test('PDF identity is content-based not name-based and does not leak filename',async()=>{
  const a=await pdfStudyStorageKey(new Uint8Array([1,2,3]));
  const b=await pdfStudyStorageKey(new Uint8Array([1,2,4]));
  assert.match(a??'',/^snakecity\.pdf-study\.v1\.[0-9a-f]{64}$/);
  assert.notEqual(a,b);
  assert.equal(a,await pdfStudyStorageKey(new Uint8Array([0,1,2,3,0]).subarray(1,4)));
});
test('page notes, bookmarks and resume round-trip; invalid inputs are rejected',()=>{
  const r=emptyPdfStudyRecord();
  r.lastPage=42;
  assert.ok(updatePdfStudyNote(r,42,'My <note>',120));
  assert.ok(togglePdfStudyBookmark(r,42,120));
  assert.deepEqual(parsePdfStudyRecord(JSON.stringify(r),120),r);
  assert.match(exportPdfStudyNotes('Textbook.pdf',r),/Page 42 ---\nMy <note>/);
  assert.equal(updatePdfStudyNote(r,121,'Bad page',120),false);
  assert.equal(updatePdfStudyNote(r,1,'x'.repeat(4001),120),false);
  assert.throws(()=>parsePdfStudyRecord(JSON.stringify(r),10));
  assert.throws(()=>parsePdfStudyRecord('{"version":1,"lastPage":1,"notes":[null],"bookmarks":[]}',120));
  assert.ok(updatePdfStudyNote(r,42,'',120));assert.equal(r.notes.length,0);
  assert.ok(togglePdfStudyBookmark(r,42,120));assert.equal(r.bookmarks.length,0);
});
test('bounded storage budget refuses excess notes without deleting existing work',()=>{
  const r=emptyPdfStudyRecord();
  for(let i=1;i<=50;i++)assert.ok(updatePdfStudyNote(r,i,'x'.repeat(4000),200));
  assert.equal(updatePdfStudyNote(r,51,'new',200),false);
  assert.equal(r.notes.length,50);
  assert.ok(updatePdfStudyNote(r,1,'shorter',200));
  assert.ok(updatePdfStudyNote(r,51,'new',200));
});
test('local passage search handles Unicode and only returns actual source excerpts',()=>{
  const page='Force equals mass times acceleration. Newton described motion. ত্বরণ বল ভর.';
  const top=rankPdfPagePassages(42,page,'What is acceleration?');
  assert.equal(top[0].page,42);assert.ok(page.includes(top[0].text));
  assert.equal(rankPdfPagePassages(1,page,'photosynthesis').length,0);
  assert.equal(rankPdfPagePassages(1,page,'ত্বরণ')[0].page,1);
  assert.deepEqual(passageQueryTerms('what is the'),[]);
  assert.deepEqual(passageQueryTerms('বাংলা ভাষা'),['বাংলা','ভাষা']);
  assert.deepEqual(pdfPassagePageRange(100,120,'page'),[100]);
  assert.equal(pdfPassagePageRange(100,120,'nearby').length,50);
  assert.equal(pdfPassagePageRange(100,120,'nearby').at(-1),120);
});
