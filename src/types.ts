export type BiomeId = 'jungle' | 'mountain';

export type WeatherMode = 'clear' | 'mist' | 'fog' | 'rain' | 'storm' | 'blizzard' | 'ashstorm';

export type PropType = 'wall' | 'totem' | 'portalA' | 'portalB' | 'boost';

export type BuilderTool = PropType | 'erase';

export type GameMode = 'title' | 'playing' | 'paused' | 'gameover' | 'builder' | 'evolving' | 'ascended';

export type CameraMode = 'ant' | 'fpv' | 'chase' | 'aerial';

export type SpeedPreset = 'chill' | 'classic' | 'turbo';

export interface WorldPoint2D {
  x: number;
  z: number;
}

export interface FormationProp {
  id: string;
  type: PropType;
  x: number;
  z: number;
}

export interface FormationData {
  id: string;
  name: string;
  biome: BiomeId;
  props: FormationProp[];
}

export interface WorldObstacle {
  x: number;
  z: number;
  radius: number;
  kind: 'tree' | 'rock' | 'wall' | 'totem';
}

export interface CollectibleOrb {
  id: number;
  x: number;
  y: number;
  z: number;
  golden: boolean;
}

export interface RollingBoulder {
  id: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  radius: number;
  rotX: number;
  rotZ: number;
  life: number;
}

export type BeastKind = 'wolf' | 'boar' | 'eagle' | 'guardian' | 'wraith' | 'soul_elder';

export type EnemyFaction = 'beast' | 'ghost_clan';

export type EnvHazardSeverity = 'safe' | 'mild' | 'harsh' | 'extreme' | 'tribulation';

export type SoulPresenceState = 'dormant' | 'stirring' | 'imminent' | 'active';

export type BestiaryEntryId =
  | 'dire_ridge_wolf'
  | 'shadow_panther_wolf'
  | 'ironhorn_boar'
  | 'ember_tusk_ravager'
  | 'storm_talon_griffin'
  | 'tempest_canopy_hawk'
  | 'mythic_peak_guardian'
  | 'ancient_spirit_stag'
  | 'nether_earth_wraith'
  | 'soul_hall_reaper';

export type BestiaryInteractionOutcome =
  | 'sighted'
  | 'ambush'
  | 'engaged'
  | 'vanquished';

export interface BestiaryInteractionEntry {
  timestamp: number;
  location: string;
  altitudeMeters: number;
  weather: WeatherMode;
  weatherLabel: string;
  circumstance: string;
  outcome: BestiaryInteractionOutcome;
  playerLevel: number;
}

export interface BestiaryRecord {
  encountered: boolean;
  inspected: boolean;
  defeatedCount: number;
  firstDefeatedAt: number | null;
  firstDefeatedLevel: number;
  lowestTierDefeated: number | null;
  highestAltitudeMeters: number;
  recentInteractions?: BestiaryInteractionEntry[];
}

export type BeastState =
  | 'emerging'
  | 'patrol'
  | 'chase'
  | 'circle'
  | 'windup'
  | 'lunge'
  | 'stagger'
  | 'recover';

export interface WildBeast {
  id: number;
  speciesId: BestiaryEntryId;
  kind: BeastKind;
  faction: EnemyFaction;
  name: string;
  x: number;
  y: number;
  z: number;
  groundY: number;
  vx: number;
  vz: number;
  heading: number;
  homeX: number;
  homeZ: number;
  landmarkId: string | null;
  radius: number;
  scale: number;
  hp: number;
  maxHp: number;
  speed: number;
  baseSpeed: number;
  aggroRadius: number;
  state: BeastState;
  stateTimer: number;
  flankDir: number;
  emergeProgress: number; // 0 = buried underground, 1 = fully risen
  attackCooldown: number;
  hitFlash: number;
  animPhase: number;
  xpReward: number;
  baseXpReward: number;
  isBoss: boolean;
  isMiniBoss?: boolean;
  miniBossArchetypeId?: string;
  miniBossTitle?: string;
  auraColorHex?: number;
}

export interface GroundFissure {
  id: number;
  x: number;
  y: number;
  z: number;
  radius: number;
  age: number;
  life: number;
  colorHex: number;
  isBoss: boolean;
}

export interface MagicProjectile {
  id: number;
  fromPlayer: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  radius: number;
  damage: number;
  colorHex: number;
  life: number;
  maxLife: number;
  homing: boolean;
  style?: 'bolt' | 'lotus' | 'soul_chain' | 'flame' | 'bullet';
}

export interface ShockwaveEffect {
  id: number;
  fromPlayer: boolean;
  x: number;
  y: number;
  z: number;
  radius: number;
  maxRadius: number;
  age: number;
  life: number;
  colorHex: number;
}

export interface GlobalRankingPortalState {
  active: boolean;
  wave: number;
  x: number;
  z: number;
  y: number;
  timeRemainingSec: number;
  durationSec: number;
  nextSpawnInSec: number;
  submittedThisWave: boolean;
  distToPlayer: number;
  bearingRel: number;
}

export interface SentryMinimapPoint {
  x: number;
  z: number;
  heading: number;
  patrolMode: 'circular' | 'search' | 'alert' | 'banished';
  visionRange: number;
  visionHalfAngle: number;
  portalLocked: boolean;
}

export interface SentryHudAlert {
  id: string;
  name: string;
  subtitle: string;
  patrolMode: 'circular' | 'search' | 'alert' | 'banished';
  suspicion: number; // 0..1
  dist: number;
  portalLockTimer: number;
}

export interface NearestPeakPortalHud {
  portalId: string;
  peakTier: number;
  peakName: string;
  distanceMeters: number;
  maxRangeMeters: number;
  proximityFrac: number;
  requiredRank: number;
  unlocked: boolean;
  phase: 'sealed' | 'awakening' | 'igniting' | 'open';
  accentHex: number;
}

export type SoulStrongholdThreatLevel = 'high' | 'extreme' | 'tribulation';

export interface SoulStrongholdDef {
  id: string;
  name: string;
  hallTitle: string;
  region: string;
  x: number;
  z: number;
  difficultyTier: number;
  threatLevel: SoulStrongholdThreatLevel;
  dangerRadius: number;
  revealRange: number;
}

export interface MinimapStrongholdMarker {
  id: string;
  name: string;
  hallTitle: string;
  x: number;
  z: number;
  difficultyTier: number;
  threatLevel: SoulStrongholdThreatLevel;
  dangerRadius: number;
  revealRange: number;
  distance: number;
  proximity01: number;
  inDangerZone: boolean;
}

export interface PersistentMarkerPin {
  x: number;
  z: number;
  createdAt: number;
  initialDistance?: number;
  label?: string;
}

export interface MinimapPersistentMarker {
  x: number;
  z: number;
  distance: number;
  distanceMeters: number;
  bearing: number;
  proximityFrac: number;
  arrivalRadius: number;
  destinationLabel: string;
  label?: string;
}

export interface MinimapSnapshot {
  biome: BiomeId;
  headX: number;
  headZ: number;
  heading: number;
  trail: Array<{ x: number; z: number }>;
  orbs: Array<{ x: number; z: number; golden: boolean }>;
  boulders: Array<{ x: number; z: number }>;
  beasts: Array<{
    x: number;
    z: number;
    kind: BeastKind;
    faction: EnemyFaction;
    aggro: boolean;
    isMiniBoss?: boolean;
  }>;
  fissures: Array<{ x: number; z: number; isBoss: boolean }>;
  projectiles: Array<{ x: number; z: number; fromPlayer: boolean }>;
  portals: Array<{
    x: number;
    z: number;
    variant: 'A' | 'B';
    id?: string;
    phase?: 'sealed' | 'awakening' | 'igniting' | 'open';
    unlocked?: boolean;
    soulGuarded?: boolean;
    soulLocked?: boolean;
  }>;
  portalMemoryBlips?: Array<{
    x: number;
    z: number;
    visualState: 'active' | 'saved' | 'lost' | 'pinned';
    isSanctuary: boolean;
    count: number;
  }>;
  sentries: SentryMinimapPoint[];
  soulStrongholds?: MinimapStrongholdMarker[];
  persistentMarker?: MinimapPersistentMarker | null;
  globalRankingPortal: { x: number; z: number; timeRemainingSec: number; wave: number } | null;
  soulEchoArena?: {
    active: boolean;
    centerX: number;
    centerZ: number;
    arenaRadius: number;
    echoX: number;
    echoZ: number;
    echoHeading: number;
    echoAccentHex: string;
    phase: 'intro' | 'fighting' | 'victory' | 'defeat';
  } | null;
  visitedLandmarkIds: string[];
  nextLandmarkId: string | null;
}

export interface HudSnapshot {
  mode: GameMode;
  biome: BiomeId;
  weather: WeatherMode;
  weatherLabel: string;
  score: number;
  bestScore: number;
  length: number;
  combo: number;
  comboProgress: number; // 0..1
  speedPreset: SpeedPreset;
  cameraMode: CameraMode;
  muted: boolean;
  formationName: string;
  deathReason: string;
  maxCombo: number;
  fruitsEaten: number;
  boostTimer: number;
  stamina: number; // 0..1
  altitude: number; // meters
  speedKmh: number;
  zoneName: string;
  visitedCount: number;
  totalLandmarks: number;
  isNewBest: boolean;
  // 12-Level Serpent-to-Human Evolution & Cultivation state
  level: number;
  maxLevel: number;
  stageTitle: string;
  stageSubtitle: string;
  realmName: string;
  xp: number;
  levelFloorXp: number;
  nextLevelXp: number;
  xpProgress: number; // 0..1
  shrinesRequiredForNext: number;
  nextShrineName: string;
  nextShrineDist: number;
  nextShrineBearing: number; // relative radians (-PI..PI)
  xpLostOnCrash: number;
  checkpointName: string;
  isHuman: boolean;
  visitedLandmarkIds: string[];
  // Magical Combat, Dou Qi, 4 Fighting Skills, Harsh Environments & Soul Clan Heat
  hp: number;
  maxHp: number;
  qi: number;
  maxQi: number;
  magicTierName: string;
  primarySpellName: string;
  shockwaveName: string;
  dashSkillName: string;
  ultimateSkillName: string;
  primaryCooldownFrac: number; // 0 = ready, 1 = just cast
  shockwaveCooldownFrac: number; // 0 = ready, 1 = just cast
  dashCooldownFrac: number;
  ultimateCooldownFrac: number;
  dashQiCost: number;
  ultimateQiCost: number;
  envHazardName: string;
  envHazardSeverity: EnvHazardSeverity;
  envHpDrainPerSec: number;
  isSheltered: boolean;
  clanHeat: number; // 0..5 Vice-City wanted skulls
  clanHeatProgress: number; // 0..1
  soulInfluence: number; // 0..100 Soul Clan ghost activity intensity
  soulPresenceState: SoulPresenceState;
  soulAmbushEta: number; // seconds until next ground eruption
  activeFissureCount: number;
  ambushActive: boolean;
  activeGhostCount: number;
  ghostsDefeated: number;
  beastsDefeated: number;
  recentHurtPulse: number; // 0..1 screen edge flash
  nearbyHostileId: number | null;
  nearbyHostileKind: BeastKind | null;
  nearbyHostileName: string | null;
  nearbyHostileHp: number;
  nearbyHostileMaxHp: number;
  nearbyHostileBoss: boolean;
  nearbyHostileMiniBoss?: boolean;
  nearbyHostileTitle?: string | null;
  nearbyHostileIsHighTier: boolean;
  nearbyHostileHpMult: number;
  nearbyHostileFaction: EnemyFaction | null;
  difficultyHpMult: number;
  difficultyDamageMult: number;
  difficultyTierLabel: string;
  globalRankingPortal: GlobalRankingPortalState;
  stealthActive: boolean;
  nearestSentryAlert: SentryHudAlert | null;
  soulArchivesUnlockedCount: number;
  soulArchivesTotalCount: number;
  cultivationMult: number;
  cultivationBuffName: string | null;
  cultivationBuffRemainingSec: number;
  permanentResonancePct: number;
  rareMaterialCount: number;
  nearestPeakPortal: NearestPeakPortalHud | null;
  persistentMarker?: MinimapPersistentMarker | null;
  soulEchoArena?: {
    active: boolean;
    phase: 'intro' | 'fighting' | 'victory' | 'defeat';
    echoTitle: string;
    echoOrigin: string;
    echoLevel: number;
    echoStyle: string;
    elapsedSec: number;
    hp: number;
    maxHp: number;
    accentHex: string;
    lastDropSummary: string | null;
  } | null;
  soulEchoRosterCount?: number;
  soulEchoVictoriesTotal?: number;
  photoMode?: {
    active: boolean;
    uiHidden: boolean;
    presetId: string;
    fov: number;
    rollDeg: number;
    moveSpeed: number;
    dofEnabled: boolean;
    focusDistance: number;
    aperture: number;
    focalRange: number;
    fStopLabel: string;
    filterId: string;
    filterIntensity: number;
    exposure: number;
    vignette: number;
    grain: number;
    letterbox: boolean;
    ruleOfThirdsGrid: boolean;
    stampTelemetry: boolean;
    altitudeMeters: number;
    stageTitle: string;
    realmName: string;
    zoneName: string;
  } | null;
}

export const WORLD_PLAY_RADIUS = 360;
export const WATER_LEVEL = -1.2;
