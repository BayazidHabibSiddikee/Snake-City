/** Bound PDF reader backing stores independently of displayed zoom. */
export const PDF_PAGE_MAX_PIXELS = 2_500_000;
export const PDF_PAGE_MAX_EDGE = 4096;
export const PDF_THUMB_MAX_PIXELS = 32_000;
export const PDF_THUMB_MAX_EDGE = 200;
export const PDF_THUMB_COUNT = 9;

export function readerRasterScale(width: number, height: number, desired: number, maxPixels = PDF_PAGE_MAX_PIXELS, maxEdge = PDF_PAGE_MAX_EDGE): number {
  if (![width,height,desired,maxPixels,maxEdge].every(n=>Number.isFinite(n)&&n>0)) return 1;
  return Math.min(desired, Math.sqrt(maxPixels / width / height), maxEdge / width, maxEdge / height);
}
export function readerThumbnailPages(current: number, total: number): number[] {
  if (!Number.isSafeInteger(total) || total < 1) return [];
  const count = Math.min(PDF_THUMB_COUNT,total);
  const page = Number.isFinite(current) ? Math.max(1,Math.min(total,Math.round(current))) : 1;
  const first = Math.max(1,Math.min(total-count+1,page-Math.floor(count/2)));
  return Array.from({length:count},(_,i)=>first+i);
}
/** Keep frequently used text pages without retaining an entire textbook. */
export class ReaderTextCache {
  private entries = new Map<number,string>();
  private characters = 0;
  get(page: number): string | undefined {
    const text=this.entries.get(page);
    if(text!==undefined){this.entries.delete(page);this.entries.set(page,text);}
    return text;
  }
  set(page:number,text:string):void {
    const previous=this.entries.get(page);
    if(previous!==undefined){this.entries.delete(page);this.characters-=previous.length;}
    if(text.length>500_000)return;
    this.entries.set(page,text);this.characters+=text.length;
    while(this.entries.size>24 || this.characters>500_000){
      const first=this.entries.keys().next().value;
      if(first===undefined)break;
      this.characters-=this.entries.get(first)!.length;
      this.entries.delete(first);
    }
  }
  clear():void{this.entries.clear();this.characters=0;}
  get size():number{return this.entries.size;}
}
