import * as THREE from 'three';

export type ElementalBurstStyle =
  | 'jade_qi'
  | 'azure_thunder'
  | 'flame_lotus'
  | 'nether_soul'
  | 'frost_gale';

export interface QiAuraBandWeights {
  spine: number; // 0..1
  wisps: number; // 0..1
  runes: number; // 0..1
}

export interface ElementalBurstSpawnParams {
  x: number;
  y: number;
  z: number;
  style: ElementalBurstStyle;
  radius?: number;
  durationSec?: number;
  heading?: number;
  directionalCone?: boolean;
  primaryColorHex?: number;
  secondaryColorHex?: number;
  intensity?: number;
  sizeMult?: number;
  petalCount?: number;
  twistMult?: number;
}

export interface QiAuraUpdateParams {
  dt: number;
  timeSec: number;
  trailAnchors: readonly THREE.Vector3[];
  trailCount: number;
  primaryColorHex: number;
  secondaryColorHex: number;
  humanBlend: number; // 0 = serpent, 1 = human
  density: number; // 0..1
  boostAmount: number; // 0..1.5
  castSurge: number; // 0..1.5
  auraScale?: number;
  opacity?: number;
  speedMult?: number;
  sizeMult?: number;
  bandWeights?: QiAuraBandWeights;
}

const MAX_TRAIL_ANCHORS = 8;

const ELEMENT_MODE_INDEX: Record<ElementalBurstStyle, number> = {
  jade_qi: 0,
  azure_thunder: 1,
  flame_lotus: 2,
  nether_soul: 3,
  frost_gale: 4,
};

const DEFAULT_ELEMENT_PALETTES: Record<ElementalBurstStyle, { primary: number; secondary: number }> = {
  jade_qi: { primary: 0x3de095, secondary: 0xf2c14e },
  azure_thunder: { primary: 0x38e8ff, secondary: 0xe0f7ff },
  flame_lotus: { primary: 0xff6b35, secondary: 0xffd24d },
  nether_soul: { primary: 0xe11d48, secondary: 0xc084fc },
  frost_gale: { primary: 0x7dd3fc, secondary: 0x38f2d8 },
};

export function resolveElementalBurstPalette(
  style: ElementalBurstStyle,
  overridePrimaryHex?: number,
  overrideSecondaryHex?: number,
): { primaryHex: number; secondaryHex: number; modeIndex: number } {
  const defaults = DEFAULT_ELEMENT_PALETTES[style];
  return {
    primaryHex: overridePrimaryHex ?? defaults.primary,
    secondaryHex: overrideSecondaryHex ?? defaults.secondary,
    modeIndex: ELEMENT_MODE_INDEX[style],
  };
}

export function resolveMagicTierElementStyle(
  level: number,
  kind: 'primary' | 'cannon' | 'shockwave' | 'dash' | 'lotus' | 'impact',
): ElementalBurstStyle {
  if (kind === 'lotus') return 'flame_lotus';
  if (kind === 'cannon') return level >= 10 ? 'flame_lotus' : 'jade_qi';
  if (kind === 'shockwave') {
    if (level >= 10) return 'flame_lotus';
    if (level >= 4) return 'azure_thunder';
    return 'jade_qi';
  }
  if (kind === 'dash') {
    if (level >= 9) return 'flame_lotus';
    if (level >= 5) return 'azure_thunder';
    return 'jade_qi';
  }
  if (level >= 10) return 'flame_lotus';
  if (level >= 6) return 'frost_gale';
  if (level >= 4) return 'azure_thunder';
  return 'jade_qi';
}

function createMulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

const QI_AURA_VERTEX_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uPixelRatio;
  uniform vec3 uTrailPoints[8];
  uniform float uTrailCount;
  uniform float uHumanBlend;
  uniform float uDensity;
  uniform float uBoost;
  uniform float uCastSurge;
  uniform float uAuraScale;
  uniform float uOpacity;
  uniform float uSpeedMult;
  uniform float uSizeMult;
  uniform vec3 uBandWeights;
  uniform vec3 uPrimaryColor;
  uniform vec3 uSecondaryColor;

  attribute vec4 aSeeds; // x: band (0=spine/helix, 1=rising wisp, 2=rune ring), y: phase, z: densityGate, w: sizeSeed

  varying vec3 vColor;
  varying float vAlpha;
  varying float vBand;
  varying float vPhase;

  vec3 sampleSpine(float tNorm) {
    float maxIdx = max(0.0, uTrailCount - 1.0);
    float fIdx = clamp(tNorm, 0.0, 1.0) * maxIdx;
    int i0 = int(floor(fIdx));
    float frac = fIdx - float(i0);
    vec3 p0 = uTrailPoints[0];
    vec3 p1 = uTrailPoints[0];
    for (int i = 0; i < 8; i++) {
      if (i == i0) p0 = uTrailPoints[i];
      if (i == i0 + 1) p1 = uTrailPoints[i];
    }
    if (i0 >= 7) p1 = p0;
    return mix(p0, p1, frac);
  }

  void main() {
    float band = aSeeds.x;
    float phase = aSeeds.y;
    float gate = aSeeds.z;
    float sizeSeed = aSeeds.w;

    float bandWeight = band < 0.5
      ? uBandWeights.x
      : (band < 1.5 ? uBandWeights.y : uBandWeights.z);

    if (gate > uDensity || uOpacity <= 0.01 || bandWeight <= 0.02) {
      vAlpha = 0.0;
      vColor = vec3(0.0);
      vBand = band;
      vPhase = 0.0;
      gl_PointSize = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float simTime = uTime * max(0.2, uSpeedMult);
    float swirlSpeed = 2.1 + uBoost * 2.2 + uCastSurge * 2.8;
    vec3 anchorHead = uTrailPoints[0];
    vec3 worldPos = anchorHead;
    float alpha = 1.0;

    if (band < 0.5) {
      // Band 0: Coiled serpent spine ribbon -> Ascending humanoid double-helix Qi column
      float tSpine = fract(phase * 1.37 + simTime * (0.22 + uBoost * 0.25));
      vec3 serpentAnchor = sampleSpine(tSpine);
      float theta = phase * 6.283185 + simTime * swirlSpeed + tSpine * 9.0;
      float serpRad = (0.48 + 0.34 * sin(tSpine * 3.14159)) * uAuraScale * (1.0 + uCastSurge * 0.45);
      vec3 serpentPos = serpentAnchor + vec3(
        cos(theta) * serpRad,
        0.28 + sin(theta * 1.5 + tSpine * 6.0) * 0.26 * uAuraScale + uCastSurge * 0.35,
        sin(theta) * serpRad
      );

      float helixArm = mod(floor(phase * 16.0), 2.0) * 3.14159;
      float hFrac = fract(phase * 2.71 + simTime * (0.34 + uBoost * 0.32));
      float hTheta = hFrac * 8.2 + simTime * swirlSpeed + helixArm;
      float hRad = (0.62 + (1.0 - hFrac) * 0.52 + uCastSurge * 0.48) * uAuraScale;
      vec3 humanPos = anchorHead + vec3(
        cos(hTheta) * hRad,
        0.18 + hFrac * (2.55 + uCastSurge * 0.65) * uAuraScale,
        sin(hTheta) * hRad
      );

      worldPos = mix(serpentPos, humanPos, uHumanBlend);
      alpha = sin(clamp(mix(tSpine, hFrac, uHumanBlend), 0.0, 1.0) * 3.14159);
      alpha = 0.32 + alpha * 0.68;
    } else if (band < 1.5) {
      // Band 1: Buoyant Qi flame wisps rising around torso / head
      float lifeFrac = fract(phase * 3.13 + simTime * (0.55 + uBoost * 0.42 + uCastSurge * 0.55));
      float ang = phase * 6.283185 + simTime * (1.35 + uBoost * 1.4) + lifeFrac * 2.6;
      float rad = (0.46 + lifeFrac * 0.78 + uCastSurge * 0.45) * uAuraScale * mix(1.0, 0.88, uHumanBlend);
      float riseH = mix(1.55, 2.85, uHumanBlend) * uAuraScale;
      worldPos = anchorHead + vec3(
        cos(ang) * rad,
        0.12 + lifeFrac * riseH,
        sin(ang) * rad
      );
      alpha = smoothstep(0.0, 0.16, lifeFrac) * pow(1.0 - lifeFrac, 1.15);
    } else {
      // Band 2: Orbiting ground rune motes & shoulder halo sparks
      float ang = phase * 6.283185 + simTime * (1.5 + uBoost * 1.8) * (mod(floor(phase * 10.0), 2.0) == 0.0 ? 1.0 : -1.0);
      float ringLayer = step(0.55, fract(phase * 7.3));
      float rad = mix(1.18, 0.72, ringLayer) * uAuraScale * (1.0 + uCastSurge * 0.35);
      float baseH = mix(0.18, mix(0.85, 1.82, uHumanBlend), ringLayer) * uAuraScale;
      worldPos = anchorHead + vec3(
        cos(ang) * rad,
        baseH + sin(simTime * 3.8 + phase * 18.0) * 0.16,
        sin(ang) * rad
      );
      alpha = 0.62 + 0.38 * sin(simTime * 5.2 + phase * 24.0);
    }

    vec4 mvPos = modelViewMatrix * vec4(worldPos, 1.0);
    float dist = max(0.8, -mvPos.z);

    // Comfort fade very close to camera so FPV never blinds player
    float camFade = smoothstep(0.85, 2.15, dist);
    float energyGlow = 1.0 + uBoost * 0.38 + uCastSurge * 0.55;

    vColor = mix(uPrimaryColor, uSecondaryColor, fract(phase * 5.17 + simTime * 0.12));
    vColor = mix(vColor, vec3(1.0, 0.98, 0.9), min(0.45, uCastSurge * 0.35));
    vAlpha = clamp(alpha * uOpacity * bandWeight * camFade * energyGlow, 0.0, 1.0);
    vBand = band;
    vPhase = simTime * 4.5 + phase * 14.0;

    float basePx = mix(14.0, 26.0, sizeSeed) * uSizeMult * (0.88 + uBoost * 0.25 + uCastSurge * 0.42);
    gl_PointSize = clamp(basePx * uPixelRatio * (18.0 / dist), 1.5, 58.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const QI_AURA_FRAGMENT_SHADER = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  varying float vBand;
  varying float vPhase;

  void main() {
    if (vAlpha <= 0.015) discard;
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;

    float shape = 0.0;
    float core = 0.0;

    if (vBand > 1.5) {
      // Rotating diamond rune spark
      float c = cos(vPhase);
      float s = sin(vPhase);
      vec2 rp = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
      float d = abs(rp.x) * 1.15 + abs(rp.y) * 0.85;
      float flare = exp(-abs(rp.x) * 6.5) * exp(-r * 1.9) + exp(-abs(rp.y) * 6.5) * exp(-r * 1.9);
      shape = clamp((1.0 - smoothstep(0.35, 0.95, d)) + flare * 0.48, 0.0, 1.0);
      core = 1.0 - smoothstep(0.0, 0.38, r);
    } else {
      // Soft luminous Qi wisp orb
      shape = pow(max(0.0, 1.0 - r), 1.9);
      core = 1.0 - smoothstep(0.0, 0.42, r);
    }

    float finalAlpha = shape * vAlpha;
    if (finalAlpha <= 0.015) discard;
    vec3 col = mix(vColor, vec3(1.0, 0.99, 0.94), core * 0.58);
    gl_FragColor = vec4(col * (1.05 + core * 0.5), finalAlpha);
  }
`;

export class QiAuraParticleSystem {
  public readonly points: THREE.Points;
  public readonly geometry: THREE.BufferGeometry;
  public readonly material: THREE.ShaderMaterial;
  private readonly trailUniformArray: THREE.Vector3[];

  constructor(particleCount = 160, pixelRatio = 1, seed = 4099) {
    this.trailUniformArray = Array.from(
      { length: MAX_TRAIL_ANCHORS },
      () => new THREE.Vector3(),
    );

    const rand = createMulberry32(seed);
    const positions = new Float32Array(particleCount * 3);
    const seeds = new Float32Array(particleCount * 4);

    for (let i = 0; i < particleCount; i += 1) {
      const frac = i / Math.max(1, particleCount);
      const band = frac < 0.46 ? 0 : frac < 0.82 ? 1 : 2;
      seeds[i * 4] = band;
      seeds[i * 4 + 1] = rand();
      seeds[i * 4 + 2] = (i % 20) / 20 + rand() * 0.04; // distributed evenly across 0..1 density gate
      seeds[i * 4 + 3] = rand();
    }

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.geometry.setAttribute('aSeeds', new THREE.BufferAttribute(seeds, 4));

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: Math.max(0.1, Math.min(2, pixelRatio)) },
        uTrailPoints: { value: this.trailUniformArray },
        uTrailCount: { value: 1 },
        uHumanBlend: { value: 0 },
        uDensity: { value: 0.5 },
        uBoost: { value: 0 },
        uCastSurge: { value: 0 },
        uAuraScale: { value: 1 },
        uOpacity: { value: 0.92 },
        uSpeedMult: { value: 1 },
        uSizeMult: { value: 1 },
        uBandWeights: { value: new THREE.Vector3(1, 1, 1) },
        uPrimaryColor: { value: new THREE.Color(0x3de095) },
        uSecondaryColor: { value: new THREE.Color(0xf2c14e) },
      },
      vertexShader: QI_AURA_VERTEX_SHADER,
      fragmentShader: QI_AURA_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });

    this.points = new THREE.Points(this.geometry, this.material);
    this.points.name = 'avatarQiAuraParticles';
    this.points.frustumCulled = false;
    this.points.renderOrder = 4;
  }

  public setPixelRatio(pixelRatio: number): void {
    this.material.uniforms.uPixelRatio.value = Math.max(0.1, Math.min(2, pixelRatio));
  }

  public update(params: QiAuraUpdateParams): void {
    const count = Math.max(1, Math.min(MAX_TRAIL_ANCHORS, params.trailCount));
    for (let i = 0; i < MAX_TRAIL_ANCHORS; i += 1) {
      const src = params.trailAnchors[Math.min(i, count - 1)] ?? params.trailAnchors[0];
      if (src) {
        this.trailUniformArray[i].copy(src);
      }
    }

    const u = this.material.uniforms;
    u.uTime.value = params.timeSec;
    u.uTrailCount.value = count;
    u.uHumanBlend.value = Math.max(0, Math.min(1, params.humanBlend));
    u.uDensity.value = Math.max(0.15, Math.min(1, params.density));
    u.uBoost.value = Math.max(0, Math.min(1.5, params.boostAmount));
    u.uCastSurge.value = Math.max(0, Math.min(1.5, params.castSurge));
    u.uAuraScale.value = params.auraScale ?? 1.0;
    u.uOpacity.value = params.opacity ?? 0.92;
    u.uSpeedMult.value = Math.max(0.2, Math.min(3.0, params.speedMult ?? 1.0));
    u.uSizeMult.value = Math.max(0.4, Math.min(2.5, params.sizeMult ?? 1.0));
    const bw = params.bandWeights;
    (u.uBandWeights.value as THREE.Vector3).set(
      bw ? Math.max(0, Math.min(1, bw.spine)) : 1,
      bw ? Math.max(0, Math.min(1, bw.wisps)) : 1,
      bw ? Math.max(0, Math.min(1, bw.runes)) : 1,
    );
    (u.uPrimaryColor.value as THREE.Color).setHex(params.primaryColorHex);
    (u.uSecondaryColor.value as THREE.Color).setHex(params.secondaryColorHex);
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

const BURST_VERTEX_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uDuration;
  uniform float uPixelRatio;
  uniform float uRadius;
  uniform float uElementMode; // 0=jade_qi, 1=azure_thunder, 2=flame_lotus, 3=nether_soul, 4=frost_gale
  uniform float uSizeMult;
  uniform float uPetalCount;
  uniform float uTwistMult;

  attribute vec4 aKinematics; // x: dirX, y: dirY, z: dirZ, w: speed
  attribute vec4 aMeta;       // x: delay, y: lifeFrac, z: baseSize, w: role (0=core spark, 1=ring/petal, 2=rising ember)
  attribute vec3 aColor;

  varying vec3 vColor;
  varying float vAlpha;
  varying float vRole;
  varying float vMode;
  varying float vPhase;

  void main() {
    float delay = aMeta.x;
    float life = max(0.08, uDuration * aMeta.y);
    float age = uTime - delay;

    if (age <= 0.0 || age >= life) {
      vAlpha = 0.0;
      vColor = vec3(0.0);
      vRole = 0.0;
      vMode = uElementMode;
      vPhase = 0.0;
      gl_PointSize = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float u = clamp(age / life, 0.0, 1.0);
    float easeOut = 1.0 - pow(1.0 - u, 2.5);
    vec3 dir = aKinematics.xyz;
    float spd = aKinematics.w * uRadius;
    float role = aMeta.w;
    vec3 pos = vec3(0.0);

    if (uElementMode > 1.5 && uElementMode < 2.5 && role > 0.5 && role < 1.5) {
      // Flame Lotus: customizable N-petal blooming mandala flower curve
      float baseAng = atan(dir.z, dir.x);
      float petalShape = 0.65 + 0.42 * cos(max(3.0, uPetalCount) * baseAng);
      float radial = spd * easeOut * petalShape;
      float swirl = baseAng + u * 0.55 * uTwistMult;
      pos = vec3(cos(swirl) * radial, 0.22 + sin(u * 3.14159) * 1.45 + dir.y * u * 1.1, sin(swirl) * radial);
    } else if (uElementMode > 0.5 && uElementMode < 1.5 && role > 0.5 && role < 1.5) {
      // Azure Thunder: jagged electric arc snap
      float snap = floor(age * 28.0);
      float zig = sin(snap * 12.7 + dir.x * 19.0) * 0.35 * (1.0 - u) * max(0.3, uTwistMult);
      vec3 perp = normalize(vec3(-dir.z, 0.2, dir.x) + vec3(0.001));
      pos = dir * (spd * easeOut) + perp * zig * uRadius * 0.25;
      pos.y += dir.y * easeOut * 1.8;
    } else if (uElementMode > 2.5 && uElementMode < 3.5) {
      // Nether Soul: spiraling vortex soul wisps
      float baseAng = atan(dir.z, dir.x);
      float twist = baseAng + u * 3.6 * uTwistMult * (mod(floor(aMeta.z * 10.0), 2.0) == 0.0 ? 1.0 : -1.0);
      float radial = spd * (role > 1.5 ? (0.35 + u * 0.75) : easeOut);
      pos = vec3(cos(twist) * radial, dir.y * spd * 0.45 * u + u * 1.9, sin(twist) * radial);
    } else if (uElementMode > 3.5) {
      // Frost Gale: swirling turquoise wind spiral & drifting snow crystals
      float baseAng = atan(dir.z, dir.x);
      float galeCurl = baseAng + u * 2.4 * uTwistMult;
      float radial = spd * easeOut * (role > 1.5 ? 0.68 : 1.05);
      pos = vec3(
        cos(galeCurl) * radial,
        dir.y * spd * 0.35 * u + sin(u * 4.5 + aMeta.z) * 0.45 + (role > 1.5 ? u * 2.1 : 0.2),
        sin(galeCurl) * radial
      );
    } else {
      // Jade Qi / Core Sparks: explosive drag-tapered burst
      float dragTravel = (1.0 - exp(-3.4 * age)) / 3.4;
      pos = dir * (spd * 1.9 * dragTravel);
      pos.y += (role > 1.5 ? age * 3.6 : -0.6 * age * age);
    }

    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    float dist = max(1.0, -mvPos.z);

    float env = (u < 0.1 ? (u / 0.1) : pow(1.0 - (u - 0.1) / 0.9, 1.3));
    vColor = aColor;
    vAlpha = clamp(env, 0.0, 1.0);
    vRole = role;
    vMode = uElementMode;
    vPhase = age * 9.0 + aMeta.z;

    float sizePulse = 0.55 + 0.65 * env;
    gl_PointSize = clamp(aMeta.z * uSizeMult * sizePulse * uPixelRatio * (220.0 / dist), 1.5, 92.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const BURST_FRAGMENT_SHADER = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  varying float vRole;
  varying float vMode;
  varying float vPhase;

  void main() {
    if (vAlpha <= 0.015) discard;
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;

    float shape = 0.0;
    float core = 0.0;

    if (vMode > 0.5 && vMode < 1.5) {
      // Electric star-crackling spark
      float rays = exp(-abs(p.x) * 8.5) * exp(-r * 1.8) + exp(-abs(p.y) * 8.5) * exp(-r * 1.8);
      shape = clamp(pow(1.0 - r, 2.2) + rays * 0.75, 0.0, 1.0);
      core = 1.0 - smoothstep(0.0, 0.35, r);
    } else if (vMode > 1.5 && vMode < 2.5) {
      // Rotating diamond flame petal / ember
      float c = cos(vPhase);
      float s = sin(vPhase);
      vec2 rp = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
      float diamond = abs(rp.x) * 1.2 + abs(rp.y) * 0.75;
      shape = max(pow(1.0 - r, 2.0), 1.0 - smoothstep(0.35, 0.95, diamond));
      core = 1.0 - smoothstep(0.0, 0.42, r);
    } else {
      // Crisp plasma orb / crystal shard
      shape = pow(1.0 - r, 1.75);
      core = 1.0 - smoothstep(0.0, 0.4, r);
    }

    float finalAlpha = shape * vAlpha;
    if (finalAlpha <= 0.015) discard;
    vec3 col = mix(vColor, vec3(1.0, 0.98, 0.92), core * 0.65);
    gl_FragColor = vec4(col * (1.1 + core * 0.65), finalAlpha);
  }
`;

interface BurstSlot {
  active: boolean;
  age: number;
  duration: number;
  points: THREE.Points;
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  kinematics: Float32Array;
  meta: Float32Array;
  colors: Float32Array;
}

export class ElementalSpellBurstSystem {
  public readonly group: THREE.Group;
  public readonly slots: BurstSlot[];
  private readonly particlesPerBurst: number;
  private pixelRatio: number;
  private nextSpawnSeq = 1;

  constructor(pixelRatio = 1, poolSize = 10, particlesPerBurst = 144) {
    this.group = new THREE.Group();
    this.group.name = 'elementalSpellBurstGroup';
    this.pixelRatio = Math.max(0.1, Math.min(2, pixelRatio));
    this.particlesPerBurst = particlesPerBurst;
    this.slots = [];

    for (let s = 0; s < poolSize; s += 1) {
      const positions = new Float32Array(particlesPerBurst * 3);
      const kinematics = new Float32Array(particlesPerBurst * 4);
      const meta = new Float32Array(particlesPerBurst * 4);
      const colors = new Float32Array(particlesPerBurst * 3);

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('aKinematics', new THREE.BufferAttribute(kinematics, 4));
      geometry.setAttribute('aMeta', new THREE.BufferAttribute(meta, 4));
      geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));

      const material = new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uDuration: { value: 0.7 },
          uPixelRatio: { value: this.pixelRatio },
          uRadius: { value: 4 },
          uElementMode: { value: 0 },
          uSizeMult: { value: 1 },
          uPetalCount: { value: 8 },
          uTwistMult: { value: 1 },
        },
        vertexShader: BURST_VERTEX_SHADER,
        fragmentShader: BURST_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      });

      const points = new THREE.Points(geometry, material);
      points.frustumCulled = false;
      points.visible = false;
      points.renderOrder = 6;
      this.group.add(points);

      this.slots.push({
        active: false,
        age: 0,
        duration: 0.7,
        points,
        geometry,
        material,
        kinematics,
        meta,
        colors,
      });
    }
  }

  public setPixelRatio(pixelRatio: number): void {
    this.pixelRatio = Math.max(0.1, Math.min(2, pixelRatio));
    for (const slot of this.slots) {
      slot.material.uniforms.uPixelRatio.value = this.pixelRatio;
    }
  }

  public spawn(params: ElementalBurstSpawnParams): void {
    // Pick first inactive slot, or recycle the oldest active slot
    let targetSlot = this.slots.find((s) => !s.active);
    if (!targetSlot) {
      targetSlot = this.slots.reduce((oldest, cur) => (cur.age > oldest.age ? cur : oldest), this.slots[0]);
    }

    const palette = resolveElementalBurstPalette(
      params.style,
      params.primaryColorHex,
      params.secondaryColorHex,
    );
    const colA = new THREE.Color(palette.primaryHex);
    const colB = new THREE.Color(palette.secondaryHex);
    const colMix = new THREE.Color();

    const duration = Math.max(0.28, params.durationSec ?? 0.68);
    const radius = Math.max(1.2, params.radius ?? 4.2);
    const intensity = Math.max(0.5, Math.min(2.0, params.intensity ?? 1.0));
    const heading = params.heading ?? 0;
    const coneMode = Boolean(params.directionalCone);

    const rand = createMulberry32(9001 + this.nextSpawnSeq++ * 7919);
    const n = this.particlesPerBurst;

    for (let i = 0; i < n; i += 1) {
      const role = i < n * 0.42 ? 0 : i < n * 0.78 ? 1 : 2;
      let dirX = 0;
      let dirY = 0;
      let dirZ = 0;

      if (coneMode) {
        const spread = (rand() - 0.5) * 0.92;
        const ang = heading + spread;
        const elev = (rand() - 0.35) * 0.55;
        dirX = Math.sin(ang) * Math.cos(elev);
        dirY = Math.sin(elev) + 0.12;
        dirZ = Math.cos(ang) * Math.cos(elev);
      } else if (role === 1) {
        // Horizontal elemental ring / mandala petal distribution
        const ang = (i / Math.max(1, Math.floor(n * 0.36))) * Math.PI * 2 + (rand() - 0.5) * 0.16;
        dirX = Math.cos(ang);
        dirY = (rand() - 0.2) * 0.4;
        dirZ = Math.sin(ang);
      } else {
        // Spherical burst / buoyant embers
        const theta = rand() * Math.PI * 2;
        const phi = Math.acos(2 * rand() - 1);
        dirX = Math.sin(phi) * Math.cos(theta);
        dirY = Math.abs(Math.cos(phi)) * (role === 2 ? 1.15 : 0.75) + 0.1;
        dirZ = Math.sin(phi) * Math.sin(theta);
      }

      const len = Math.hypot(dirX, dirY, dirZ) || 1;
      const kIdx = i * 4;
      targetSlot.kinematics[kIdx] = dirX / len;
      targetSlot.kinematics[kIdx + 1] = dirY / len;
      targetSlot.kinematics[kIdx + 2] = dirZ / len;
      targetSlot.kinematics[kIdx + 3] = (0.52 + rand() * 0.65) * intensity;

      targetSlot.meta[kIdx] = role === 2 ? rand() * 0.12 : rand() * 0.05;
      targetSlot.meta[kIdx + 1] = 0.62 + rand() * 0.38;
      targetSlot.meta[kIdx + 2] = (14 + rand() * 18) * (role === 1 ? 1.15 : 0.95);
      targetSlot.meta[kIdx + 3] = role;

      colMix.copy(colA).lerp(colB, rand());
      const cIdx = i * 3;
      targetSlot.colors[cIdx] = colMix.r;
      targetSlot.colors[cIdx + 1] = colMix.g;
      targetSlot.colors[cIdx + 2] = colMix.b;
    }

    (targetSlot.geometry.attributes.aKinematics as THREE.BufferAttribute).needsUpdate = true;
    (targetSlot.geometry.attributes.aMeta as THREE.BufferAttribute).needsUpdate = true;
    (targetSlot.geometry.attributes.aColor as THREE.BufferAttribute).needsUpdate = true;

    targetSlot.active = true;
    targetSlot.age = 0;
    targetSlot.duration = duration;
    targetSlot.points.position.set(params.x, params.y, params.z);
    targetSlot.points.visible = true;

    const u = targetSlot.material.uniforms;
    u.uTime.value = 0;
    u.uDuration.value = duration;
    u.uRadius.value = radius;
    u.uElementMode.value = palette.modeIndex;
    u.uSizeMult.value = Math.max(0.4, Math.min(2.5, params.sizeMult ?? 1.0));
    u.uPetalCount.value = Math.max(3, Math.min(14, params.petalCount ?? 8));
    u.uTwistMult.value = Math.max(0, Math.min(2.5, params.twistMult ?? 1.0));
  }

  public update(dt: number): void {
    const safeDt = Math.max(0, Math.min(0.1, dt));
    for (const slot of this.slots) {
      if (!slot.active) continue;
      slot.age += safeDt;
      if (slot.age >= slot.duration + 0.12) {
        slot.active = false;
        slot.points.visible = false;
        continue;
      }
      slot.material.uniforms.uTime.value = slot.age;
    }
  }

  /** Recycle active effects without reallocating the GPU pool between rounds. */
  public clear(): void {
    for (const slot of this.slots) {
      slot.active = false;
      slot.age = 0;
      slot.points.visible = false;
      slot.material.uniforms.uTime.value = 0;
    }
  }

  public dispose(): void {
    for (const slot of this.slots) {
      slot.geometry.dispose();
      slot.material.dispose();
    }
  }
}
