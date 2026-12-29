import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ARENA_MAPS,arenaTerrainHeightAt} from '../src/arena/arenaMaps.ts';
import {arenaCameraSightBlocked,arenaCameraTarget} from '../src/arena/arenaCamera.ts';
import {arenaGraphicsBudget,parseArenaGraphicsPreference,resolveArenaGraphicsProfile} from '../src/arena/arenaGraphics.ts';

test('camera lifts and closes distance to avoid the pillar behind Crimson spawn',()=>{
  const map='crimson_graveyard';
  const p={x:0,z:26,y:arenaTerrainHeightAt(map,0,26)};
  const chest={...p,y:p.y+1.15};
  assert.equal(arenaCameraSightBlocked(map,chest,{x:p.x,y:p.y+16.5,z:p.z+21.5}),true);
  const target=arenaCameraTarget(map,p);
  assert.equal(arenaCameraSightBlocked(map,chest,target),false);
  assert.equal(target.x,p.x);
  assert.ok(target.y>p.y+16.5&&target.z<p.z+21.5);
});

test('camera targets clear all map spawn sight lines, and never reverse screen controls',()=>{
  let count=0;
  for(const map of Object.values(ARENA_MAPS)){
    for(const s of map.spawnPoints){
      const p={x:s.x,z:s.z,y:arenaTerrainHeightAt(map.id,s.x,s.z)};
      const camera=arenaCameraTarget(map.id,p);
      assert.equal(arenaCameraSightBlocked(map.id,{...p,y:p.y+1.15},camera),false,map.id+JSON.stringify(s));
      assert.equal(camera.x,p.x);
      assert.ok(camera.z>p.z);
      count++;
    }
  }
  assert.equal(count,32);
});

test('automatic quality chooses light budget on software GL and touch devices',()=>{
  assert.equal(parseArenaGraphicsPreference('unknown'),'auto');
  assert.equal(resolveArenaGraphicsProfile('auto',true,false),'smooth');
  assert.equal(resolveArenaGraphicsProfile('auto',false,true),'smooth');
  assert.equal(resolveArenaGraphicsProfile('auto',false,false),'cinematic');
  assert.equal(resolveArenaGraphicsProfile('cinematic',true,true),'cinematic');
  assert.equal(resolveArenaGraphicsProfile('smooth',false,false),'smooth');
});

test('smooth and cinematic render budgets bound raster and geometry work',()=>{
  const smooth=arenaGraphicsBudget('smooth',true,960,640,2);
  const high=arenaGraphicsBudget('cinematic',true,960,640,2);
  assert.ok(smooth.pixelRatio<high.pixelRatio);
  assert.equal(smooth.terrainSegments,56);
  assert.equal(high.terrainSegments,112);
  assert.equal(smooth.particleFraction,.4);
  assert.equal(high.particleFraction,1);
  assert.equal(smooth.environment,false);
  assert.equal(high.environment,true);
  for(const profile of ['smooth','cinematic'] as const){
    for(const software of [true,false]){
      const b=arenaGraphicsBudget(profile,software,3840,2160,3);
      assert.ok(3840*2160*b.pixelRatio**2 <= (profile==='smooth'?800000:2500000)+.01);
    }
  }
});
