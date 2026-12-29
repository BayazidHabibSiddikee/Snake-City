import { ARENA_MAPS, arenaTerrainHeightAt } from './arenaMaps.ts';
import {
  ARENA_FACTIONS,
  MAX_ARENA_PLAYERS,
  type ArenaFactionId,
  type ArenaFighterState,
  type ArenaInputFrame,
  type ArenaMapId,
  type ArenaMatchMode,
  type ArenaMatchState,
  type ArenaQueueType,
  type SkillSlotIndex,
} from './arenaTypes.ts';

export interface ArenaMatchParticipantInput {
  id: string;
  name: string;
  faction: ArenaFactionId;
  elo?: number;
}

export interface CreateArenaMatchOptions {
  startImmediately?: boolean;
  matchMode?: ArenaMatchMode;
  queueType?: ArenaQueueType;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function wrapAngleDiff(target: number, current: number): number {
  return ((target - current + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
}

export function isHostileFighter(
  match: Pick<ArenaMatchState, 'matchMode'>,
  a: Pick<ArenaFighterState, 'slot' | 'faction'>,
  b: Pick<ArenaFighterState, 'slot' | 'faction'>,
): boolean {
  if (a.slot === b.slot) return false;
  if (match.matchMode === 'faction') {
    return a.faction !== b.faction;
  }
  return true;
}

export function createInitialFighterState(
  slot: number,
  id: string,
  name: string,
  faction: ArenaFactionId,
  mapId: ArenaMapId,
  elo?: number,
): ArenaFighterState {
  const map = ARENA_MAPS[mapId];
  const profile = ARENA_FACTIONS[faction];
  const spawn = map.spawnPoints[slot % map.spawnPoints.length];
  return {
    slot,
    id,
    name: name.trim().slice(0, 24) || `Duelist ${slot + 1}`,
    faction,
    ...(typeof elo === 'number' && Number.isFinite(elo) ? { elo: Math.round(elo) } : {}),
    x: spawn.x,
    y: arenaTerrainHeightAt(mapId, spawn.x, spawn.z),
    z: spawn.z,
    vx: 0,
    vz: 0,
    heading: spawn.heading,
    hp: profile.maxHp,
    maxHp: profile.maxHp,
    resource: profile.maxResource,
    maxResource: profile.maxResource,
    cooldowns: [0, 0, 0, 0],
    guardCooldown: 0,
    guardActiveTimer: 0,
    parryWindowTimer: 0,
    rootTimer: 0,
    slowTimer: 0,
    stealthTimer: 0,
    burnTimer: 0,
    burnAttackerSlot: null,
    invulnTimer: 0,
    hitFlashTimer: 0,
    attackAnimTimer: 0,
    lastSkillId: null,
    damageDealt: 0,
    kills: 0,
    alive: true,
  };
}

export function createArenaMatchState(
  mapId: ArenaMapId,
  participantsOrP0: readonly ArenaMatchParticipantInput[] | ArenaMatchParticipantInput,
  p1OrOptions?: ArenaMatchParticipantInput | boolean | CreateArenaMatchOptions,
  legacyStartImmediately = false,
): ArenaMatchState {
  let participants: ArenaMatchParticipantInput[];
  let startImmediately = false;
  let requestedMode: ArenaMatchMode = 'ffa';
  let queueType: ArenaQueueType = 'casual';

  if (Array.isArray(participantsOrP0)) {
    participants = participantsOrP0.slice(0, MAX_ARENA_PLAYERS);
    if (typeof p1OrOptions === 'boolean') {
      startImmediately = p1OrOptions;
    } else if (p1OrOptions && typeof p1OrOptions === 'object') {
      const opts = p1OrOptions as CreateArenaMatchOptions;
      if ('startImmediately' in opts) startImmediately = Boolean(opts.startImmediately);
      if (opts.matchMode === 'faction') requestedMode = 'faction';
      if (opts.queueType === 'ranked') queueType = 'ranked';
    }
  } else {
    const p0 = participantsOrP0 as ArenaMatchParticipantInput;
    const p1 = p1OrOptions as ArenaMatchParticipantInput;
    participants = [p0, p1];
    startImmediately = legacyStartImmediately;
  }

  const hasHuman = participants.some((p) => p.faction === 'human');
  const hasSoul = participants.some((p) => p.faction === 'soul_hall');
  const effectiveMode: ArenaMatchMode =
    requestedMode === 'faction' && hasHuman && hasSoul ? 'faction' : 'ffa';

  const fighters = participants.map((p, idx) =>
    createInitialFighterState(idx, p.id, p.name, p.faction, mapId, p.elo),
  );

  return {
    mapId,
    matchMode: effectiveMode,
    queueType,
    phase: startImmediately ? 'fighting' : 'countdown',
    countdownSec: startImmediately ? 0 : 2.6,
    elapsedSec: 0,
    maxDurationSec: fighters.length > 2 ? 240 : 180,
    winnerSlot: null,
    winnerFaction: null,
    winReason: null,
    fighters,
    projectiles: [],
    vfxEvents: [],
    nextEntityId: 1,
    killFeed: [],
  };
}

function pushKillFeed(match: ArenaMatchState, msg: string): void {
  match.killFeed.unshift(msg);
  if (match.killFeed.length > 6) {
    match.killFeed.length = 6;
  }
}

function addVfx(
  match: ArenaMatchState,
  kind: ArenaMatchState['vfxEvents'][number]['kind'],
  x: number,
  y: number,
  z: number,
  radius: number,
  colorHex: number,
  ttl = 0.55,
): void {
  match.vfxEvents.push({
    id: match.nextEntityId++,
    kind,
    x,
    y,
    z,
    radius,
    colorHex,
    ttl,
    maxTtl: ttl,
  });
}

function applyFighterDamage(
  match: ArenaMatchState,
  attacker: ArenaFighterState | null,
  defender: ArenaFighterState,
  rawDamage: number,
  knockX = 0,
  knockZ = 0,
  knockForce = 0,
  sourceLabel = 'Attack',
): number {
  if (!defender.alive || defender.invulnTimer > 0) return 0;

  // Counter-parry reflection if defender is inside the crisp 0.3s parry window
  if (defender.parryWindowTimer > 0 && attacker) {
    defender.resource = Math.min(defender.maxResource, defender.resource + 20);
    defender.parryWindowTimer = 0;
    addVfx(match, 'parry_flash', defender.x, defender.y + 1.4, defender.z, 3.2, 0x38e8ff, 0.5);
    pushKillFeed(match, `${defender.name} parried ${attacker.name}'s ${sourceLabel}!`);
    if (defender.faction === 'human') {
      const counterDmg = 65;
      attacker.hp = Math.max(0, attacker.hp - counterDmg);
      attacker.hitFlashTimer = 0.25;
      defender.damageDealt += counterDmg;
      if (attacker.hp <= 0) {
        attacker.alive = false;
        defender.kills += 1;
        pushKillFeed(match, `${defender.name} vanquished ${attacker.name} with Counter-Parry!`);
      }
    } else {
      attacker.slowTimer = Math.max(attacker.slowTimer, 1.3);
    }
    return 0;
  }

  const guardMultiplier = defender.guardActiveTimer > 0 ? 0.4 : 1.0;
  const applied = Math.max(1, Math.round(rawDamage * guardMultiplier));
  defender.hp = Math.max(0, defender.hp - applied);
  defender.hitFlashTimer = 0.22;
  if (attacker) {
    attacker.damageDealt += applied;
  }

  if (knockForce > 0) {
    const len = Math.hypot(knockX, knockZ) || 1;
    defender.vx += (knockX / len) * knockForce;
    defender.vz += (knockZ / len) * knockForce;
  }

  addVfx(
    match,
    'hit_spark',
    defender.x,
    defender.y + 1.25,
    defender.z,
    1.8,
    defender.guardActiveTimer > 0 ? 0x67e8f9 : 0xf43f5e,
    0.32,
  );

  if (defender.hp <= 0) {
    defender.alive = false;
    if (attacker) attacker.kills += 1;
    pushKillFeed(
      match,
      attacker
        ? `${attacker.name} vanquished ${defender.name} with ${sourceLabel}!`
        : `${defender.name} succumbed to flames!`,
    );
  }
  return applied;
}

function executeSkillCast(
  match: ArenaMatchState,
  caster: ArenaFighterState,
  slot: SkillSlotIndex,
): void {
  if (!caster.alive) return;
  const profile = ARENA_FACTIONS[caster.faction];
  const skill = profile.skills[slot];
  if (caster.cooldowns[slot] > 0 || caster.resource < skill.cost) return;

  caster.cooldowns[slot] = skill.cooldownSec;
  caster.resource = Math.max(0, caster.resource - skill.cost);
  caster.attackAnimTimer = 0.32;
  caster.lastSkillId = skill.id;
  caster.stealthTimer = 0; // Attacking breaks phantom veil

  const dirX = Math.sin(caster.heading);
  const dirZ = Math.cos(caster.heading);
  const hostileTargets = match.fighters.filter(
    (t) => t.alive && isHostileFighter(match, caster, t),
  );

  switch (skill.id) {
    case 'cannon_volley': {
      match.projectiles.push({
        id: match.nextEntityId++,
        ownerSlot: caster.slot,
        kind: 'cannon',
        x: caster.x + dirX * 1.15,
        y: caster.y + 1.35,
        z: caster.z + dirZ * 1.15,
        vx: dirX * 42,
        vz: dirZ * 42,
        radius: 0.72,
        damage: skill.damage,
        ttl: 0.95,
        colorHex: 0xf2c14e,
        homingStrength: 0,
      });
      break;
    }

    case 'azure_shockwave': {
      caster.rootTimer = 0; // Breaks Soul Chains
      addVfx(match, 'shockwave', caster.x, caster.y + 0.35, caster.z, skill.range, 0x38e8ff, 0.55);
      for (const target of hostileTargets) {
        const dx = target.x - caster.x;
        const dz = target.z - caster.z;
        if (Math.hypot(dx, dz) <= skill.range + 0.8) {
          applyFighterDamage(match, caster, target, skill.damage, dx, dz, 19, skill.name);
        }
      }
      break;
    }

    case 'shadow_dash': {
      caster.invulnTimer = Math.max(caster.invulnTimer, 0.35);
      caster.vx = dirX * 32;
      caster.vz = dirZ * 32;
      addVfx(match, 'dash_slash', caster.x + dirX * 2.4, caster.y + 1.1, caster.z + dirZ * 2.4, 4.6, 0x3de095, 0.42);
      const midX = caster.x + dirX * 4.5;
      const midZ = caster.z + dirZ * 4.5;
      for (const target of hostileTargets) {
        const distToTarget = Math.hypot(target.x - caster.x, target.z - caster.z);
        if (Math.hypot(target.x - midX, target.z - midZ) <= 5.4 || distToTarget <= 5.2) {
          applyFighterDamage(match, caster, target, skill.damage, dirX, dirZ, 11, skill.name);
        }
      }
      break;
    }

    case 'flame_lotus': {
      match.projectiles.push({
        id: match.nextEntityId++,
        ownerSlot: caster.slot,
        kind: 'lotus',
        x: caster.x + dirX * 1.2,
        y: caster.y + 1.5,
        z: caster.z + dirZ * 1.2,
        vx: dirX * 25,
        vz: dirZ * 25,
        radius: 1.1,
        damage: skill.damage,
        ttl: 1.15,
        colorHex: 0xff6b35,
        homingStrength: 1.1,
      });
      break;
    }

    case 'wraith_bolt': {
      for (const offsetAngle of [-0.11, 0.11]) {
        const a = caster.heading + offsetAngle;
        match.projectiles.push({
          id: match.nextEntityId++,
          ownerSlot: caster.slot,
          kind: 'wraith',
          x: caster.x + Math.sin(a) * 1.1,
          y: caster.y + 1.45,
          z: caster.z + Math.cos(a) * 1.1,
          vx: Math.sin(a) * 33,
          vz: Math.cos(a) * 33,
          radius: 0.68,
          damage: Math.round(skill.damage * 0.5),
          ttl: 1.15,
          colorHex: 0xc084fc,
          homingStrength: 2.3,
        });
      }
      break;
    }

    case 'soul_chains': {
      match.projectiles.push({
        id: match.nextEntityId++,
        ownerSlot: caster.slot,
        kind: 'chain',
        x: caster.x + dirX * 1.1,
        y: caster.y + 1.35,
        z: caster.z + dirZ * 1.1,
        vx: dirX * 38,
        vz: dirZ * 38,
        radius: 1.05,
        damage: skill.damage,
        ttl: 0.68,
        colorHex: 0xe11d48,
        homingStrength: 0.9,
      });
      break;
    }

    case 'phantom_veil': {
      caster.stealthTimer = 0.85;
      caster.invulnTimer = Math.max(caster.invulnTimer, 0.25);
      caster.vx = dirX * 29;
      caster.vz = dirZ * 29;
      addVfx(match, 'dash_slash', caster.x, caster.y + 1.2, caster.z, 4.4, 0xa855f7, 0.5);
      const midX = caster.x + dirX * 4.0;
      const midZ = caster.z + dirZ * 4.0;
      for (const target of hostileTargets) {
        const distToTarget = Math.hypot(target.x - caster.x, target.z - caster.z);
        if (distToTarget <= 5.8 || Math.hypot(target.x - midX, target.z - midZ) <= 5.0) {
          applyFighterDamage(match, caster, target, skill.damage, dirX, dirZ, 9, skill.name);
        }
      }
      break;
    }

    case 'soul_harvest': {
      addVfx(match, 'soul_harvest', caster.x, caster.y + 0.45, caster.z, skill.range, 0xf43f5e, 0.72);
      let hits = 0;
      for (const target of hostileTargets) {
        const dx = target.x - caster.x;
        const dz = target.z - caster.z;
        if (Math.hypot(dx, dz) <= skill.range + 0.9) {
          const dealt = applyFighterDamage(match, caster, target, skill.damage, -dx, -dz, 6, skill.name);
          if (dealt > 0) hits += 1;
        }
      }
      if (hits > 0) {
        const healAmount = Math.min(165, 105 + (hits - 1) * 25);
        caster.hp = Math.min(caster.maxHp, caster.hp + healAmount);
      }
      break;
    }
  }
}

function resolveObstacleAndBounds(
  mapId: ArenaMapId,
  entity: { x: number; z: number; radius: number },
): void {
  const map = ARENA_MAPS[mapId];
  for (const obs of map.obstacles) {
    const dx = entity.x - obs.x;
    const dz = entity.z - obs.z;
    const dist = Math.hypot(dx, dz);
    const minDist = entity.radius + obs.radius;
    if (dist < minDist) {
      const nx = dist > 0.0001 ? dx / dist : 1;
      const nz = dist > 0.0001 ? dz / dist : 0;
      entity.x = obs.x + nx * minDist;
      entity.z = obs.z + nz * minDist;
    }
  }

  const radial = Math.hypot(entity.x, entity.z);
  const maxR = map.arenaRadius - entity.radius - 0.8;
  if (radial > maxR && radial > 0.001) {
    entity.x = (entity.x / radial) * maxR;
    entity.z = (entity.z / radial) * maxR;
  }
}

function findNearestHostileFighter(
  match: ArenaMatchState,
  x: number,
  z: number,
  caster: ArenaFighterState,
  ignoreStealthed: boolean,
  maxDist = Infinity,
): ArenaFighterState | null {
  let best: ArenaFighterState | null = null;
  let bestDist = maxDist;
  for (const f of match.fighters) {
    if (!f.alive || !isHostileFighter(match, caster, f)) continue;
    if (ignoreStealthed && f.stealthTimer > 0) continue;
    const d = Math.hypot(f.x - x, f.z - z);
    if (d < bestDist) {
      bestDist = d;
      best = f;
    }
  }
  return best;
}

const NEUTRAL_INPUT: ArenaInputFrame = {
  moveX: 0,
  moveZ: 0,
  aimHeading: 0,
  castSlot: null,
  guardPressed: false,
};

/**
 * Advances the 2-to-8-player Battle Arena simulation by `dt` seconds.
 * Pure & deterministic so server WebSocket rooms and offline practice share identical combat rules.
 */
export function stepArenaMatch(
  match: ArenaMatchState,
  dt: number,
  inputs: readonly ArenaInputFrame[],
  authoritativeCountdownRemainingSec?: number,
): void {
  const safeDt = clamp(dt, 0.001, 0.1);

  // Decay transient VFX even after match end
  for (let i = match.vfxEvents.length - 1; i >= 0; i -= 1) {
    match.vfxEvents[i].ttl -= safeDt;
    if (match.vfxEvents[i].ttl <= 0) {
      match.vfxEvents.splice(i, 1);
    }
  }

  if (match.phase === 'countdown') {
    // The online server supplies a monotonic deadline; local practice keeps its
    // elapsed simulation countdown. Only the countdown uses elapsed wall time.
    // A late server tick never advances combat physics or consumes a cast here.
    const supplied = authoritativeCountdownRemainingSec;
    match.countdownSec = typeof supplied === 'number' && Number.isFinite(supplied)
      ? clamp(supplied, 0, match.countdownSec)
      : Math.max(0, match.countdownSec - safeDt);
    for (const f of match.fighters) {
      f.y = arenaTerrainHeightAt(match.mapId, f.x, f.z);
    }
    if (match.countdownSec <= 0) {
      match.phase = 'fighting';
      pushKillFeed(match, `Battle commenced in ${ARENA_MAPS[match.mapId].name}!`);
    }
    return;
  }

  if (match.phase !== 'fighting') return;

  match.elapsedSec += safeDt;

  // Step all fighters
  const fighterCount = match.fighters.length;
  for (let i = 0; i < fighterCount; i += 1) {
    const f = match.fighters[i];
    const inp = inputs[i] ?? NEUTRAL_INPUT;
    const profile = ARENA_FACTIONS[f.faction];

    for (let s = 0; s < 4; s += 1) {
      if (f.cooldowns[s] > 0) f.cooldowns[s] = Math.max(0, f.cooldowns[s] - safeDt);
    }
    if (f.guardCooldown > 0) f.guardCooldown = Math.max(0, f.guardCooldown - safeDt);
    if (f.guardActiveTimer > 0) f.guardActiveTimer = Math.max(0, f.guardActiveTimer - safeDt);
    if (f.parryWindowTimer > 0) f.parryWindowTimer = Math.max(0, f.parryWindowTimer - safeDt);
    if (f.rootTimer > 0) f.rootTimer = Math.max(0, f.rootTimer - safeDt);
    if (f.slowTimer > 0) f.slowTimer = Math.max(0, f.slowTimer - safeDt);
    if (f.stealthTimer > 0) f.stealthTimer = Math.max(0, f.stealthTimer - safeDt);
    if (f.invulnTimer > 0) f.invulnTimer = Math.max(0, f.invulnTimer - safeDt);
    if (f.hitFlashTimer > 0) f.hitFlashTimer = Math.max(0, f.hitFlashTimer - safeDt);
    if (f.attackAnimTimer > 0) f.attackAnimTimer = Math.max(0, f.attackAnimTimer - safeDt);

    if (f.burnTimer > 0 && f.alive) {
      const prevTick = Math.ceil(f.burnTimer * 2);
      f.burnTimer = Math.max(0, f.burnTimer - safeDt);
      const nextTick = Math.ceil(f.burnTimer * 2);
      if (nextTick < prevTick) {
        const burnAttacker =
          f.burnAttackerSlot !== null ? (match.fighters[f.burnAttackerSlot] ?? null) : null;
        applyFighterDamage(match, burnAttacker, f, 10, 0, 0, 0, 'Lotus Burn');
      }
      if (f.burnTimer <= 0) {
        f.burnAttackerSlot = null;
      }
    }

    f.resource = Math.min(f.maxResource, f.resource + profile.resourceRegenPerSec * safeDt);

    if (!f.alive) continue;

    if (Number.isFinite(inp.aimHeading)) {
      const diff = wrapAngleDiff(inp.aimHeading, f.heading);
      f.heading += clamp(diff, -14 * safeDt, 14 * safeDt);
    }

    if (inp.guardPressed && f.guardCooldown <= 0) {
      f.guardCooldown = 2.5;
      f.guardActiveTimer = 0.9;
      f.parryWindowTimer = 0.3;
    }

    if (inp.castSlot !== null) {
      executeSkillCast(match, f, inp.castSlot);
    }

    // Movement integration
    const moveMag = Math.hypot(inp.moveX, inp.moveZ);
    let speedMul = 1.0;
    if (f.stealthTimer > 0) speedMul *= 1.38;
    if (f.slowTimer > 0) speedMul *= 0.62;
    if (f.guardActiveTimer > 0) speedMul *= 0.72;
    if (f.rootTimer > 0) speedMul = 0;

    if (moveMag > 0.05 && speedMul > 0) {
      const nx = inp.moveX / Math.max(1, moveMag);
      const nz = inp.moveZ / Math.max(1, moveMag);
      const desiredVx = nx * profile.moveSpeed * speedMul;
      const desiredVz = nz * profile.moveSpeed * speedMul;
      const blend = 1 - Math.exp(-12 * safeDt);
      f.vx += (desiredVx - f.vx) * blend;
      f.vz += (desiredVz - f.vz) * blend;
    } else {
      const drag = Math.exp(-10 * safeDt);
      f.vx *= drag;
      f.vz *= drag;
    }

    f.x += f.vx * safeDt;
    f.z += f.vz * safeDt;
    const boundClamp = { x: f.x, z: f.z, radius: profile.radius };
    resolveObstacleAndBounds(match.mapId, boundClamp);
    f.x = boundClamp.x;
    f.z = boundClamp.z;
    f.y = arenaTerrainHeightAt(match.mapId, f.x, f.z);
  }

  // Pairwise fighter-to-fighter body separation (up to 8 players)
  for (let i = 0; i < fighterCount; i += 1) {
    const fi = match.fighters[i];
    if (!fi.alive) continue;
    for (let j = i + 1; j < fighterCount; j += 1) {
      const fj = match.fighters[j];
      if (!fj.alive) continue;
      const dx = fj.x - fi.x;
      const dz = fj.z - fi.z;
      const dist = Math.hypot(dx, dz);
      const minSep = ARENA_FACTIONS[fi.faction].radius + ARENA_FACTIONS[fj.faction].radius + 0.15;
      if (dist < minSep) {
        const nx = dist > 0.001 ? dx / dist : 1;
        const nz = dist > 0.001 ? dz / dist : 0;
        const push = (minSep - dist) * 0.5;
        fi.x -= nx * push;
        fi.z -= nz * push;
        fj.x += nx * push;
        fj.z += nz * push;
        fi.y = arenaTerrainHeightAt(match.mapId, fi.x, fi.z);
        fj.y = arenaTerrainHeightAt(match.mapId, fj.x, fj.z);
      }
    }
  }

  // Step projectiles
  const map = ARENA_MAPS[match.mapId];
  for (let i = match.projectiles.length - 1; i >= 0; i -= 1) {
    const p = match.projectiles[i];
    p.ttl -= safeDt;
    const attacker = match.fighters[p.ownerSlot];
    if (!attacker) {
      match.projectiles.splice(i, 1);
      continue;
    }

    if (p.homingStrength > 0) {
      const homingTarget = findNearestHostileFighter(match, p.x, p.z, attacker, true, 32);
      if (homingTarget) {
        const spd = Math.hypot(p.vx, p.vz) || 1;
        const desiredAngle = Math.atan2(homingTarget.x - p.x, homingTarget.z - p.z);
        const curAngle = Math.atan2(p.vx, p.vz);
        const turn = clamp(
          wrapAngleDiff(desiredAngle, curAngle),
          -p.homingStrength * safeDt,
          p.homingStrength * safeDt,
        );
        const nextAngle = curAngle + turn;
        p.vx = Math.sin(nextAngle) * spd;
        p.vz = Math.cos(nextAngle) * spd;
      }
    }

    p.x += p.vx * safeDt;
    p.z += p.vz * safeDt;
    p.y = arenaTerrainHeightAt(match.mapId, p.x, p.z) + 1.25;

    let hitObstacle = false;
    for (const obs of map.obstacles) {
      if (Math.hypot(p.x - obs.x, p.z - obs.z) < obs.radius + p.radius * 0.6) {
        hitObstacle = true;
        break;
      }
    }

    let hitTarget: ArenaFighterState | null = null;
    let closestHitDist = Infinity;
    for (const candidate of match.fighters) {
      if (!candidate.alive || !isHostileFighter(match, attacker, candidate)) continue;
      const d = Math.hypot(p.x - candidate.x, p.z - candidate.z);
      const hitRadius = ARENA_FACTIONS[candidate.faction].radius + p.radius;
      if (d <= hitRadius && d < closestHitDist) {
        closestHitDist = d;
        hitTarget = candidate;
      }
    }

    if (hitTarget || hitObstacle || p.ttl <= 0) {
      if (p.kind === 'lotus') {
        const blastR = 11.0;
        addVfx(match, 'lotus_blast', p.x, p.y, p.z, blastR, 0xff6b35, 0.72);
        for (const target of match.fighters) {
          if (!target.alive || !isHostileFighter(match, attacker, target)) continue;
          const distToBlast = Math.hypot(target.x - p.x, target.z - p.z);
          if (distToBlast <= blastR) {
            const dealt = applyFighterDamage(
              match,
              attacker,
              target,
              p.damage,
              target.x - p.x,
              target.z - p.z,
              16,
              'Celestial Flame Lotus',
            );
            if (dealt > 0) {
              target.burnTimer = Math.max(target.burnTimer, 3.0);
              target.burnAttackerSlot = attacker.slot;
            }
          }
        }
      } else if (hitTarget) {
        if (p.kind === 'chain') {
          const pullDx = attacker.x - hitTarget.x;
          const pullDz = attacker.z - hitTarget.z;
          const pullLen = Math.hypot(pullDx, pullDz) || 1;
          const pullStep = Math.min(5.6, Math.max(0, pullLen - 2.4));
          hitTarget.x += (pullDx / pullLen) * pullStep;
          hitTarget.z += (pullDz / pullLen) * pullStep;
          const resolved = {
            x: hitTarget.x,
            z: hitTarget.z,
            radius: ARENA_FACTIONS[hitTarget.faction].radius,
          };
          resolveObstacleAndBounds(match.mapId, resolved);
          hitTarget.x = resolved.x;
          hitTarget.z = resolved.z;
          hitTarget.y = arenaTerrainHeightAt(match.mapId, hitTarget.x, hitTarget.z);
          hitTarget.rootTimer = Math.max(hitTarget.rootTimer, 1.5);
          addVfx(match, 'chain_yank', hitTarget.x, hitTarget.y + 1.2, hitTarget.z, 3.6, 0xe11d48, 0.55);
          applyFighterDamage(
            match,
            attacker,
            hitTarget,
            p.damage,
            pullDx,
            pullDz,
            4,
            'Abyssal Soul Chains',
          );
        } else {
          applyFighterDamage(
            match,
            attacker,
            hitTarget,
            p.damage,
            p.vx,
            p.vz,
            p.kind === 'cannon' ? 6 : 3.5,
            p.kind === 'cannon' ? 'Runic Cannon Shot' : 'Nether Wraith Bolt',
          );
        }
      }
      match.projectiles.splice(i, 1);
    }
  }

  // Victory / Draw resolution
  const aliveFighters = match.fighters.filter((f) => f.alive);

  if (match.matchMode === 'faction') {
    const aliveHumans = aliveFighters.filter((f) => f.faction === 'human');
    const aliveSouls = aliveFighters.filter((f) => f.faction === 'soul_hall');
    if (aliveFighters.length === 0) {
      match.phase = 'finished';
      match.winnerSlot = 'draw';
      match.winnerFaction = null;
      match.winReason = 'Mutual Annihilation';
    } else if (aliveHumans.length > 0 && aliveSouls.length === 0) {
      const mvp = aliveHumans.slice().sort((a, b) => b.kills - a.kills || b.damageDealt - a.damageDealt)[0];
      match.phase = 'finished';
      match.winnerSlot = mvp.slot;
      match.winnerFaction = 'human';
      match.winReason =
        fighterCount === 2
          ? `${mvp.name} (${ARENA_FACTIONS.human.name}) Victory`
          : `Human Cultivators Victory (${aliveHumans.length} Surviving)`;
    } else if (aliveSouls.length > 0 && aliveHumans.length === 0) {
      const mvp = aliveSouls.slice().sort((a, b) => b.kills - a.kills || b.damageDealt - a.damageDealt)[0];
      match.phase = 'finished';
      match.winnerSlot = mvp.slot;
      match.winnerFaction = 'soul_hall';
      match.winReason =
        fighterCount === 2
          ? `${mvp.name} (${ARENA_FACTIONS.soul_hall.name}) Victory`
          : `Hall of Soul Victory (${aliveSouls.length} Surviving)`;
    }
  } else {
    if (aliveFighters.length === 0) {
      match.phase = 'finished';
      match.winnerSlot = 'draw';
      match.winnerFaction = null;
      match.winReason = fighterCount === 2 ? 'Double Knockout' : 'Mutual Knockout';
    } else if (aliveFighters.length === 1) {
      const champ = aliveFighters[0];
      match.phase = 'finished';
      match.winnerSlot = champ.slot;
      match.winnerFaction = champ.faction;
      match.winReason = `${champ.name} (${ARENA_FACTIONS[champ.faction].name}) Victory`;
    }
  }

  if (match.phase === 'fighting' && match.elapsedSec >= match.maxDurationSec) {
    match.phase = 'finished';
    if (match.matchMode === 'faction') {
      const humans = match.fighters.filter((f) => f.faction === 'human');
      const souls = match.fighters.filter((f) => f.faction === 'soul_hall');
      const humanScore = humans.reduce((acc, f) => acc + (f.alive ? 1 + f.hp / f.maxHp : 0), 0);
      const soulScore = souls.reduce((acc, f) => acc + (f.alive ? 1 + f.hp / f.maxHp : 0), 0);
      if (Math.abs(humanScore - soulScore) < 0.02) {
        match.winnerSlot = 'draw';
        match.winnerFaction = null;
        match.winReason = 'Time Expired · Draw';
      } else if (humanScore > soulScore) {
        const mvp = humans.slice().sort((a, b) => b.kills - a.kills || b.damageDealt - a.damageDealt)[0];
        match.winnerSlot = mvp.slot;
        match.winnerFaction = 'human';
        match.winReason = 'Time Decision · Human Cultivators Lead';
      } else {
        const mvp = souls.slice().sort((a, b) => b.kills - a.kills || b.damageDealt - a.damageDealt)[0];
        match.winnerSlot = mvp.slot;
        match.winnerFaction = 'soul_hall';
        match.winReason = 'Time Decision · Hall of Soul Leads';
      }
    } else if (fighterCount === 2) {
      const f0 = match.fighters[0];
      const f1 = match.fighters[1];
      const pct0 = f0.hp / f0.maxHp;
      const pct1 = f1.hp / f1.maxHp;
      if (Math.abs(pct0 - pct1) < 0.005) {
        match.winnerSlot = 'draw';
        match.winnerFaction = null;
        match.winReason = 'Time Expired · Draw';
      } else {
        match.winnerSlot = pct0 > pct1 ? 0 : 1;
        const winF = match.fighters[match.winnerSlot];
        match.winnerFaction = winF.faction;
        match.winReason = `Time Decision · ${winF.name} Leads`;
      }
    } else {
      const ranked = aliveFighters
        .slice()
        .sort(
          (a, b) =>
            b.kills - a.kills ||
            b.hp / b.maxHp - a.hp / a.maxHp ||
            b.damageDealt - a.damageDealt,
        );
      const champ = ranked[0];
      if (!champ) {
        match.winnerSlot = 'draw';
        match.winnerFaction = null;
        match.winReason = 'Time Expired · Draw';
      } else {
        match.winnerSlot = champ.slot;
        match.winnerFaction = champ.faction;
        match.winReason = `Time Decision · ${champ.name} Leads (${champ.kills} KOs)`;
      }
    }
  }
}

/**
 * Offline Solo Sparring / Brawl AI driver (targets nearest alive hostile fighter).
 */
export function computeSparringAiInput(
  match: ArenaMatchState,
  aiSlot: number,
): ArenaInputFrame {
  const self = match.fighters[aiSlot];
  if (!self || !self.alive) {
    return { moveX: 0, moveZ: 0, aimHeading: self?.heading ?? 0, castSlot: null, guardPressed: false };
  }

  const opp =
    findNearestHostileFighter(match, self.x, self.z, self, true) ??
    findNearestHostileFighter(match, self.x, self.z, self, false);

  if (!opp) {
    return { moveX: 0, moveZ: 0, aimHeading: self.heading, castSlot: null, guardPressed: false };
  }

  const dx = opp.x - self.x;
  const dz = opp.z - self.z;
  const dist = Math.hypot(dx, dz);
  const aimHeading = Math.atan2(dx, dz);
  const preferredDist = self.faction === 'human' ? 14 : 11;

  let moveX = 0;
  let moveZ = 0;
  if (dist > preferredDist + 3) {
    moveX = dx / Math.max(0.1, dist);
    moveZ = dz / Math.max(0.1, dist);
  } else if (dist < preferredDist - 3.5) {
    moveX = -dx / Math.max(0.1, dist);
    moveZ = -dz / Math.max(0.1, dist);
  } else {
    const strafeSign = Math.floor(match.elapsedSec * 0.45 + aiSlot) % 2 === 0 ? 1 : -1;
    moveX = (-dz / Math.max(0.1, dist)) * strafeSign;
    moveZ = (dx / Math.max(0.1, dist)) * strafeSign;
  }

  let castSlot: SkillSlotIndex | null = null;
  const profile = ARENA_FACTIONS[self.faction];
  if (dist <= 9.5 && self.cooldowns[3] <= 0 && self.resource >= profile.skills[3].cost) {
    castSlot = 3;
  } else if (dist <= 10.5 && self.cooldowns[2] <= 0 && self.resource >= profile.skills[2].cost) {
    castSlot = 2;
  } else if (
    dist <= (self.faction === 'soul_hall' ? 23 : 9) &&
    self.cooldowns[1] <= 0 &&
    self.resource >= profile.skills[1].cost
  ) {
    castSlot = 1;
  } else if (dist <= 32 && self.cooldowns[0] <= 0) {
    castSlot = 0;
  }

  const incomingThreat = match.projectiles.some((p) => {
    const owner = match.fighters[p.ownerSlot];
    return (
      owner &&
      isHostileFighter(match, self, owner) &&
      Math.hypot(p.x - self.x, p.z - self.z) < 6.5
    );
  });

  return {
    moveX,
    moveZ,
    aimHeading,
    castSlot,
    guardPressed: incomingThreat && self.guardCooldown <= 0,
  };
}
