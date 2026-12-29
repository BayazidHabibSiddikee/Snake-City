import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { ArenaMapId } from './arenaTypes.ts';

export type ArenaSurfaceId = ArenaMapId | 'weathered_stone';
export const ARENA_PBR_SIZE = 256;
export function arenaSurfaceUrls(id: ArenaSurfaceId): [string,string,string] {
  const base = (import.meta as ImportMeta & {env?:{BASE_URL?:string}}).env?.BASE_URL ?? '/';
  return ['albedo','normal','orm'].map(channel=>`${base}assets/arena-pbr/${id}-${channel}.png`) as [string,string,string];
}

/** Load once per surface, shared by all selected materials. Keep color fallback
 * visible until all three textures are ready. A disposed map cannot acquire late GPU assets. */
export function applyArenaSurface(
  id: ArenaSurfaceId,
  repeat: number,
  mats: THREE.MeshStandardMaterial[],
  normalStrength: number,
  isDisposed: () => boolean,
  owned: THREE.Texture[],
): Promise<boolean> {
  const loader = new THREE.TextureLoader();
  const loaded: THREE.Texture[] = [];
  const jobs=arenaSurfaceUrls(id).map(async (url,index)=>{
    const tex=await loader.loadAsync(url);
    if(isDisposed()){tex.dispose();throw new Error('Arena unloaded');}
    tex.colorSpace=index===0?THREE.SRGBColorSpace:THREE.NoColorSpace;
    tex.wrapS=tex.wrapT=THREE.RepeatWrapping;
    tex.repeat.set(repeat,repeat);
    tex.anisotropy=2; // modest filtering budget, no extra textures
    tex.needsUpdate=true;
    loaded.push(tex);
    return tex;
  });
  return Promise.allSettled(jobs).then(results=>{
    if(isDisposed()||results.some(value=>value.status!=='fulfilled')){
      for(const texture of loaded)texture.dispose();
      return false;
    }
    const [albedo,normal,orm]=results.map(value=>(value as PromiseFulfilledResult<THREE.Texture>).value);
    owned.push(albedo,normal,orm);
    for(const mat of mats){
      mat.map=albedo;mat.normalMap=normal;mat.normalScale.setScalar(normalStrength);
      mat.roughnessMap=orm;mat.metalnessMap=orm;mat.aoMap=orm;
      mat.roughness=1;mat.metalness=1;mat.aoMapIntensity=.55;
      mat.needsUpdate=true;
    }
    return true;
  });
}

/** Combine immutable obstacles with the same shared PBR material into one
 * world-space mesh. Animated flames, multi-material meshes and non-mesh
 * effects stay separate. Collision data remains the original map definitions. */
export function batchArenaObstacles(root: THREE.Group, obstacles: THREE.Group[], animated: ReadonlySet<THREE.Object3D>): {before:number;after:number;batches:number} {
  type Entry={mesh:THREE.Mesh; baked:THREE.BufferGeometry};
  const groups=new Map<THREE.Material,Entry[]>();
  let before=0, batches=0, removed=0;
  root.updateMatrixWorld(true);
  const worldToRoot=root.matrixWorld.clone().invert();
  for(const obstacle of obstacles){
    obstacle.traverse(object=>{
      if(!(object instanceof THREE.Mesh)||animated.has(object)||Array.isArray(object.material))return;
      before++;
      const geometry=object.geometry.clone();
      geometry.applyMatrix4(worldToRoot.clone().multiply(object.matrixWorld));
      const group=groups.get(object.material)??[];
      group.push({mesh:object,baked:geometry});groups.set(object.material,group);
    });
  }
  for(const [material,entries] of groups){
    if(entries.length<2){entries.forEach(e=>e.baked.dispose());continue;}
    // All source obstacle objects use indexed position/normal/uv geometry.
    // If a future asset is incompatible, leave the original draw calls intact.
    const first=entries[0].baked;
    const compatible=entries.every(e=>Boolean(e.baked.index)===Boolean(first.index)&&Object.keys(e.baked.attributes).sort().join(',')===Object.keys(first.attributes).sort().join(','));
    const merged=compatible?mergeGeometries(entries.map(e=>e.baked),false):null;
    entries.forEach(e=>e.baked.dispose());
    if(!merged)continue;
    merged.computeBoundingBox();merged.computeBoundingSphere();
    const batch=new THREE.Mesh(merged,material);
    batch.name='Static arena obstacles · '+(material.name||'surface');
    batch.castShadow=true;batch.receiveShadow=true;
    for(const {mesh} of entries){mesh.removeFromParent();mesh.geometry.dispose();}
    root.add(batch);removed+=entries.length;batches++;
  }
  return {before,after:before-removed+batches,batches};
}
