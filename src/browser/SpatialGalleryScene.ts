import * as THREE from 'three';
import { galleryScreenPosition } from './spatialGalleryModel';
import type { SpatialTabCard } from './spatialWorkspace';

/** Optional, local WebGL scene. No webview, video, iframe, network image or animation loop. */
export class SpatialGalleryScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly camera = new THREE.PerspectiveCamera(44, 1, 0.1, 50);
  private readonly scene = new THREE.Scene();
  private readonly world = new THREE.Group();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly resize: ResizeObserver;
  private readonly screens: THREE.Mesh[] = [];
  private readonly canvas: HTMLCanvasElement;
  private angle = 0;
  private disposed = false;
  private lastKey = '';
  private lastWidth = 0;
  private lastHeight = 0;

  constructor(private readonly host: HTMLElement, private readonly onSelect: (id: string) => void, private readonly onUnavailable: () => void) {
    this.renderer = new THREE.WebGLRenderer({antialias: true, powerPreference: 'low-power', alpha: false});
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.canvas = this.renderer.domElement;
    this.canvas.className = 'spatial-gallery-canvas';
    this.canvas.setAttribute('aria-label', 'Interactive 3D view of your tab screens; use the screen buttons below for keyboard access.');
    this.canvas.setAttribute('role','img');
    this.scene.background = new THREE.Color(0x0c1e1a);
    this.scene.add(this.world, new THREE.HemisphereLight(0xc8eee4,0x0f201a,2));
    const light = new THREE.DirectionalLight(0xd9fff3,2.5); light.position.set(-3,7,6); this.scene.add(light);
    this.canvas.addEventListener('pointerup',this.onPointer);
    this.canvas.addEventListener('webglcontextlost',this.onLost);
    host.append(this.canvas);
    this.resize = new ResizeObserver(() => this.draw()); this.resize.observe(host);
  }

  private readonly onLost = (event: Event) => { event.preventDefault(); if (!this.disposed) this.onUnavailable(); };
  private readonly onPointer = (event: PointerEvent) => {
    if (this.disposed || event.button !== 0) return;
    const rect = this.canvas.getBoundingClientRect(); if (!rect.width || !rect.height) return;
    this.pointer.set((event.clientX-rect.left)/rect.width*2-1,-((event.clientY-rect.top)/rect.height)*2+1);
    this.raycaster.setFromCamera(this.pointer,this.camera);
    const hit=this.raycaster.intersectObjects(this.screens,false)[0];
    if (hit && typeof hit.object.userData.tabId==='string') this.onSelect(hit.object.userData.tabId);
  };

  private clearWorld(): void {
    const geo = new Set<THREE.BufferGeometry>(); const mat = new Set<THREE.Material>(); const tex = new Set<THREE.Texture>();
    this.world.traverse(obj => {
      if (!(obj instanceof THREE.Mesh)) return;
      geo.add(obj.geometry);
      for(const m of Array.isArray(obj.material)?obj.material:[obj.material]) {
        mat.add(m); const map=(m as THREE.MeshBasicMaterial).map; if(map)tex.add(map);
      }
    });
    const children=[...this.world.children];for(const child of children)this.world.remove(child);
    geo.forEach(g=>g.dispose());mat.forEach(m=>m.dispose());tex.forEach(t=>t.dispose());this.screens.length=0;
  }

  private box(w:number,h:number,d:number,x:number,y:number,z:number,material:THREE.Material): THREE.Mesh {
    const obj=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),material);obj.position.set(x,y,z);this.world.add(obj);return obj;
  }

  private screenTexture(card: SpatialTabCard, number: number): THREE.CanvasTexture {
    const canvas=document.createElement('canvas');canvas.width=512;canvas.height=288;
    const ctx=canvas.getContext('2d');
    if(ctx){
      const gradient=ctx.createLinearGradient(0,0,512,288);gradient.addColorStop(0,card.selected?'#366e56':'#245549');gradient.addColorStop(1,'#10261f');ctx.fillStyle=gradient;ctx.fillRect(0,0,512,288);
      ctx.fillStyle=card.selected?'#caffde':'#9cd5c0';ctx.fillRect(0,0,512,7);
      ctx.font='bold 20px sans-serif';ctx.fillText(`SCREEN ${String(number).padStart(2,'0')}`,22,43);
      ctx.fillStyle='#effcf5';ctx.font='bold 35px sans-serif';ctx.fillText(card.title.slice(0,52),22,135,468);
      ctx.font='19px sans-serif';ctx.fillStyle='#bbdecf';let address=card.address;try{const url=new URL(address);address=url.hostname||url.protocol+url.pathname;}catch{}ctx.fillText(address.slice(0,60),22,181,468);
      ctx.fillStyle=card.selected?'#caffde':'#88b7a4';ctx.font='bold 17px sans-serif';ctx.fillText(card.selected?'SELECTED — RELOADS':'SLEEPING — RELOADS',22,248);
    }
    const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;return texture;
  }

  setCards(cards: readonly SpatialTabCard[], offset: number): void {
    if(this.disposed)return;
    const key=JSON.stringify([offset,cards]);if(this.lastKey===key)return;this.lastKey=key;
    this.clearWorld();
    const flooring=new THREE.MeshLambertMaterial({color:0x193830});
    const wall=new THREE.MeshLambertMaterial({color:0x29463d});
    const trim=new THREE.MeshLambertMaterial({color:0x548571});
    const casing=new THREE.MeshLambertMaterial({color:0x20362d});
    this.box(14,.18,14,0,-.1,0,flooring);this.box(14,6,.24,0,3,-3.5,wall);
    this.box(.22,6,10,-7,3,1.5,wall);this.box(.22,6,10,7,3,1.5,wall);
    for(let i=-6;i<=6;i+=2)this.box(.035,.015,13,i,.015,0,trim);
    for(let z=-4;z<=6;z+=2)this.box(13.8,.015,.035,0,.017,z,trim);
    this.box(13,.12,.12,0,5.2,-3.30,trim);
    const diffuseLight = new THREE.MeshBasicMaterial({color:0x98d6b6});
    this.box(10.6,.07,.10,0,5.13,-3.16,diffuseLight);
    this.box(10.8,.25,.8,0,1.08,-2.6,casing);
    for(const x of [-4.9,4.9]) { this.box(.15,1.05,.65,x,.56,-2.6,trim); this.box(.19,4.5,.18,x,2.75,-3.25,trim); }
    this.box(2.9,.10,1.0,0,.025,2.3,casing);
    cards.forEach((card,index)=>{
      const {x,y,z}=galleryScreenPosition(index);
      this.box(2.48,1.40,.22,x,y,z-.04,card.selected?trim:casing);
      const texture=this.screenTexture(card,offset+index+1);
      const mesh=new THREE.Mesh(new THREE.PlaneGeometry(2.28,1.22),new THREE.MeshBasicMaterial({map:texture,toneMapped:false}));
      mesh.position.set(x,y,z+.09);mesh.userData.tabId=card.id;this.world.add(mesh);this.screens.push(mesh);
      this.box(2.5,.10,.50,x,y-.77,z+.1,trim);
    });
    this.draw();
  }

  turn(delta:number):void { this.angle=Math.max(-0.46,Math.min(.46,this.angle+delta));this.draw(); }
  center():void { this.angle=0;this.draw(); }
  private draw():void {
    if(this.disposed)return;
    const width=this.host.clientWidth,height=this.host.clientHeight;if(width<1||height<1)return;
    this.camera.aspect=width/height;
    const distance=Math.max(7.8,10.9/(2*Math.tan(44*Math.PI/360)*Math.max(.55,this.camera.aspect)));
    this.camera.position.set(Math.sin(this.angle)*distance,4.3,Math.cos(this.angle)*distance-2.9);
    this.camera.lookAt(0,2.7,-2.9);this.camera.updateProjectionMatrix();
    if(width!==this.lastWidth || height!==this.lastHeight){this.renderer.setSize(width,height,false);this.lastWidth=width;this.lastHeight=height;}
    this.renderer.render(this.scene,this.camera);
  }
  dispose():void {
    if(this.disposed)return;this.disposed=true;
    this.resize.disconnect();this.canvas.removeEventListener('pointerup',this.onPointer);this.canvas.removeEventListener('webglcontextlost',this.onLost);
    this.clearWorld();this.renderer.dispose();this.renderer.forceContextLoss();this.canvas.remove();
  }
}
