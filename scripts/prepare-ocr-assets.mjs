import {mkdir,copyFile,readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
const target='public/assets/ocr/v7';
const assets=[
 ['tesseract.js/dist/worker.min.js','worker.min.js'],
 ['tesseract.js-core/tesseract-core-lstm.wasm.js','core/tesseract-core-lstm.wasm.js'],
 ['tesseract.js-core/tesseract-core-simd-lstm.wasm.js','core/tesseract-core-simd-lstm.wasm.js'],
 ['tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js','core/tesseract-core-relaxedsimd-lstm.wasm.js'],
 ['@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz','lang/eng.traineddata.gz'],
 ['@tesseract.js-data/ben/4.0.0_best_int/ben.traineddata.gz','lang/ben.traineddata.gz'],
 ['tesseract.js/LICENSE.md','licenses/tesseract-js.txt'],
 ['tesseract.js-core/LICENSE','licenses/tesseract-js-core.txt'],
];
const manifest=[];
for(const [source,dest] of assets){
 const input=path.join('node_modules',source),out=path.join(target,dest);
 await mkdir(path.dirname(out),{recursive:true});
 await copyFile(input,out);
 const bytes=await readFile(out);
 manifest.push({path:dest,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
}
await writeFile(path.join(target,'licenses','MODEL-PROVENANCE.txt'),[
 'Tesseract.js 7.0.0 and tesseract.js-core (Apache-2.0): https://github.com/naptha/tesseract.js',
 'eng/ben traineddata: @tesseract.js-data/eng@1.0.0 and @tesseract.js-data/ben@1.0.0 (package metadata MIT).',
 'The 4.0.0_best_int files are integerized Tesseract LSTM model data distributed by https://github.com/naptha/tessdata.',
 'Upstream Tessdata Best models are Apache-2.0: https://github.com/tesseract-ocr/tessdata_best/blob/main/LICENSE',
 'Apache-2.0 license text is provided in tesseract-js-core.txt.',
 'No training data or PDF pages are included in these runtime assets.'
].join('\n')+'\n');
await writeFile(path.join(target,'manifest.json'),JSON.stringify({engine:'Tesseract.js 7.0.0',languages:['eng','ben'],assets:manifest},null,2)+'\n');
console.log(`Prepared ${manifest.length} local OCR assets (${(manifest.reduce((n,x)=>n+x.bytes,0)/1024/1024).toFixed(1)} MiB total).`);
