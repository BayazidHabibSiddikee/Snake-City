import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import * as THREE from 'three';
import { ARENA_MAP_ORDER } from '../src/arena/arenaMaps.ts';
import { arenaSurfaceUrls, batchArenaObstacles } from '../src/arena/arenaMaterials.ts';

test('all four maps and the shared stone have local 256px albedo, normal and packed ORM',()=>{
  for(const id of [...ARENA_MAP_ORDER,'weathered_stone'] as const){
    const urls=arenaSurfaceUrls(id);
    assert.equal(urls.length,3);
    for(const url of urls){
      const bytes=fs.readFileSync('public'+url);
      assert.equal(bytes.subarray(1,4).toString(),'PNG');
      assert.equal(bytes.readUInt32BE(16),256);assert.equal(bytes.readUInt32BE(20),256);
      assert.ok(bytes.length<160_000);
    }
  }
});
test('static obstacle batches preserve world-space bounds, material and animated flame',()=>{
  const root=new THREE.Group();root.position.set(8,0,-7);
  const mat=new THREE.MeshStandardMaterial(), animatedMat=new THREE.MeshStandardMaterial();
  const groups:THREE.Group[]=[];const before=new THREE.Box3();
  const meshes:THREE.Mesh[]=[];
  for(let i=0;i<12;i++){
    const group=new THREE.Group();group.position.set(i*2,i%2,-i);group.rotation.y=i*.07;
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(1,2,1),mat);group.add(mesh);root.add(group);groups.push(group);meshes.push(mesh);
  }
  const flame=new THREE.Mesh(new THREE.OctahedronGeometry(),animatedMat);groups[0].add(flame);
  root.updateMatrixWorld(true);for(const mesh of meshes)before.union(new THREE.Box3().setFromObject(mesh,true));
  const stats=batchArenaObstacles(root,groups,new Set([flame]));
  assert.deepEqual(stats,{before:12,after:1,batches:1});
  assert.equal(flame.parent,groups[0]);assert.equal(meshes.filter(m=>m.parent).length,0);
  const merged=root.children.find(e=>e instanceof THREE.Mesh) as THREE.Mesh;
  assert.equal(merged.material,mat);root.updateMatrixWorld(true);
  const after=new THREE.Box3().setFromObject(merged,true);
  assert.ok(before.min.distanceTo(after.min)<1e-5);
  assert.ok(before.max.distanceTo(after.max)<1e-5);
  merged.geometry.dispose();flame.geometry.dispose();mat.dispose();animatedMat.dispose();
});
