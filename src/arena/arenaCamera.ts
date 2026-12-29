import { ARENA_MAPS, arenaTerrainHeightAt } from './arenaMaps.ts';
import type { ArenaMapId } from './arenaTypes.ts';

type Position = {x:number;y:number;z:number};
type Occluder = {x:number;z:number;radius:number;low:number;high:number};
const occluders = Object.fromEntries(Object.values(ARENA_MAPS).map(map=>[map.id,map.obstacles.map(o=>{
  // Conservative approximate bounds including decorative bases, caps and tilts.
  const y=arenaTerrainHeightAt(map.id,o.x,o.z);
  return {x:o.x,z:o.z,radius:o.radius*1.12+0.25,low:y-0.4,high:y+Math.max(o.height,o.radius)+0.95};
})])) as Record<ArenaMapId,Occluder[]>;

export function arenaCameraSightBlocked(map: ArenaMapId, focus: Position, camera: Position): boolean {
  const dx=camera.x-focus.x, dz=camera.z-focus.z, dy=camera.y-focus.y;
  const len2=dx*dx+dz*dz;
  for(const o of occluders[map]){
    const ox=focus.x-o.x, oz=focus.z-o.z;
    const c=ox*ox+oz*oz-o.radius*o.radius;
    if(c<=0)continue; // collision radius separates player; ignore conservative padded overlap at target.
    if(len2<1e-8)continue;
    const b=ox*dx+oz*dz;
    const disc=b*b-len2*c;
    if(disc<0)continue;
    const root=Math.sqrt(disc);
    const t0=Math.max(0,(-b-root)/len2),t1=Math.min(1,(-b+root)/len2);
    if(t0>t1)continue;
    const y0=focus.y+dy*t0,y1=focus.y+dy*t1;
    if(Math.min(y0,y1)<=o.high && Math.max(y0,y1)>=o.low)return true;
  }
  return false;
}

// Keep the horizontal viewing direction constant: WASD and the touch pad
// retain their screen-oriented movement. A closer, steeper view clears pillars.
const elevations = [[16.5,21.5],[21,18],[25,14],[28,9],[30,4],[32,.5]] as const;
export function arenaCameraTarget(map: ArenaMapId, player: Position): Position {
  const focus={x:player.x,y:player.y+1.15,z:player.z};
  for(const [height,back] of elevations){
    const camera={x:player.x,y:player.y+height,z:player.z+back};
    if(!arenaCameraSightBlocked(map,focus,camera))return camera;
  }
  return {x:player.x,y:player.y+32,z:player.z+.5};
}
