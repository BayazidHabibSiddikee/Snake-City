import * as THREE from 'three';
import {arenaCameraSightBlocked,arenaCameraTarget} from './arenaCamera';
import {arenaGraphicsBudget,resolveArenaGraphicsProfile,parseArenaGraphicsPreference,ARENA_GRAPHICS_STORAGE_KEY,type ArenaGraphicsPreference,type ArenaGraphicsProfile} from './arenaGraphics';
import { advanceArenaClock, arenaInputDue, ARENA_SIM_STEP_MS } from './arenaFramePacing';
import './roomChat.css';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { ElementalSpellBurstSystem, type ElementalBurstStyle } from '../avatarQiParticles';
import type { ParticleVfxEditorModal } from '../components/ParticleVfxEditorModal';
import { applyVfxConfigToBurstParams, getActiveVfxConfig } from '../vfxConfig';
import {
  type AnkiStudyRating,
  OCRI_LOCAL_DECK_STORAGE_KEY,
  type SyncedAnkiDeckState,
  applyCardStudyUpdateToDeck,
  computeDeckMasteryStats,
  writeStoredActiveArenaRoom,
} from '../ankiSync';
import { ARENA_MAPS, ARENA_MAP_ORDER } from './arenaMaps';
import {
  buildArenaMapScene,
  createHumanDuelistRig,
  createSoulHallDuelistRig,
  updateDuelistRigFromState,
  type ArenaDuelistRig,
  type ArenaMapSceneHandle,
} from './arenaModels';
import {
  computeSparringAiInput,
  createArenaMatchState,
  isHostileFighter,
  stepArenaMatch,
} from './arenaSimulation';
import {
  ARENA_FACTIONS,
  ARENA_FILE_SHARE_MAX_BYTES,
  MAX_ARENA_PLAYERS,
  type ArenaClientMessage,
  type ArenaFactionId,
  type ArenaFighterState,
  type ArenaInputFrame,
  type ArenaMapId,
  type ArenaMatchMode,
  type ArenaMatchState,
  type ArenaPublicRoomListing,
  type ArenaRankedQueueStatus,
  type ArenaRoomSnapshot,
  type ArenaRoomChatMessage,
  type ArenaTicTacToeState,
  type ArenaServerMessage,
  type SkillSlotIndex,
} from './arenaTypes';
import { getArenaRankTier } from './arenaRanked';
import { ARENA_FILE_CHUNK_BYTES, decodeArenaFileChunk, getArenaFileChunkCount } from './fileTransfer';
import {
  fetchArenaRankedLadder,
  loadLocalArenaRankedProfile,
  persistArenaRankedProfileToFirestore,
  saveLocalArenaRankedProfile,
  syncArenaRankedProfileFromFirestore,
  type ArenaLadderEntry,
  type LocalArenaRankedProfile,
} from './arenaRankedStore';
import { auth, isFirebaseReady, signInWithGooglePopup, subscribeAuthState } from '../firebase';
import {
  buildArenaWebSocketUrl,
  normalizeArenaServerOrigin,
  persistArenaServerOrigin,
  readArenaServerOrigin,
} from './arenaConnection';

export interface ArenaRuntimeHandle {
  destroy: () => void;
  captureViewportSnapshot: () => HTMLCanvasElement | null;
}

export interface ArenaRuntimeOptions {
  initialRoomCode?: string;
  onExitToMenu: () => void;
  onEnterCultivationWorld: () => void;
}

function detectSoftwareGl(renderer: THREE.WebGLRenderer): boolean {
  try {
    const gl = renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) {
      const r = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
      return /SwiftShader|llvmpipe|Software Rasterizer/i.test(r);
    }
  } catch {
    // ignore WebGL query failures
  }
  return false;
}

function escapeHtml(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function mountArenaRuntime(
  root: HTMLElement,
  options: ArenaRuntimeOptions,
): ArenaRuntimeHandle {
  root.innerHTML = '';

  const stageWrap = document.createElement('div');
  stageWrap.className = 'arena-stage-shell';
  root.appendChild(stageWrap);

  const canvasHost = document.createElement('div');
  canvasHost.className = 'arena-webgl-host';
  stageWrap.appendChild(canvasHost);

  const hudLayer = document.createElement('div');
  hudLayer.className = 'arena-hud-layer';
  stageWrap.appendChild(hudLayer);

  // --- THREE.JS SCENE & RENDERER ---
  let renderer: THREE.WebGLRenderer | null = null;
  let envTarget: THREE.WebGLRenderTarget | null = null;
  let isSoftwareGl = false;
  let graphicsPreference: ArenaGraphicsPreference = 'auto';
  try { graphicsPreference = parseArenaGraphicsPreference(localStorage.getItem(ARENA_GRAPHICS_STORAGE_KEY)); } catch {}
  let graphicsProfile: ArenaGraphicsProfile | null = null;
  let loadedGraphicsProfile: ArenaGraphicsProfile | null = null;
  let arenaPixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  const scene = new THREE.Scene();

  const coarsePointer = window.matchMedia('(pointer:coarse)');
  const currentGraphicsProfile = () => resolveArenaGraphicsProfile(graphicsPreference,isSoftwareGl,coarsePointer.matches);
  function applyGraphicsProfile(created: THREE.WebGLRenderer, profile: ArenaGraphicsProfile): void {
    const budget=arenaGraphicsBudget(profile,isSoftwareGl,window.innerWidth,window.innerHeight,window.devicePixelRatio||1);
    arenaPixelRatio=budget.pixelRatio;
    created.setPixelRatio(arenaPixelRatio);
    created.setSize(window.innerWidth,window.innerHeight);
    created.shadowMap.enabled=budget.shadows;
    keyLight.castShadow=budget.shadows;
    if(budget.environment&&!envTarget){
      const pmrem=new THREE.PMREMGenerator(created);
      const roomEnv=new RoomEnvironment();
      try{envTarget=pmrem.fromScene(roomEnv,0.04);scene.environment=envTarget.texture;}
      finally{roomEnv.dispose();pmrem.dispose();}
    }else if(!budget.environment&&envTarget){
      scene.environment=null;envTarget.dispose();envTarget=null;
    }
    arenaBursts.setPixelRatio(arenaPixelRatio);
    for(const rig of fighterRigs)rig.qiAura.setPixelRatio(arenaPixelRatio);
    graphicsProfile=profile;
    canvasHost.dataset.graphicsProfile=profile;
    canvasHost.dataset.renderPixelRatio=String(arenaPixelRatio);
    canvasHost.dataset.renderPixelCount=String(created.domElement.width*created.domElement.height);
    canvasHost.dataset.terrainSegments=String(budget.terrainSegments);
    canvasHost.dataset.shadowEnabled=String(budget.shadows);
    canvasHost.dataset.environmentEnabled=String(budget.environment);
  }
  const ensureBattleRenderer = (): boolean => {
    let created: THREE.WebGLRenderer | null = renderer;
    try {
      if(!created){
        created=new THREE.WebGLRenderer({antialias:true,powerPreference:'high-performance',preserveDrawingBuffer:false});
        isSoftwareGl=detectSoftwareGl(created);
        created.toneMapping=THREE.ACESFilmicToneMapping;
        created.toneMappingExposure=1.08;
        created.shadowMap.type=THREE.PCFSoftShadowMap;
        canvasHost.appendChild(created.domElement);
      }
      const profile=currentGraphicsProfile();
      if(!renderer||graphicsProfile!==profile)applyGraphicsProfile(created,profile);
      renderer=created;
      return true;
    } catch {
      envTarget?.dispose();envTarget=null;scene.environment=null;
      created?.dispose();created?.domElement.remove();renderer=null;graphicsProfile=null;
      return false;
    }
  };

  const camera = new THREE.PerspectiveCamera(56, window.innerWidth / window.innerHeight, 0.25, 360);
  camera.position.set(0, 14, 34);

  const hemiLight = new THREE.HemisphereLight(0xffd6cc, 0x2b0a12, 0.85);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xffb4a2, 2.2);
  keyLight.position.set(28, 46, 24);
  keyLight.castShadow = !isSoftwareGl;
  keyLight.shadow.mapSize.set(1024, 1024);
  keyLight.shadow.camera.near = 4;
  keyLight.shadow.camera.far = 140;
  keyLight.shadow.camera.left = -56;
  keyLight.shadow.camera.right = 56;
  keyLight.shadow.camera.top = 56;
  keyLight.shadow.camera.bottom = -56;
  keyLight.shadow.bias = -0.0005;
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0xef4444, 1.15);
  rimLight.position.set(-34, 22, -32);
  scene.add(rimLight);

  let currentMapHandle: ArenaMapSceneHandle | null = null;
  let loadedMapId: ArenaMapId | null = null;

  const projectilesGroup = new THREE.Group();
  const vfxGroup = new THREE.Group();
  const arenaBursts = new ElementalSpellBurstSystem(arenaPixelRatio, 10, 144);
  scene.add(projectilesGroup, vfxGroup, arenaBursts.group);

  const projectileMeshes = new Map<number, THREE.Mesh>();
  const vfxMeshes = new Map<number, THREE.Mesh>();
  const spawnedVfxBurstIds = new Set<number>();
  const spawnedProjCastIds = new Set<number>();
  let lastVisualPhase: ArenaMatchState['phase'] | null = null;
  const clearRoundEffects = () => {
    for(const mesh of projectileMeshes.values()){
      projectilesGroup.remove(mesh);(mesh.material as THREE.Material).dispose();
    }
    for(const mesh of vfxMeshes.values()){
      vfxGroup.remove(mesh);(mesh.material as THREE.Material).dispose();
    }
    projectileMeshes.clear();vfxMeshes.clear();
    spawnedVfxBurstIds.clear();spawnedProjCastIds.clear();
    arenaBursts.clear();
    lastVisualPhase=null;
  };

  const fighterRigs: ArenaDuelistRig[] = [];

  const ensureFighterRigCount = (neededCount: number) => {
    const capped = Math.max(2, Math.min(MAX_ARENA_PLAYERS, neededCount));
    while (fighterRigs.length < capped) {
      const rig =
        fighterRigs.length % 2 === 0
          ? createHumanDuelistRig(arenaPixelRatio)
          : createSoulHallDuelistRig(arenaPixelRatio);
      fighterRigs.push(rig);
      scene.add(rig.root);
    }
    for (let i = 0; i < fighterRigs.length; i += 1) {
      fighterRigs[i].root.visible = i < neededCount;
    }
  };

  const syncFighterRigType = (slot: number, faction: ArenaFactionId) => {
    const existing = fighterRigs[slot];
    if (!existing) return;
    if (existing.faction === faction) return;
    scene.remove(existing.root);
    disposeRig(existing);
    const nextRig =
      faction === 'human'
        ? createHumanDuelistRig(arenaPixelRatio)
        : createSoulHallDuelistRig(arenaPixelRatio);
    fighterRigs[slot] = nextRig;
    scene.add(nextRig.root);
  };

  function disposeRig(rig: ArenaDuelistRig): void {
    rig.qiAura.dispose();
    rig.root.traverse((obj) => {
      if (obj === rig.qiAura.points) return;
      const m = obj as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      if (m.material) {
        if (Array.isArray(m.material)) m.material.forEach((mat) => mat.dispose());
        else m.material.dispose();
      }
    });
  }

  const loadArenaMapVisuals = (mapId: ArenaMapId) => {
    if (!renderer || mode === 'lobby') return;
    if (loadedMapId === mapId && currentMapHandle && loadedGraphicsProfile===graphicsProfile) return;
    if (currentMapHandle) {
      scene.remove(currentMapHandle.group);
      currentMapHandle.dispose();
    }
    const def = ARENA_MAPS[mapId];
    scene.background = new THREE.Color(def.skyColorHex);
    scene.fog = new THREE.FogExp2(def.fogColorHex, def.fogDensity);
    hemiLight.color.setHex(def.keyLightHex);
    hemiLight.groundColor.setHex(def.groundSecondaryHex);
    keyLight.color.setHex(def.keyLightHex);
    rimLight.color.setHex(def.rimLightHex);

    const handle=buildArenaMapScene(mapId,graphicsProfile??'cinematic');
    loadedGraphicsProfile=graphicsProfile;
    currentMapHandle=handle;
    scene.add(handle.group);
    loadedMapId=mapId;
    canvasHost.dataset.arenaMap=mapId;
    canvasHost.dataset.pbrStatus='loading';
    delete canvasHost.dataset.renderedPbrMap;
    canvasHost.dataset.staticMeshesBefore=String(handle.batching.before);
    canvasHost.dataset.staticMeshesAfter=String(handle.batching.after);
    void handle.pbrReady.then(ready=>{
      if(!disposed&&currentMapHandle===handle)canvasHost.dataset.pbrStatus=ready?'ready':'fallback';
    });
  };

  // --- STATE ---
  let disposed = false;
  let rankedProfile: LocalArenaRankedProfile = loadLocalArenaRankedProfile();
  let playerName = rankedProfile.displayName || 'Cultivator';
  let selectedFaction: ArenaFactionId = rankedProfile.preferredFaction;
  let selectedMapId: ArenaMapId = 'crimson_graveyard';
  let selectedMatchMode: ArenaMatchMode = 'ffa';
  let selectedMaxPlayers = MAX_ARENA_PLAYERS;
  let joinCodeInput = (options.initialRoomCode || '').toUpperCase();
  let arenaServerOrigin = readArenaServerOrigin(window.localStorage, window.location.origin);
  let connectionEpoch = 0;
  let mode: 'lobby' | 'online_match' | 'solo_practice' = 'lobby';
  let wsStatus: 'connecting' | 'connected' | 'offline' = 'connecting';
  let statusNotice = '';
  let roomGame: 'ttt'|'rps'|'battle' = 'ttt';
  const openLobbySections = new Set<string>();
  let publicRoomDraft = false;
  let serverAddressDraft = arenaServerOrigin;
  let chatDraft = '';
  let renderedRoomCode: string | null = null;
  let myClientId = '';
  let mySlot = 0;
  let activeRoom: ArenaRoomSnapshot | null = null;
  let openRooms: ArenaPublicRoomListing[] = [];
  let localMatch: ArenaMatchState | null = null;
  let rankedQueueStatus: ArenaRankedQueueStatus | null = null;
  let ladderOpen = false;
  let ladderEntries: ArenaLadderEntry[] = [];
  let ladderLoading = false;
  let ladderError = '';
  let lastPersistedMatchKey = '';
  let cloudUserSignedIn = Boolean(auth?.currentUser?.emailVerified);
  let pendingCastSlot: SkillSlotIndex | null = null;
  let pendingGuard = false;
  let practicePreparing = false;
  let practicePrepareAt = 0;
  let pointerWorldHeading = Math.PI;
  let hasPointerAim = false;
  let touchPointer: number | null = null;
  let touchMoveX = 0;
  let touchMoveZ = 0;
  const clearMovement = () => {
    keysHeld.clear();
    pendingCastSlot = null;
    pendingGuard = false;
    touchPointer = null;
    touchMoveX = 0;
    touchMoveZ = 0;
    hudLayer.querySelector<HTMLElement>('.arena-touch-stick')?.style.removeProperty('--stick-x');
    hudLayer.querySelector<HTMLElement>('.arena-touch-stick')?.style.removeProperty('--stick-y');
  };
  let vfxEditorModal: ParticleVfxEditorModal | null = null;
  let vfxEditorLoading = false;
  let roomAnkiDeck: SyncedAnkiDeckState | null = null;
  let roomAnkiPeerCount = 0;
  let roomChatMessages: ArenaRoomChatMessage[] = [];
  let ticTacToe: ArenaTicTacToeState = { board: Array(9).fill(null), nextPlayerId: null, xPlayerId: null, oPlayerId: null, winnerId: null, draw: false };
  const incomingFileTransfers = new Map<string, { name: string; size: number; mime: string; totalChunks: number; chunks: Array<Uint8Array | undefined>; received: number; receivedBytes: number }>();
  const outgoingFileTransfers = new Set<string>();
  const acceptedFileTransfers = new Set<string>();
  const completedFileTransfers = new Set<string>();
  let serverFileLimit = ARENA_FILE_SHARE_MAX_BYTES;
  let serverFileAdmission = false;
  let ankiCardIdx = 0;
  let ankiDrawerOpen = false;
  let ankiExportBusy = false;

  const roomChatStorageKey = (roomCode: string): string => `SERPENT_PEAKS_ROOM_CHAT_${roomCode}`;
  const loadRoomChatHistory = (roomCode: string): ArenaRoomChatMessage[] => {
    try {
      const raw = window.localStorage?.getItem(roomChatStorageKey(roomCode));
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((item): item is ArenaRoomChatMessage => item && typeof item.id === 'string' && typeof item.text === 'string' && typeof item.senderName === 'string').slice(-80) : [];
    } catch {
      return [];
    }
  };
  const saveRoomChatHistory = (roomCode: string, messages: ArenaRoomChatMessage[]): void => {
    try {
      window.localStorage?.setItem(roomChatStorageKey(roomCode), JSON.stringify(messages.slice(-80)));
    } catch {
      // Local history is best-effort when storage is unavailable or full.
    }
  };

  const pushProfileRegistrationToServer = async () => {
    const user = auth?.currentUser;
    if (!user?.emailVerified) return;
    const idToken = await user.getIdToken();
    sendWs({
      type: 'register_profile',
      idToken,
      name: playerName || rankedProfile.displayName,
    });
  };

  const authUnsub = subscribeAuthState((user) => {
    if (disposed) return;
    cloudUserSignedIn = Boolean(user?.emailVerified);
    if (user?.emailVerified) {
      void syncArenaRankedProfileFromFirestore(rankedProfile)
        .then((synced) => {
          if (disposed) return;
          rankedProfile = synced;
          if (!playerName || playerName === 'Cultivator') {
            playerName = synced.displayName;
          }
          pushProfileRegistrationToServer();
          if (mode === 'lobby') renderHud();
        })
        .catch(() => {
          // keep local profile cleanly if cloud read fails
        });
    } else if (mode === 'lobby') {
      renderHud();
    }
  });

  const refreshRankedLadder = async () => {
    if (ladderLoading) return;
    ladderLoading = true;
    ladderError = '';
    if (mode === 'lobby') renderHud();
    try {
      ladderEntries = await fetchArenaRankedLadder(25);
    } catch (err) {
      ladderError = err instanceof Error ? err.message : 'Unable to load Ranked Ladder.';
    } finally {
      ladderLoading = false;
      if (!disposed && mode === 'lobby') renderHud();
    }
  };

  const resolveMyFighterIndex = (match: ArenaMatchState): number => {
    if (mode === 'online_match' && myClientId) {
      const idx = match.fighters.findIndex((f) => f.id === myClientId);
      if (idx !== -1) return idx;
    }
    return Math.max(0, Math.min(match.fighters.length - 1, mySlot));
  };

  const findNearestHostile = (
    match: ArenaMatchState,
    mine: ArenaFighterState,
  ): ArenaFighterState | null => {
    let best: ArenaFighterState | null = null;
    let bestDist = Infinity;
    for (const f of match.fighters) {
      if (!f.alive || !isHostileFighter(match, mine, f)) continue;
      const d = Math.hypot(f.x - mine.x, f.z - mine.z);
      if (d < bestDist) {
        bestDist = d;
        best = f;
      }
    }
    return best;
  };

  const readSavedLocalOcriDeck = (): {
    deckId?: string;
    deckName: string;
    sourceName: string;
    cards: Array<{ id?: string; q: string; a: string; tags?: string[]; flipped?: boolean; mastery?: number; reviewCount?: number }>;
  } | null => {
    try {
      const raw = window.localStorage?.getItem(OCRI_LOCAL_DECK_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as {
        deckId?: string;
        deckName?: string;
        sourceName?: string;
        cards?: Array<{ id?: string; q: string; a: string; tags?: string[]; flipped?: boolean; mastery?: number; reviewCount?: number }>;
      };
      if (!parsed || !Array.isArray(parsed.cards) || parsed.cards.length === 0) return null;
      return {
        deckId: parsed.deckId,
        deckName: parsed.deckName || 'Ocrianano Study Deck',
        sourceName: parsed.sourceName || 'Study Notes',
        cards: parsed.cards,
      };
    } catch {
      return null;
    }
  };

  const pushLocalOcriDeckToRoom = () => {
    if (!activeRoom) return;
    const saved = readSavedLocalOcriDeck();
    if (!saved) {
      statusNotice = 'Open Ocrianano in Portal Browser first to load or generate study flashcards.';
      renderHud();
      return;
    }
    sendWs({
      type: 'anki_push_deck',
      roomCode: activeRoom.roomCode,
      deckId: saved.deckId,
      deckName: saved.deckName,
      sourceName: saved.sourceName,
      cards: saved.cards,
      updatedAtMs: Date.now(),
    });
  };

  const studySyncedAnkiCard = (action: { flip?: boolean; rating?: AnkiStudyRating }) => {
    if (!activeRoom || !roomAnkiDeck || roomAnkiDeck.cards.length === 0) return;
    const idx = Math.max(0, Math.min(roomAnkiDeck.cards.length - 1, ankiCardIdx));
    const targetCard = roomAnkiDeck.cards[idx];
    if (!targetCard) return;

    const now = Date.now();
    const nextFlipped = action.flip ? !targetCard.flipped : targetCard.flipped;
    const applied = applyCardStudyUpdateToDeck(
      roomAnkiDeck,
      {
        cardId: targetCard.id,
        deckId: roomAnkiDeck.deckId,
        flipped: nextFlipped,
        rating: action.rating,
        actorName: playerName || 'Duelist',
        updatedAtMs: now,
      },
      now,
    );
    if (applied) {
      roomAnkiDeck = applied.deck;
    }

    sendWs({
      type: 'anki_study_card',
      roomCode: activeRoom.roomCode,
      deckId: roomAnkiDeck.deckId,
      cardId: targetCard.id,
      flipped: nextFlipped,
      rating: action.rating,
      updatedAtMs: now,
    });

    if (mode === 'lobby') {
      refreshLobbyAnkiPanelOnly();
    } else {
      renderCombatAnkiDrawer();
    }
  };

  const exportSyncedRoomAnkiApkg = async () => {
    if (!roomAnkiDeck || roomAnkiDeck.cards.length === 0 || ankiExportBusy) return;
    ankiExportBusy = true;
    if (mode === 'lobby') refreshLobbyAnkiPanelOnly();
    else renderCombatAnkiDrawer();
    try {
      const { buildAnkiApkgBytes } = await import('../ankiExport');
      const res = await buildAnkiApkgBytes({
        deckName: roomAnkiDeck.deckName,
        cards: roomAnkiDeck.cards.map((c) => ({ q: c.q, a: c.a, tags: c.tags })),
      });
      const copy = new Uint8Array(new ArrayBuffer(res.bytes.byteLength));
      copy.set(res.bytes);
      const blob = new Blob([copy], { type: 'application/apkg' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      statusNotice = `Exported ${res.cardCount} synced flashcards to ${res.fileName}`;
    } catch (err) {
      statusNotice = `Anki export failed: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      ankiExportBusy = false;
      if (mode === 'lobby') refreshLobbyAnkiPanelOnly();
      else renderCombatAnkiDrawer();
    }
  };

  const openArenaVfxStudio = async () => {
    if (disposed) return;
    const subj = selectedFaction === 'soul_hall' ? 'soul_hall' : 'human';
    if (vfxEditorModal) {
      vfxEditorModal.open(subj);
      return;
    }
    if (vfxEditorLoading) return;
    vfxEditorLoading = true;
    try {
      const { ParticleVfxEditorModal } = await import('../components/ParticleVfxEditorModal');
      if (disposed) return;
      vfxEditorModal = new ParticleVfxEditorModal({
        mountTarget: stageWrap,
        initialSubject: subj,
      });
      vfxEditorModal.open(subj);
    } catch (err) {
      console.error('Failed to open VFX Studio:', err);
    } finally {
      vfxEditorLoading = false;
    }
  };

  const keysHeld = new Set<string>();
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  const aimPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const aimHitVec = new THREE.Vector3();

  // --- WEBSOCKET CLIENT ---
  let ws: WebSocket | null = null;
  let reconnectTimer: number | null = null;

  const sendWs = (msg: ArenaClientMessage) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // ignore socket send error
    }
  };

  const connectWebSocket = () => {
    if (disposed) return;
    const epoch = connectionEpoch;
    try {
      const url = buildArenaWebSocketUrl(arenaServerOrigin);
      if (!url) throw new Error('Invalid arena server URL.');
      wsStatus = 'connecting';
      ws = new WebSocket(url);

      ws.addEventListener('open', () => {
        if (disposed || epoch !== connectionEpoch) return;
        wsStatus = 'connected';
        pushProfileRegistrationToServer();
        sendWs({ type: 'list_rooms' });
        if (options.initialRoomCode) {
          sendWs({
            type: 'join_room',
            roomCode: options.initialRoomCode.toUpperCase(),
            name: playerName,
            faction: selectedFaction,
            elo: rankedProfile.elo,
            profileId: rankedProfile.profileId,
          });
        }
        renderHud();
      });

      ws.addEventListener('message', (ev) => {
        if (disposed || epoch !== connectionEpoch) return;
        try {
          const msg = JSON.parse(String(ev.data)) as ArenaServerMessage;
          handleServerMessage(msg);
        } catch {
          // ignore malformed payload
        }
      });

      ws.addEventListener('close', () => {
        if (disposed || epoch !== connectionEpoch) return;
        incomingFileTransfers.clear();
        outgoingFileTransfers.clear();
        acceptedFileTransfers.clear();
        completedFileTransfers.clear();
        serverFileAdmission = false;
        wsStatus = 'offline';
        rankedQueueStatus = null;
        renderHud();
        if (reconnectTimer === null) {
          reconnectTimer = window.setTimeout(() => {
            reconnectTimer = null;
            connectWebSocket();
          }, 3000);
        }
      });

      ws.addEventListener('error', () => {
        if (disposed || epoch !== connectionEpoch) return;
        wsStatus = 'offline';
        renderHud();
      });
    } catch {
      wsStatus = 'offline';
      renderHud();
    }
  };

  const switchArenaServer = (rawOrigin: string): void => {
    const normalized = normalizeArenaServerOrigin(rawOrigin, window.location.origin);
    if (!normalized) {
      statusNotice = 'Enter a valid LAN address such as http://192.168.1.20:3000.';
      renderHud();
      return;
    }
    if (!persistArenaServerOrigin(window.localStorage, normalized)) {
      statusNotice = 'This browser could not save the arena server address.';
      renderHud();
      return;
    }
    connectionEpoch += 1;
    arenaServerOrigin = normalized;
    serverAddressDraft = normalized;
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    activeRoom = null;
    rankedQueueStatus = null;
    roomAnkiDeck = null;
    roomAnkiPeerCount = 0;
    writeStoredActiveArenaRoom(null);
    try {
      ws?.close(1000, 'Arena server changed');
    } catch {
      // ignore already-closed sockets
    }
    ws = null;
    wsStatus = 'connecting';
    statusNotice = `Connecting to ${normalized}.`;
    renderHud();
    connectWebSocket();
  };

  function handleServerMessage(msg: ArenaServerMessage): void {
    switch (msg.type) {
      case 'welcome':
        myClientId = msg.clientId;
        serverFileLimit = Number.isSafeInteger(msg.maxFileBytes) && msg.maxFileBytes! > 0 ? Math.min(msg.maxFileBytes!, ARENA_FILE_SHARE_MAX_BYTES) : ARENA_FILE_SHARE_MAX_BYTES;
        serverFileAdmission = msg.fileAdmission === true;
        pushProfileRegistrationToServer();
        break;
      case 'room_list':
        openRooms = msg.rooms;
        renderHud();
        break;
      case 'ranked_queue_status':
        rankedQueueStatus = msg.status.queued ? msg.status : null;
        if (mode === 'lobby') renderHud();
        break;
      case 'elo_profile_updated': {
        rankedProfile = {
          ...rankedProfile,
          profileId: msg.profile.profileId || rankedProfile.profileId,
          displayName: playerName || rankedProfile.displayName,
          elo: msg.profile.elo,
          peakElo: Math.max(rankedProfile.peakElo, msg.profile.peakElo),
          matchesPlayed: Math.max(rankedProfile.matchesPlayed, msg.profile.matchesPlayed),
          wins: Math.max(rankedProfile.wins, msg.profile.wins),
          losses: Math.max(rankedProfile.losses, msg.profile.losses),
          rankTier: msg.profile.rankTier,
          preferredFaction: selectedFaction,
        };
        saveLocalArenaRankedProfile(rankedProfile);
        if (cloudUserSignedIn) {
          void persistArenaRankedProfileToFirestore(rankedProfile).catch(() => {
            // keep local persistence cleanly if cloud write fails
          });
        }
        if (mode === 'lobby') renderHud();
        break;
      }
      case 'ranked_match_found': {
        rankedQueueStatus = null;
        mySlot = msg.yourSlot;
        activeRoom = msg.room;
        selectedMapId = msg.room.mapId;
        selectedMatchMode = msg.room.matchMode;
        selectedMaxPlayers = msg.room.maxPlayers;
        roomAnkiDeck = msg.room.ankiDeck;
        roomAnkiPeerCount = msg.room.ankiPeerCount;
        ankiCardIdx = 0;
        writeStoredActiveArenaRoom(msg.room.roomCode, playerName);
        loadArenaMapVisuals(selectedMapId);
        statusNotice = `Ranked Match Found · ${msg.balanceSummary.summaryText}`;
        if (msg.room.match) {
          mode = 'online_match';
          localMatch = msg.room.match;
          renderHud();
        } else {
          renderHud();
        }
        break;
      }
      case 'room_joined':
        publicRoomDraft=false;
        rankedQueueStatus = null;
        mySlot = msg.yourSlot;
        activeRoom = msg.room;
        selectedMapId = msg.room.mapId;
        selectedMatchMode = msg.room.matchMode;
        selectedMaxPlayers = msg.room.maxPlayers;
        roomAnkiDeck = msg.room.ankiDeck;
        roomAnkiPeerCount = msg.room.ankiPeerCount;
        roomChatMessages = [...loadRoomChatHistory(msg.room.roomCode), ...(msg.room.chatMessages ?? [])].slice(-80);
        saveRoomChatHistory(msg.room.roomCode, roomChatMessages);
        ticTacToe = msg.room.ticTacToe;
        ankiCardIdx = 0;
        writeStoredActiveArenaRoom(msg.room.roomCode, playerName);
        loadArenaMapVisuals(selectedMapId);
        statusNotice = `${msg.room.queueType === 'ranked' ? 'Ranked' : 'Battle'} Room ${msg.room.roomCode} (${msg.room.players.length}/${msg.room.maxPlayers}) · ${msg.room.balanceSummary.summaryText}`;
        if (msg.room.match) {
          mode = 'online_match';
          localMatch = msg.room.match;
          const fighterIdx = msg.room.match.fighters.findIndex((f) => f.id === myClientId);
          if (fighterIdx !== -1) mySlot = fighterIdx;
        }
        renderHud();
        break;
      case 'room_state': {
        // A room update already in flight must not undo a local Leave action.
        if(activeRoom?.roomCode!==msg.room.roomCode || !msg.room.players.some(p=>p.id===myClientId))break;
        activeRoom = msg.room;
        selectedMapId = msg.room.mapId;
        selectedMatchMode = msg.room.matchMode;
        selectedMaxPlayers = msg.room.maxPlayers;
        roomAnkiDeck = msg.room.ankiDeck;
        roomAnkiPeerCount = msg.room.ankiPeerCount;
        roomChatMessages = msg.room.chatMessages ?? roomChatMessages;
        ticTacToe = msg.room.ticTacToe;
        if (roomAnkiDeck && ankiCardIdx >= roomAnkiDeck.cards.length) {
          ankiCardIdx = 0;
        }
        loadArenaMapVisuals(selectedMapId);
        const me = msg.room.players.find((p) => p.id === myClientId);
        if (me) mySlot = me.slot;
        if (msg.room.match) {
          mode = 'online_match';
          localMatch = msg.room.match;
          const fighterIdx = msg.room.match.fighters.findIndex((f) => f.id === myClientId);
          if (fighterIdx !== -1) mySlot = fighterIdx;
        } else if (mode === 'online_match') {
          mode = 'lobby';
          localMatch = null;
        }
        renderHud();
        break;
      }
      case 'room_chat':
        if(!activeRoom)break;
        roomChatMessages = [...roomChatMessages, msg.message].slice(-80);
        if (activeRoom) saveRoomChatHistory(activeRoom.roomCode, roomChatMessages);
        if (activeRoom) activeRoom = { ...activeRoom, chatMessages: roomChatMessages };
        if (mode === 'lobby') renderHud();
        break;
      case 'room_ttt_state':
        if(!activeRoom)break;
        ticTacToe = msg.state;
        if (mode === 'lobby') renderHud();
        break;
      case 'room_file_start':
        if(!activeRoom)break;
        if (!msg.transfer.transferId || incomingFileTransfers.has(msg.transfer.transferId) || msg.transfer.totalChunks !== getArenaFileChunkCount(msg.transfer.size)) break;
        incomingFileTransfers.set(msg.transfer.transferId, {
          name: msg.transfer.name,
          size: msg.transfer.size,
          mime: msg.transfer.mime,
          totalChunks: msg.transfer.totalChunks,
          chunks: Array.from({ length: msg.transfer.totalChunks }),
          received: 0,
          receivedBytes: 0,
        });
        statusNotice = `Receiving ${msg.transfer.name} from ${msg.transfer.senderName}…`;
        if (mode === 'lobby') renderHud();
        break;
      case 'room_file_chunk': {
        const transfer = incomingFileTransfers.get(msg.transferId);
        if (!transfer || transfer.chunks[msg.index] !== undefined) break;
        const bytes = decodeArenaFileChunk(msg.data, msg.index, transfer.size);
        if (!bytes) {
          incomingFileTransfers.delete(msg.transferId);
          statusNotice = `Could not receive ${transfer.name}: invalid file data.`;
          if (mode === 'lobby') renderHud();
          break;
        }
        transfer.chunks[msg.index] = bytes;
        transfer.received += 1;
        transfer.receivedBytes += bytes.byteLength;
        if (transfer.received >= transfer.totalChunks) {
          if (transfer.receivedBytes !== transfer.size || transfer.chunks.some((chunk) => !chunk)) {
            incomingFileTransfers.delete(msg.transferId);
            statusNotice = `Could not receive ${transfer.name}: file size mismatch.`;
            if (mode === 'lobby') renderHud();
            break;
          }
          const blobParts = (transfer.chunks as Uint8Array[]).map((chunk) => chunk.buffer as ArrayBuffer);
          const blob = new Blob(blobParts, { type: transfer.mime || 'application/octet-stream' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = transfer.name;
          document.body.appendChild(a);
          a.click();
          a.remove();
          window.setTimeout(() => URL.revokeObjectURL(url), 1500);
          incomingFileTransfers.delete(msg.transferId);
          statusNotice = `Received ${transfer.name} (${Math.round(transfer.size / 1024 / 1024)} MB).`;
        }
        break;
      }
      case 'room_file_accepted':
        if (outgoingFileTransfers.has(msg.transferId)) acceptedFileTransfers.add(msg.transferId);
        break;
      case 'room_file_complete':
        if (outgoingFileTransfers.has(msg.transferId)) completedFileTransfers.add(msg.transferId);
        break;
      case 'room_file_abort':
        incomingFileTransfers.delete(msg.transferId);
        outgoingFileTransfers.delete(msg.transferId);
        acceptedFileTransfers.delete(msg.transferId);
        completedFileTransfers.delete(msg.transferId);
        statusNotice = msg.reason;
        if (mode === 'lobby') renderHud();
        break;
      case 'match_snapshot':
        if(!activeRoom||!msg.match.fighters.some(f=>f.id===myClientId))break;
        localMatch = msg.match;
        mode = 'online_match';
        if (msg.match.phase === 'finished' && msg.match.eloUpdates) {
          const matchKey = `${activeRoom?.roomCode ?? 'ranked'}:${Math.round(msg.match.elapsedSec * 100)}:${msg.match.fighters.length}`;
          if (lastPersistedMatchKey !== matchKey) {
            lastPersistedMatchKey = matchKey;
            const myIdx = resolveMyFighterIndex(msg.match);
            const mine = msg.match.fighters[myIdx];
            if (mine && mine.kills > 0) {
              rankedProfile = {
                ...rankedProfile,
                kills: rankedProfile.kills + mine.kills,
              };
              saveLocalArenaRankedProfile(rankedProfile);
              if (cloudUserSignedIn) {
                void persistArenaRankedProfileToFirestore(rankedProfile).catch(() => {});
              }
            }
          }
        }
        renderCombatHudOnly();
        break;
      case 'room_closed':
        activeRoom = null;
        roomAnkiDeck = null;
        roomAnkiPeerCount = 0;
        ankiDrawerOpen = false;
        writeStoredActiveArenaRoom(null);
        localMatch = null;
        mode = 'lobby';
        statusNotice = msg.reason;
        renderHud();
        break;
      case 'anki_deck_state':
        if (activeRoom && msg.roomCode === activeRoom.roomCode) {
          roomAnkiDeck = msg.deck;
          roomAnkiPeerCount = msg.peerCount;
          ankiCardIdx = 0;
          if (msg.reason) statusNotice = msg.reason;
          if (mode === 'lobby') {
            refreshLobbyAnkiPanelOnly();
          } else {
            renderCombatAnkiDrawer();
          }
        }
        break;
      case 'anki_card_synced':
        if (
          activeRoom &&
          msg.roomCode === activeRoom.roomCode &&
          roomAnkiDeck &&
          roomAnkiDeck.deckId === msg.deckId
        ) {
          const idx = roomAnkiDeck.cards.findIndex((c) => c.id === msg.card.id);
          if (idx !== -1) {
            roomAnkiDeck.cards[idx] = { ...msg.card, tags: [...msg.card.tags] };
            roomAnkiDeck.revision = msg.revision;
            roomAnkiDeck.lastSyncedBy = msg.actorName;
          }
          roomAnkiPeerCount = msg.peerCount;
          if (mode === 'lobby') {
            refreshLobbyAnkiPanelOnly();
          } else {
            renderCombatAnkiDrawer();
          }
        }
        break;
      case 'error':
        statusNotice = msg.message;
        renderHud();
        break;
    }
  }

  // --- SOLO & 8-PLAYER BRAWL PRACTICE (OFFLINE) ---
  const startPracticeMatch = (fighterCount: 2 | 8) => {
    const aiNamesHuman = ['Lin Xiao', 'Mu Yun', 'Gu Qing', 'Su Lan', 'Tang Zhe', 'Ye Feng', 'Chen Xuan'];
    const aiNamesSoul = ['Elder Wu', 'Reaper Mo', 'Wraith Jin', 'Venerable Yan', 'Shadow Kui', 'Bane Luo', 'Protector Han'];
    const participants: Array<{ id: string; name: string; faction: ArenaFactionId }> = [
      { id: 'solo-player', name: playerName || 'Cultivator', faction: selectedFaction },
    ];

    for (let i = 1; i < fighterCount; i += 1) {
      const botFaction: ArenaFactionId =
        fighterCount === 2
          ? selectedFaction === 'human'
            ? 'soul_hall'
            : 'human'
          : i % 2 === 1
            ? 'soul_hall'
            : 'human';
      const botName =
        fighterCount === 2
          ? botFaction === 'soul_hall'
            ? 'Hall of Soul Elder (Practice)'
            : 'Ascended Duelist (Practice)'
          : botFaction === 'soul_hall'
            ? aiNamesSoul[i % aiNamesSoul.length]
            : aiNamesHuman[i % aiNamesHuman.length];
      participants.push({
        id: `solo-ai-${i}`,
        name: botName,
        faction: botFaction,
      });
    }

    clearMovement();
    clearRoundEffects();
    hasPointerAim = false;
    mySlot = 0;
    activeRoom = null;
    localMatch = createArenaMatchState(selectedMapId, participants, {
      startImmediately: false,
      matchMode: selectedMatchMode,
    });
    mode = 'solo_practice';
    practicePreparing = true;
    practicePrepareAt = performance.now();
    loadArenaMapVisuals(selectedMapId);
    renderHud();
  };

  // --- HUD RENDERING ---
  function renderHud(): void {
    if (disposed) return;

    if (mode === 'lobby') {
      clearMovement();
      clearRoundEffects();
      hasPointerAim = false;
      renderLobbyOverlay();
      return;
    }

    canvasHost.hidden = false;
    renderBattleHudShell();
    renderCombatHudOnly();
  }

  function renderLobbyOverlay(): void {
    canvasHost.hidden = true;
    const priorRoom = renderedRoomCode;
    renderedRoomCode = activeRoom?.roomCode ?? null;
    if(priorRoom!==renderedRoomCode){chatDraft='';incomingFileTransfers.clear();outgoingFileTransfers.clear();acceptedFileTransfers.clear();completedFileTransfers.clear();roomGame=activeRoom?.queueType==='ranked'?'battle':'ttt';}
    const focused = hudLayer.contains(document.activeElement) ? document.activeElement as HTMLInputElement : null;
    const focusedId = focused?.id || '';
    let selection: [number|null,number|null] | null = null;
    if(focused?.tagName==='INPUT') selection=[focused.selectionStart,focused.selectionEnd];
    const scrollTop=hudLayer.querySelector<HTMLElement>('.arena-lobby-card')?.scrollTop??0;
    hudLayer.querySelectorAll<HTMLDetailsElement>('[data-lobby-section]').forEach(details=>{
      const key=details.dataset.lobbySection;if(!key)return;if(details.open)openLobbySections.add(key);else openLobbySections.delete(key);
    });
    const lobbySection=(id:string)=>openLobbySections.has(id)?'open':'';

    const myFactionDef = ARENA_FACTIONS[selectedFaction];
    const inRoom = Boolean(activeRoom);
    const isHost = activeRoom?.hostId === myClientId;
    const roomPlayers = activeRoom?.players ?? [];
    const meInRoom = roomPlayers.find((p) => p.id === myClientId);
    const canStartRoom = Boolean(isHost && roomPlayers.length >= 2);
    const displayedMaxPlayers = activeRoom?.maxPlayers ?? selectedMaxPlayers;
    const displayedMode = activeRoom?.matchMode ?? selectedMatchMode;
    const myTier = getArenaRankTier(rankedProfile.elo);

    hudLayer.innerHTML = `
      <div class="arena-lobby-backdrop">
        <div class="arena-lobby-card">
          <header class="arena-lobby-header">
            <div>
              <p class="arena-kicker">SNAKE CITY · PLAY TOGETHER</p>
              <h1 class="arena-title">Games &amp; rooms</h1>
              <p class="arena-subtitle">Play alone or create a private room for friends on Wi‑Fi.</p>
            </div>
            <div class="arena-header-actions">
              <details class="arena-lobby-disclosure arena-profile-detail" data-lobby-section="profile" ${lobbySection('profile')}><summary>Profile &amp; settings</summary><div class="arena-profile-actions"><div class="arena-elo-summary">
                <strong style="color:${myTier.accentHex}">${rankedProfile.elo} Elo</strong>
                <span> · ${escapeHtml(myTier.label)} · ${rankedProfile.wins}W-${rankedProfile.losses}L</span>
              </div>
              <span class="arena-conn-label">${
                wsStatus === 'connected'
                  ? 'Server Online'
                  : wsStatus === 'connecting'
                    ? 'Connecting...'
                    : 'Offline Practice'
              }</span>
              ${
                isFirebaseReady()
                  ? cloudUserSignedIn
                    ? `<button type="button" class="arena-mini-btn" id="arenaCloudSyncBtn">Sync Elo</button>`
                    : `<button type="button" class="arena-mini-btn" id="arenaCloudSignInBtn">Cloud Sign-In</button>`
                  : ''
              }
              <button type="button" class="arena-btn-ghost" id="arenaViewLadderBtn">${ladderOpen ? 'Hide Ladder' : 'Ranked Ladder'}</button>
              <button type="button" class="arena-btn-secondary" id="arenaVfxEditorBtn">VFX Studio</button>
              </div></details><span class="arena-connection-pill">${wsStatus === 'connected' ? 'Connected' : wsStatus === 'connecting' ? 'Connecting…' : 'Offline'}</span><button type="button" class="arena-btn-ghost" id="arenaExitMenuBtn">Home</button>
            </div>
          </header>

          ${statusNotice ? `<div class="arena-notice">${escapeHtml(statusNotice)}</div>` : ''}

          ${
            ladderOpen
              ? `
                <section class="arena-ladder-panel">
                  <div class="arena-panel-head">
                    <h2>Ranked Battle Arena Elo Ladder</h2>
                    <div class="arena-seg-row">
                      <button type="button" class="arena-mini-btn" id="arenaRefreshLadderBtn" ${ladderLoading ? 'disabled' : ''}>${ladderLoading ? 'Loading...' : 'Refresh'}</button>
                      <button type="button" class="arena-mini-btn" id="arenaCloseLadderBtn">Close</button>
                    </div>
                  </div>
                  ${
                    ladderError
                      ? `<p class="arena-empty-note">${escapeHtml(ladderError)}</p>`
                      : ladderEntries.length === 0
                        ? `<p class="arena-empty-note">${ladderLoading ? 'Fetching ranked standings...' : 'No cloud ranked records inscribed yet. Sign in and finish a Ranked match to claim the #1 throne.'}</p>`
                        : `
                          <div class="arena-ladder-table">
                            ${ladderEntries
                              .map(
                                (entry, idx) => `
                                  <div class="arena-ladder-row ${entry.userId === rankedProfile.profileId ? 'is-me' : ''}">
                                    <span class="arena-standing-rank">#${idx + 1}</span>
                                    <span class="arena-standing-name">${escapeHtml(entry.displayName)}</span>
                                    <span class="arena-standing-fac" style="color:${getArenaRankTier(entry.elo).accentHex}">${escapeHtml(entry.rankTier)}</span>
                                    <span class="arena-standing-num">${entry.elo} Elo · ${entry.wins}W-${entry.losses}L · ${entry.kills} KO</span>
                                  </div>
                                `,
                              )
                              .join('')}
                          </div>
                        `
                  }
                </section>
              `
              : ''
          }

          <div class="arena-lobby-grid">
            <!-- RIGHT: RANKED MATCHMAKING, BALANCED LOBBY (UP TO 8 PLAYERS) & PRACTICE -->
            <section class="arena-panel arena-friends-panel">
              <h2>Play with friends</h2>
              <p class="arena-empty-note">Create a private room, share its code, or enter a friend’s code.</p>
              ${!inRoom?`<label class="arena-simple-name"><span>Your name</span>                <input
                  type="text"
                  id="arenaNameInput"
                  class="arena-input"
                  maxlength="22"
                  placeholder="Your Duelist Name"
                  value="${escapeHtml(playerName)}"
                /></label>`:''}

              ${
                inRoom && activeRoom
                  ? `
                    <div class="arena-room-box">
                      <div class="arena-room-code-row">
                        <div>
                          <span>${activeRoom.queueType === 'ranked' ? 'Ranked Arena Room' : 'Room Code'}</span>
                          <div class="arena-room-submeta">${roomPlayers.length}/${activeRoom.maxPlayers} Warriors · ${activeRoom.matchMode === 'faction' ? 'Faction War' : 'Free-For-All'}</div>
                        </div>
                        <div class="arena-code-share"><strong class="arena-room-code">${escapeHtml(activeRoom.roomCode)}</strong><button type="button" class="arena-mini-btn" id="arenaCopyCodeBtn">Copy code</button></div>
                      </div>
                      <div class="arena-balance-bar" ${roomGame==='battle'?'':'hidden'}>
                        <span class="arena-balance-text">${escapeHtml(activeRoom.balanceSummary.summaryText)}</span>
                        ${
                          isHost && roomPlayers.length >= 2
                            ? `<button type="button" class="arena-mini-btn" id="arenaBalanceLobbyBtn">Auto-Balance</button>`
                            : ''
                        }
                      </div>
                      <div class="arena-roster-grid">
                        ${roomPlayers.map((p) => {
                          const f = ARENA_FACTIONS[p.faction];
                          const isRoomHost = p.id === activeRoom?.hostId;
                          return `
                            <div class="arena-roster-slot">
                              <div>
                                <strong>${escapeHtml(p.name)}</strong>${p.id === myClientId ? ' (You)' : ''}${isRoomHost ? ' · Host' : ''}
                                <div class="arena-roster-faction" style="color:${f.accentCssHex}">${escapeHtml(f.name)}</div>
                              </div>
                              <span class="arena-ready-text ${p.ready ? '' : 'is-waiting'}">${p.ready ? 'READY' : 'PREP'}</span>
                            </div>
                          `;
                        }).join('')}
                      </div>
                      <div class="arena-game-tabs" role="group" aria-label="Choose a room game">
                        ${([['ttt','Tic-Tac-Toe'],['rps','Rock Paper Scissors'],['battle','3D Battle']] as const).map(([id,label])=>`<button type="button" class="arena-game-tab ${roomGame===id?'is-active':''}" data-room-game="${id}" aria-pressed="${roomGame===id}">${label}</button>`).join('')}
                      </div>
                      ${roomGame==='battle'?`<section class="arena-game-play"><h3>3D Battle</h3><p>Choose your fighter and settings below, then ready up. 2–8 players.</p><div class="arena-room-actions">
                        <button type="button" class="arena-btn-primary" id="arenaToggleReadyBtn">${meInRoom?.ready?'Cancel Ready':'Ready for battle'}</button>
                        ${isHost?`<button type="button" class="arena-btn-secondary" id="arenaStartMatchBtn" ${canStartRoom?'':'disabled'}>Start battle</button>`:''}
                      </div></section>`:buildRoomMiniGameMarkup()}
                      <details class="arena-lobby-disclosure" data-lobby-section="chat" ${lobbySection('chat')}><summary>Room chat &amp; sharing · ${roomChatMessages.length} messages</summary>${buildRoomChatBoxMarkup()}</details>
                      <details class="arena-lobby-disclosure" data-lobby-section="flashcards" ${lobbySection('flashcards')}><summary>Shared study cards</summary><div class="arena-anki-lobby-box" id="arenaLobbyAnkiBox">${buildRoomAnkiBoxMarkup()}</div></details>
                      <button type="button" class="arena-btn-ghost" id="arenaLeaveRoomBtn">Leave room</button>
                    </div>
                  `
                  : `
                    <div class="arena-mp-actions">
                      <details class="arena-lobby-disclosure arena-ranked-disclosure" data-lobby-section="ranked" ${rankedQueueStatus?.queued?'open':lobbySection('ranked')}><summary>Ranked matchmaking</summary><div class="arena-ranked-box">
                        <div class="arena-ranked-head">
                          <strong>Ranked Elo Matchmaking</strong>
                          <span class="arena-ranked-meta">${rankedProfile.elo} Elo · ${escapeHtml(myTier.label)}</span>
                        </div>
                        ${
                          rankedQueueStatus?.queued
                            ? `
                              <p class="arena-ranked-status">
                                Queue #${rankedQueueStatus.queuePosition} · ${rankedQueueStatus.compatibleCount}/${rankedQueueStatus.targetPlayers} Ready · ±${rankedQueueStatus.currentTolerance} Elo Window · Avg ${rankedQueueStatus.averageQueueElo} Elo · ${rankedQueueStatus.waitSec}s
                              </p>
                              <button type="button" class="arena-btn-secondary" id="arenaLeaveRankedQueueBtn">
                                Leave Ranked Queue
                              </button>
                            `
                            : `
                              <p class="arena-ranked-status">
                                Dynamically matches &amp; balances up to ${selectedMaxPlayers} warriors by Elo (${selectedMatchMode === 'faction' ? 'Faction War' : 'Free-For-All'}).
                              </p>
                              <button type="button" class="arena-btn-primary" id="arenaJoinRankedQueueBtn" ${wsStatus !== 'connected' ? 'disabled' : ''}>
                                Enter Ranked Queue (${selectedMaxPlayers}P)
                              </button>
                            `
                        }
                      </div></details>

                      <label class="arena-public-choice"><input type="checkbox" id="arenaPublicRoom" ${publicRoomDraft?'checked':''} /> List my room publicly on this server</label>
                      <button type="button" class="arena-btn-secondary" id="arenaCreateRoomBtn" ${wsStatus !== 'connected' || rankedQueueStatus?.queued ? 'disabled' : ''}>
                        Create room
                      </button>
                      <div class="arena-join-row">
                        <input type="text" id="arenaJoinCodeInput" class="arena-input" maxlength="8" placeholder="Enter room code" aria-label="Room code" value="${escapeHtml(joinCodeInput)}" />
                        <button type="button" class="arena-btn-secondary" id="arenaJoinRoomBtn" ${wsStatus !== 'connected' || rankedQueueStatus?.queued ? 'disabled' : ''}>Join</button>
                      </div>

                      <details class="arena-lobby-disclosure" data-lobby-section="public" ${lobbySection('public')}><summary>Public rooms (${openRooms.length})</summary><div class="arena-open-rooms-head">
                        <span>Live Open Rooms (${openRooms.length})</span>
                        <button type="button" class="arena-mini-btn" id="arenaRefreshRoomsBtn" ${wsStatus !== 'connected' ? 'disabled' : ''}>Refresh</button>
                      </div>
                      <div class="arena-open-rooms-list">
                        ${
                          openRooms.length === 0
                            ? '<p class="arena-empty-note">No public rooms right now. Create a private room or join by code.</p>'
                            : openRooms
                                .map(
                                  (r) => `
                                    <div class="arena-open-room-row">
                                      <div>
                                        <strong>${escapeHtml(r.hostName)}</strong> · ${escapeHtml(ARENA_MAPS[r.mapId].name)}
                                        <div class="arena-open-room-meta">${r.matchMode === 'faction' ? 'Faction War' : 'Free-For-All'} · ~${r.averageElo ?? 1200} Elo · Code ${escapeHtml(r.roomCode)} · ${r.playerCount}/${r.maxPlayers}</div>
                                      </div>
                                      <button type="button" class="arena-mini-btn" data-join-code="${escapeHtml(r.roomCode)}" ${r.playerCount >= r.maxPlayers || r.phase === 'fighting' || r.phase === 'countdown' || rankedQueueStatus?.queued ? 'disabled' : ''}>
                                        ${r.playerCount >= r.maxPlayers ? 'Full' : r.phase === 'fighting' || r.phase === 'countdown' ? 'In Battle' : 'Join'}
                                      </button>
                                    </div>
                                  `,
                                )
                                .join('')
                        }
                      </div></details>

                      <div class="arena-practice-divider">
                        <div class="arena-practice-grid">
                          <button type="button" class="arena-btn-practice" id="arenaSoloPracticeBtn">
                            Solo practice · 1v1
                          </button>
                          <button type="button" class="arena-btn-practice" id="arenaEightPracticeBtn">
                            Solo practice · 8 fighters
                          </button>
                        </div>
                      </div>
                    </div>
                  `
              }
              <details class="arena-lobby-disclosure" data-lobby-section="connection" ${lobbySection('connection')}><summary>Connection &amp; Wi-Fi server</summary><div class="arena-server-connect">
                <div class="arena-control-label">Battle server</div>
                <div class="arena-join-row">
                  <input type="url" id="arenaServerUrlInput" class="arena-input" value="${escapeHtml(serverAddressDraft)}" placeholder="http://192.168.1.20:3000" aria-label="Battle server address" />
                  <button type="button" class="arena-btn-secondary" id="arenaApplyServerBtn">Connect</button>
                </div>
                <small class="arena-empty-note">Use your host computer's LAN address for Wi‑Fi or hotspot play. The host must run SnakeCity with its WebSocket origin allowlist configured.</small>
              </div></details>

              <details class="arena-lobby-disclosure" data-lobby-section="rules" ${lobbySection('rules')}><summary>Battle settings · ${displayedMaxPlayers} players</summary><div class="arena-mode-controls">
                <div class="arena-control-group">
                  <span class="arena-control-label">Battle Rule</span>
                  <div class="arena-seg-row">
                    <button type="button" class="arena-seg-btn ${displayedMode === 'ffa' ? 'is-active' : ''}" data-mode-pick="ffa" ${(inRoom && !isHost) || rankedQueueStatus?.queued ? 'disabled' : ''}>
                      Free-For-All
                    </button>
                    <button type="button" class="arena-seg-btn ${displayedMode === 'faction' ? 'is-active' : ''}" data-mode-pick="faction" ${(inRoom && !isHost) || rankedQueueStatus?.queued ? 'disabled' : ''}>
                      Faction War
                    </button>
                  </div>
                </div>
                <div class="arena-control-group">
                  <span class="arena-control-label">Lobby Size</span>
                  <div class="arena-seg-row">
                    ${([2, 4, 6, 8] as const)
                      .map(
                        (cap) => `
                          <button type="button" class="arena-seg-btn ${displayedMaxPlayers === cap ? 'is-active' : ''}" data-cap-pick="${cap}" ${(inRoom && (!isHost || cap < roomPlayers.length)) || rankedQueueStatus?.queued ? 'disabled' : ''}>
                            ${cap}P
                          </button>
                        `,
                      )
                      .join('')}
                  </div>
                </div>
              </div></details>

            </section>
            <details class="arena-lobby-disclosure arena-fighter-disclosure" data-lobby-section="fighters" ${lobbySection('fighters')}><summary>Customize fighter &amp; arena</summary><div class="arena-advanced-grid">            <!-- LEFT: FACTION & DEFINITE SKILLS -->
            <section class="arena-panel">
              <div class="arena-panel-head">
                <h2>Choose your fighter</h2>

              </div>

              <div class="arena-faction-tabs">
                ${(['human', 'soul_hall'] as const)
                  .map((fid) => {
                    const f = ARENA_FACTIONS[fid];
                    const active = selectedFaction === fid;
                    return `
                      <button type="button" class="arena-faction-card ${active ? 'is-active' : ''}" data-faction-pick="${fid}">
                        <div class="arena-faction-name" style="color:${f.accentCssHex}">${escapeHtml(f.name)}</div>
                        <div class="arena-faction-sub">${escapeHtml(f.subtitle)}</div>
                        <div class="arena-faction-stats">${f.maxHp} HP · ${f.moveSpeed.toFixed(1)} Speed · ${f.resourceName}</div>
                      </button>
                    `;
                  })
                  .join('')}
              </div>

              <div class="arena-skills-preview">
                <h3>${escapeHtml(myFactionDef.name)} — Definite Skills</h3>
                <div class="arena-skill-list">
                  ${myFactionDef.skills
                    .map(
                      (sk) => `
                        <div class="arena-skill-row">
                          <span class="arena-skill-key" style="border-color:${sk.accentHex};color:${sk.accentHex}">${escapeHtml(sk.keyLabel)}</span>
                          <div>
                            <div class="arena-skill-title">${escapeHtml(sk.name)} <span>(${sk.damage} dmg · ${sk.cooldownSec}s CD${sk.cost > 0 ? ` · ${sk.cost} ${myFactionDef.resourceName}` : ''})</span></div>
                            <div class="arena-skill-desc">${escapeHtml(sk.summary)}</div>
                          </div>
                        </div>
                      `,
                    )
                    .join('')}
                  <div class="arena-skill-row">
                    <span class="arena-skill-key">Shift / RMB</span>
                    <div>
                      <div class="arena-skill-title">${escapeHtml(myFactionDef.guardName)}</div>
                      <div class="arena-skill-desc">${escapeHtml(myFactionDef.guardSummary)}</div>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            <!-- CENTER: SELECTABLE BATTLE MAPS -->
            <section class="arena-panel">
              <h2>Choose an arena</h2>
              <label class="arena-graphics-label" for="arenaGraphicsPreference">Graphics quality</label>
              <select id="arenaGraphicsPreference" class="arena-graphics-select">
                <option value="auto" ${graphicsPreference==='auto'?'selected':''}>Auto (recommended)</option>
                <option value="smooth" ${graphicsPreference==='smooth'?'selected':''}>Smooth</option>
                <option value="cinematic" ${graphicsPreference==='cinematic'?'selected':''}>Cinematic</option>
              </select>
              <p class="arena-map-desc">Smooth reduces render resolution, terrain detail and effects. Both modes use PBR textures.</p>
              <div class="arena-map-list">
                ${ARENA_MAP_ORDER.map((mid) => {
                  const m = ARENA_MAPS[mid];
                  const active = selectedMapId === mid;
                  const disabled = (inRoom && !isHost) || Boolean(rankedQueueStatus?.queued);
                  return `
                    <button type="button" class="arena-map-card ${active ? 'is-active' : ''}" data-map-pick="${mid}" ${disabled ? 'disabled' : ''}>
                      <div class="arena-map-title">${escapeHtml(m.name)}</div>
                      <div class="arena-map-meta">${escapeHtml(m.tagline)} · ${m.arenaRadius * 2}m Field</div>
                      <div class="arena-map-desc">${escapeHtml(m.description)}</div>
                    </button>
                  `;
                }).join('')}
              </div>
            </section>

</div></details>
          </div>
        </div>
      </div>
    `;

    hudLayer.querySelectorAll<HTMLDetailsElement>('[data-lobby-section]').forEach(details=>{
      details.addEventListener('toggle',()=>{if(!details.isConnected)return;const key=details.dataset.lobbySection;if(!key)return;if(details.open)openLobbySections.add(key);else openLobbySections.delete(key);});
    });
    hudLayer.querySelectorAll<HTMLButtonElement>('[data-room-game]').forEach(button=>button.addEventListener('click',()=>{
      const game=button.dataset.roomGame;
      if(game==='ttt'||game==='rps'||game==='battle'){roomGame=game;renderHud();}
    }));
    hudLayer.querySelector<HTMLSelectElement>('#arenaGraphicsPreference')?.addEventListener('change',event=>{
      graphicsPreference=parseArenaGraphicsPreference((event.currentTarget as HTMLSelectElement).value);
      try{localStorage.setItem(ARENA_GRAPHICS_STORAGE_KEY,graphicsPreference);}catch{}
    });
    hudLayer.querySelector<HTMLInputElement>('#arenaPublicRoom')?.addEventListener('change',event=>{publicRoomDraft=(event.currentTarget as HTMLInputElement).checked;});
    hudLayer.querySelector<HTMLInputElement>('#arenaServerUrlInput')?.addEventListener('input',event=>{serverAddressDraft=(event.currentTarget as HTMLInputElement).value;});
    hudLayer.querySelector<HTMLInputElement>('#arenaRoomChatInput')?.addEventListener('input',event=>{chatDraft=(event.currentTarget as HTMLInputElement).value;});
    hudLayer.querySelector('#arenaCopyCodeBtn')?.addEventListener('click',async()=>{
      if(!activeRoom)return;
      try{await navigator.clipboard.writeText(activeRoom.roomCode);statusNotice='Room code copied. Share it with your friend.';}
      catch{statusNotice='Copy the room code shown above.';}
      renderHud();
    });
    const card=hudLayer.querySelector<HTMLElement>('.arena-lobby-card');
    if(card&&priorRoom===renderedRoomCode)card.scrollTop=scrollTop;
    if(focusedId&&priorRoom===renderedRoomCode){
      const replacement=Array.from(hudLayer.querySelectorAll<HTMLInputElement>('input')).find(e=>e.id===focusedId);
      if(replacement&&replacement.getClientRects().length){
        replacement.focus({preventScroll:true});
        if(selection&&selection[0]!==null&&selection[1]!==null){try{replacement.setSelectionRange(selection[0],selection[1]);}catch{}}
      }
    }

    hudLayer.querySelector('#arenaVfxEditorBtn')?.addEventListener('click', () => {
      void openArenaVfxStudio();
    });
    hudLayer.querySelector('#arenaExitMenuBtn')?.addEventListener('click', options.onExitToMenu);

    hudLayer.querySelector('#arenaViewLadderBtn')?.addEventListener('click', () => {
      ladderOpen = !ladderOpen;
      if (ladderOpen) {
        void refreshRankedLadder();
      } else {
        renderHud();
      }
    });
    hudLayer.querySelector('#arenaCloseLadderBtn')?.addEventListener('click', () => {
      ladderOpen = false;
      renderHud();
    });
    hudLayer.querySelector('#arenaRefreshLadderBtn')?.addEventListener('click', () => {
      void refreshRankedLadder();
    });

    hudLayer.querySelector('#arenaCloudSignInBtn')?.addEventListener('click', () => {
      void signInWithGooglePopup()
        .then(() => {
          statusNotice = 'Signed in with Google. Ranked Elo will sync to the cloud ladder.';
          renderHud();
        })
        .catch((err) => {
          statusNotice = err instanceof Error ? err.message : 'Google Sign-In canceled.';
          renderHud();
        });
    });

    hudLayer.querySelector('#arenaCloudSyncBtn')?.addEventListener('click', () => {
      void persistArenaRankedProfileToFirestore(rankedProfile)
        .then((saved) => {
          rankedProfile = saved;
          statusNotice = `Synced ${saved.elo} Elo (${saved.rankTier}) to cloud ladder.`;
          renderHud();
        })
        .catch((err) => {
          statusNotice = err instanceof Error ? err.message : 'Cloud Elo sync failed.';
          renderHud();
        });
    });

    const nameInp = hudLayer.querySelector<HTMLInputElement>('#arenaNameInput');
    nameInp?.addEventListener('input', () => {
      playerName = nameInp.value.slice(0, 22);
      rankedProfile = { ...rankedProfile, displayName: playerName || 'Cultivator' };
      saveLocalArenaRankedProfile(rankedProfile);
    });

    const joinInp = hudLayer.querySelector<HTMLInputElement>('#arenaJoinCodeInput');
    joinInp?.addEventListener('input', () => {
      joinCodeInput = joinInp.value.toUpperCase();
    });

    hudLayer.querySelector('#arenaApplyServerBtn')?.addEventListener('click', () => {
      const input = hudLayer.querySelector<HTMLInputElement>('#arenaServerUrlInput');
      switchArenaServer(input?.value ?? '');
    });

    hudLayer.querySelectorAll<HTMLButtonElement>('[data-faction-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fid = btn.dataset.factionPick as ArenaFactionId;
        if (fid === 'human' || fid === 'soul_hall') {
          selectedFaction = fid;
          rankedProfile = { ...rankedProfile, preferredFaction: fid };
          saveLocalArenaRankedProfile(rankedProfile);
          if (activeRoom) {
            sendWs({ type: 'update_selection', faction: fid });
          }
          renderHud();
        }
      });
    });

    hudLayer.querySelectorAll<HTMLButtonElement>('[data-map-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mid = btn.dataset.mapPick as ArenaMapId;
        if (ARENA_MAPS[mid]) {
          selectedMapId = mid;
          loadArenaMapVisuals(mid);
          if (activeRoom && isHost) {
            sendWs({ type: 'update_selection', mapId: mid });
          }
          renderHud();
        }
      });
    });

    hudLayer.querySelectorAll<HTMLButtonElement>('[data-mode-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = btn.dataset.modePick as ArenaMatchMode;
        if (m === 'ffa' || m === 'faction') {
          selectedMatchMode = m;
          if (activeRoom && isHost) {
            sendWs({ type: 'update_selection', matchMode: m });
          }
          renderHud();
        }
      });
    });

    hudLayer.querySelectorAll<HTMLButtonElement>('[data-cap-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cap = Number(btn.dataset.capPick);
        if (Number.isInteger(cap) && cap >= 2 && cap <= MAX_ARENA_PLAYERS) {
          selectedMaxPlayers = cap;
          if (activeRoom && isHost) {
            sendWs({ type: 'update_selection', maxPlayers: cap });
          }
          renderHud();
        }
      });
    });

    hudLayer.querySelector('#arenaJoinRankedQueueBtn')?.addEventListener('click', () => {
      statusNotice = '';
      const user = auth?.currentUser;
      if (!user?.emailVerified) {
        statusNotice = 'Verify your Google account to join ranked matchmaking.';
        renderHud();
        return;
      }
      void pushProfileRegistrationToServer().then(() => sendWs({
        type: 'join_ranked_queue',
        name: playerName || 'Cultivator',
        faction: selectedFaction,
        matchMode: selectedMatchMode,
        targetPlayers: selectedMaxPlayers,
        preferredMapId: selectedMapId,
        elo: rankedProfile.elo,
        profileId: rankedProfile.profileId,
        matchesPlayed: rankedProfile.matchesPlayed,
        wins: rankedProfile.wins,
        losses: rankedProfile.losses,
      }));
    });

    hudLayer.querySelector('#arenaLeaveRankedQueueBtn')?.addEventListener('click', () => {
      sendWs({ type: 'leave_ranked_queue' });
    });

    hudLayer.querySelector('#arenaBalanceLobbyBtn')?.addEventListener('click', () => {
      sendWs({ type: 'balance_lobby' });
    });

    hudLayer.querySelector('#arenaCreateRoomBtn')?.addEventListener('click', () => {
      sendWs({
        type: 'create_room',
        name: playerName || 'Cultivator',
        faction: selectedFaction,
        mapId: selectedMapId,
        isPublic: hudLayer.querySelector<HTMLInputElement>('#arenaPublicRoom')?.checked ?? false,
        maxPlayers: selectedMaxPlayers,
        matchMode: selectedMatchMode,
        elo: rankedProfile.elo,
        profileId: rankedProfile.profileId,
      });
    });

    hudLayer.querySelector('#arenaJoinRoomBtn')?.addEventListener('click', () => {
      const code = joinCodeInput.trim().toUpperCase();
      if (!code) {
        statusNotice = 'Enter a room code to join a battle room.';
        renderHud();
        return;
      }
      sendWs({
        type: 'join_room',
        roomCode: code,
        name: playerName || 'Challenger',
        faction: selectedFaction,
        elo: rankedProfile.elo,
        profileId: rankedProfile.profileId,
      });
    });

    hudLayer.querySelector('#arenaRefreshRoomsBtn')?.addEventListener('click', () => {
      sendWs({ type: 'list_rooms' });
    });

    hudLayer.querySelectorAll<HTMLButtonElement>('[data-join-code]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const code = btn.dataset.joinCode;
        if (!code) return;
        sendWs({
          type: 'join_room',
          roomCode: code,
          name: playerName || 'Challenger',
          faction: selectedFaction,
          elo: rankedProfile.elo,
          profileId: rankedProfile.profileId,
        });
      });
    });

    hudLayer.querySelector('#arenaToggleReadyBtn')?.addEventListener('click', () => {
      sendWs({ type: 'update_selection', ready: !meInRoom?.ready });
    });

    hudLayer.querySelector('#arenaStartMatchBtn')?.addEventListener('click', () => {
      sendWs({ type: 'start_match' });
    });

    hudLayer.querySelector('#arenaLeaveRoomBtn')?.addEventListener('click', () => {
      sendWs({ type: 'leave_room' });
      activeRoom = null;
      roomAnkiDeck = null;
      roomAnkiPeerCount = 0;
      writeStoredActiveArenaRoom(null);
      statusNotice = '';
      renderHud();
    });

    bindAnkiStudyBoxEvents(hudLayer.querySelector('#arenaLobbyAnkiBox'));
    bindRoomMiniGameEvents(hudLayer);

    hudLayer.querySelector('#arenaRoomChatForm')?.addEventListener('submit', (event) => {
      event.preventDefault();
      const input = hudLayer.querySelector<HTMLInputElement>('#arenaRoomChatInput');
      const text = input?.value.trim() ?? '';
      if (!text) return;
      sendWs({ type: 'room_chat', text });
      chatDraft='';
      if (input) input.value = '';
    });
    hudLayer.querySelector('#arenaRoomPokeBtn')?.addEventListener('click', () => {
      sendWs({ type: 'room_poke', targetId: activeRoom?.hostId ?? '' });
    });
    hudLayer.querySelector('#arenaRoomFileBtn')?.addEventListener('click', () => {
      const picker = document.createElement('input');
      picker.type = 'file';
      picker.onchange = () => {
        const file = picker.files?.[0];
        if (file) void sendRoomFile(file);
      };
      picker.click();
    });

    hudLayer.querySelector('#arenaSoloPracticeBtn')?.addEventListener('click', () => {
      startPracticeMatch(2);
    });
    hudLayer.querySelector('#arenaEightPracticeBtn')?.addEventListener('click', () => {
      startPracticeMatch(8);
    });
  }

  async function sendRoomFile(file: File): Promise<void> {
    if (!activeRoom || wsStatus !== 'connected') {
      statusNotice = 'Connect to a room before sharing a file.';
      renderHud();
      return;
    }
    if (file.size <= 0 || file.size > serverFileLimit) {
      statusNotice = `Room sharing supports files up to ${(serverFileLimit / 1048576).toFixed(serverFileLimit % 1048576 ? 2 : 0)} MB on this server.`;
      renderHud();
      return;
    }
    const chunkSize = ARENA_FILE_CHUNK_BYTES;
    const totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));
    const transferId = `${myClientId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const admissionRequired = serverFileAdmission;
    const transferSocket = ws;
    const transferRoom = activeRoom.roomCode;
    const stillActive = () => activeRoom?.roomCode===transferRoom&&outgoingFileTransfers.has(transferId) && !disposed && ws === transferSocket && ws?.readyState === WebSocket.OPEN;
    const waitForTransfer = async (set: Set<string>, timeoutMs: number): Promise<boolean> => {
      const deadline = performance.now() + timeoutMs;
      while (stillActive() && !set.has(transferId) && performance.now() < deadline) {
        await new Promise(resolve => window.setTimeout(resolve, 25));
      }
      return stillActive() && set.has(transferId);
    };
    outgoingFileTransfers.add(transferId);
    try {
      sendWs({ type: 'room_file_start', transferId, name: file.name, size: file.size, mime: file.type || 'application/octet-stream', totalChunks });
      if (admissionRequired && !(await waitForTransfer(acceptedFileTransfers, 5000))) {
        if (stillActive()) { statusNotice = 'File transfer was not accepted by the server.'; renderHud(); }
        return;
      }
      for (let index = 0; index < totalChunks; index += 1) {
        if (!stillActive() || !transferSocket) return;
        while (stillActive() && transferSocket.bufferedAmount > 2 * 1024 * 1024) await new Promise((resolve) => window.setTimeout(resolve, 25));
        if (!stillActive()) return;
        const bytes = new Uint8Array(await file.slice(index * chunkSize, Math.min(file.size, (index + 1) * chunkSize)).arrayBuffer());
        if (!stillActive()) return;
        sendWs({ type: 'room_file_chunk', transferId, index, data: encodeBase64(bytes) });
        statusNotice = `Sharing ${file.name} · ${Math.round(((index + 1) / totalChunks) * 100)}%`;
        if (mode === 'lobby') renderHud();
        // Stay below the server's shared 18-message/second client budget.
        if (index + 1 < totalChunks) await new Promise(resolve => window.setTimeout(resolve, 90));
      }
      if (admissionRequired && !(await waitForTransfer(completedFileTransfers, 10000))) {
        if (stillActive()) { statusNotice = 'File transfer was not confirmed by the server.'; renderHud(); }
        return;
      }
      statusNotice = admissionRequired ? `Sent ${file.name} through the room server.` : `Sent ${file.name} to the server; delivery unconfirmed.`;
      if (mode === 'lobby') renderHud();
    } finally {
      outgoingFileTransfers.delete(transferId);
      acceptedFileTransfers.delete(transferId);
      completedFileTransfers.delete(transferId);
    }
  }

  function encodeBase64(bytes: Uint8Array): string {
    let binary = '';
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) binary += String.fromCharCode(...bytes.subarray(i, i + step));
    return btoa(binary);
  }

  function buildRoomAnkiBoxMarkup(): string {
    const deck = roomAnkiDeck;
    const savedLocal = readSavedLocalOcriDeck();
    if (!deck || deck.cards.length === 0) {
      return `
        <div class="arena-anki-head">
          <span class="arena-anki-title">Ocrianano Anki Sync</span>
          <span class="arena-anki-badge">${roomAnkiPeerCount} in room</span>
        </div>
        <p class="arena-empty-note">Open Ocrianano and enter room code <strong>${escapeHtml(activeRoom?.roomCode || '')}</strong> to sync flashcards live via WebSocket.</p>
        ${
          savedLocal
            ? `<button type="button" class="arena-mini-btn" id="arenaPushLocalOcriBtn">Sync Saved Deck (${savedLocal.cards.length} cards)</button>`
            : ''
        }
      `;
    }
    const safeIdx = Math.max(0, Math.min(deck.cards.length - 1, ankiCardIdx));
    const card = deck.cards[safeIdx];
    const stats = computeDeckMasteryStats(deck);
    return `
      <div class="arena-anki-head">
        <div>
          <div class="arena-anki-title">${escapeHtml(deck.deckName)}</div>
          <div class="arena-anki-sub">WS Synced (${roomAnkiPeerCount} connected) · ${stats.mastered}/${stats.total} mastered · Rev ${deck.revision}</div>
        </div>
        <button type="button" class="arena-mini-btn" id="arenaAnkiExportBtn" ${ankiExportBusy ? 'disabled' : ''}>${ankiExportBusy ? 'Exporting...' : '.apkg'}</button>
      </div>
      <div class="arena-anki-card ${card.flipped ? 'is-flipped' : ''}" id="arenaAnkiStudyCard">
        <div class="arena-anki-card-meta">
          <span>Card ${safeIdx + 1} / ${deck.cards.length}</span>
          <span>★ ${card.mastery}/5${card.lastReviewedBy ? ` · ${escapeHtml(card.lastReviewedBy)}` : ''}</span>
        </div>
        <div class="arena-anki-card-body">${escapeHtml(card.flipped ? card.a : card.q)}</div>
        <div class="arena-anki-card-hint">${card.flipped ? 'Answer shown · Click card to show prompt' : 'Click card to reveal answer'}</div>
      </div>
      <div class="arena-anki-controls">
        <button type="button" class="arena-mini-btn" id="arenaAnkiPrevBtn">← Prev</button>
        <div class="arena-anki-rate-group">
          <button type="button" class="arena-mini-btn is-rate-again" data-arena-anki-rate="again">Again</button>
          <button type="button" class="arena-mini-btn is-rate-good" data-arena-anki-rate="good">Good</button>
          <button type="button" class="arena-mini-btn is-rate-easy" data-arena-anki-rate="easy">Easy</button>
        </div>
        <button type="button" class="arena-mini-btn" id="arenaAnkiNextBtn">Next →</button>
      </div>
    `;
  }

  function buildRoomChatBoxMarkup(): string {
    const messages = roomChatMessages.slice(-8);
    return `
      <div class="arena-room-chat-box">
        <div class="arena-anki-head"><span class="arena-anki-title">Room Chat &amp; Sharing</span><span class="arena-anki-badge">${activeRoom?.players.length ?? 0} nearby</span></div>
        <div class="arena-room-chat-log">${messages.length === 0 ? '<p class="arena-empty-note">Say hello, poke a mate, or share a large file offer.</p>' : messages.map((m) => `<div class="arena-room-chat-message"><strong>${escapeHtml(m.senderName)}</strong><span>${escapeHtml(m.text)}</span></div>`).join('')}</div>
        <form id="arenaRoomChatForm" class="arena-room-chat-form"><input id="arenaRoomChatInput" class="arena-input" maxlength="600" placeholder="Message the room…" value="${escapeHtml(chatDraft)}"/><button type="submit" class="arena-mini-btn">Send</button><button type="button" class="arena-mini-btn" id="arenaRoomPokeBtn">Poke</button><button type="button" class="arena-mini-btn" id="arenaRoomFileBtn">Share File</button></form>
      </div>
    `;
  }

  function buildRoomMiniGameMarkup(): string {
    const canClaimO = !ticTacToe.oPlayerId && ticTacToe.nextPlayerId === null && ticTacToe.xPlayerId !== myClientId;
    const canMove = ticTacToe.nextPlayerId === myClientId || canClaimO;
    const board = ticTacToe.board.map((mark, index) => `<button type="button" class="arena-ttt-cell" data-ttt-index="${index}" aria-label="Row ${Math.floor(index / 3) + 1}, column ${index % 3 + 1}${mark ? `, ${mark}` : ', empty'}" ${mark || ticTacToe.winnerId || ticTacToe.draw || !canMove ? 'disabled' : ''}>${mark ?? ''}</button>`).join('');
    const status = ticTacToe.winnerId ? `Winner: ${ticTacToe.winnerId === myClientId ? 'you' : 'room mate'}` : ticTacToe.draw ? 'Draw game' : ticTacToe.nextPlayerId === myClientId ? 'Your turn' : 'Waiting for a room mate';
    const rps = activeRoom?.rockPaperScissors;
    const result = rps?.revealed ? (rps.draw ? 'Draw' : rps.winnerId === myClientId ? 'You win' : 'Round complete') : rps?.submittedPlayerIds.includes(myClientId) ? 'Choice locked · waiting for a friend' : 'Choose secretly · first two players';
    const reveal = rps?.revealed?.map((entry) => `${entry.playerId === myClientId ? 'You' : escapeHtml(activeRoom?.players.find((player) => player.id === entry.playerId)?.name ?? 'Friend')}: ${entry.choice}`).join(' · ') ?? '';
    const disabled = Boolean(rps?.revealed || rps?.submittedPlayerIds.includes(myClientId) || (rps?.submittedPlayerIds.length ?? 0) >= 2);
    return `<section class="arena-games-hub" aria-label="Room games"><h3>Games with friends</h3><p class="arena-empty-note">Play in this room over your connected server. Two players per game.</p>${roomGame==='ttt'?`<div class="arena-ttt"><div class="arena-anki-head"><span class="arena-anki-title">Tic-Tac-Toe</span><span class="arena-anki-badge">${status}</span></div><div class="arena-ttt-board">${board}</div><button type="button" class="arena-mini-btn" id="arenaTttResetBtn" ${activeRoom?.hostId === myClientId ? '' : 'disabled'}>Reset game</button></div>`:`<div class="arena-ttt"><div class="arena-anki-head"><span class="arena-anki-title">Rock Paper Scissors</span><span class="arena-anki-badge">${result}</span></div><p class="arena-empty-note">${reveal}</p><div class="arena-anki-controls">${(['rock', 'paper', 'scissors'] as const).map((choice) => `<button type="button" class="arena-mini-btn" data-rps-choice="${choice}" ${disabled ? 'disabled' : ''}>${choice}</button>`).join('')}</div><button type="button" class="arena-mini-btn" id="arenaRpsResetBtn" ${activeRoom?.hostId === myClientId ? '' : 'disabled'}>New round</button></div>`}</section>`;
  }

  function bindRoomMiniGameEvents(container: Element | null): void {
    if (!container) return;
    container.querySelectorAll<HTMLButtonElement>('[data-ttt-index]').forEach((button) => {
      button.addEventListener('click', () => {
        const index = Number(button.dataset.tttIndex);
        if (Number.isInteger(index)) sendWs({ type: 'room_ttt_move', index });
      });
    });
    container.querySelectorAll<HTMLButtonElement>('[data-rps-choice]').forEach((button) => {
      button.addEventListener('click', () => {
        const choice = button.dataset.rpsChoice;
        if (choice === 'rock' || choice === 'paper' || choice === 'scissors') sendWs({ type: 'room_rps_choose', choice });
      });
    });
    container.querySelector('#arenaRpsResetBtn')?.addEventListener('click', () => sendWs({ type: 'room_rps_reset' }));
    container.querySelector('#arenaTttResetBtn')?.addEventListener('click', () => sendWs({ type: 'room_ttt_reset' }));
  }

  function bindAnkiStudyBoxEvents(container: Element | null): void {
    if (!container) return;
    container.querySelector('#arenaPushLocalOcriBtn')?.addEventListener('click', pushLocalOcriDeckToRoom);
    container.querySelector('#arenaAnkiExportBtn')?.addEventListener('click', () => {
      void exportSyncedRoomAnkiApkg();
    });
    container.querySelector('#arenaAnkiStudyCard')?.addEventListener('click', () => {
      studySyncedAnkiCard({ flip: true });
    });
    container.querySelector('#arenaAnkiPrevBtn')?.addEventListener('click', () => {
      if (!roomAnkiDeck || roomAnkiDeck.cards.length === 0) return;
      ankiCardIdx = (ankiCardIdx - 1 + roomAnkiDeck.cards.length) % roomAnkiDeck.cards.length;
      if (mode === 'lobby') refreshLobbyAnkiPanelOnly();
      else renderCombatAnkiDrawer();
    });
    container.querySelector('#arenaAnkiNextBtn')?.addEventListener('click', () => {
      if (!roomAnkiDeck || roomAnkiDeck.cards.length === 0) return;
      ankiCardIdx = (ankiCardIdx + 1) % roomAnkiDeck.cards.length;
      if (mode === 'lobby') refreshLobbyAnkiPanelOnly();
      else renderCombatAnkiDrawer();
    });
    container.querySelectorAll<HTMLButtonElement>('[data-arena-anki-rate]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const rating = btn.dataset.arenaAnkiRate as AnkiStudyRating;
        if (rating) studySyncedAnkiCard({ rating });
      });
    });
  }

  function refreshLobbyAnkiPanelOnly(): void {
    const box = hudLayer.querySelector('#arenaLobbyAnkiBox');
    if (!box) return;
    box.innerHTML = buildRoomAnkiBoxMarkup();
    bindAnkiStudyBoxEvents(box);
  }

  function renderCombatAnkiDrawer(): void {
    const btn = hudLayer.querySelector<HTMLButtonElement>('#arenaAnkiDrawerToggleBtn');
    if (btn) {
      const count = roomAnkiDeck?.cards.length ?? 0;
      btn.textContent = count > 0 ? `Anki (${count})` : 'Anki Sync';
    }
    const drawer = hudLayer.querySelector<HTMLElement>('#arenaCombatAnkiDrawer');
    if (!drawer) return;
    drawer.classList.toggle('hidden', !ankiDrawerOpen);
    if (!ankiDrawerOpen) return;
    drawer.innerHTML = `
      <div class="arena-anki-drawer-top">
        <strong>Room ${escapeHtml(activeRoom?.roomCode || '')} · Live Ocrianano Sync</strong>
        <button type="button" class="arena-mini-btn" id="arenaAnkiDrawerCloseBtn">Close</button>
      </div>
      ${buildRoomAnkiBoxMarkup()}
    `;
    drawer.querySelector('#arenaAnkiDrawerCloseBtn')?.addEventListener('click', () => {
      ankiDrawerOpen = false;
      renderCombatAnkiDrawer();
    });
    bindAnkiStudyBoxEvents(drawer);
  }

  function renderBattleHudShell(): void {
    const match = localMatch;
    if (!match) return;
    const myIdx = resolveMyFighterIndex(match);
    const myFighter = match.fighters[myIdx];
    const profile = ARENA_FACTIONS[myFighter.faction];
    const mapDef = ARENA_MAPS[match.mapId];
    const isMultiBrawl = match.fighters.length > 2;

    hudLayer.innerHTML = `
      <div class="arena-combat-hud">
        <div class="arena-nameplates-layer" id="arenaNameplatesLayer"></div>

        <div class="arena-top-bar ${isMultiBrawl ? 'is-multi' : ''}">
          <div class="arena-fighter-bar is-left">
            <div class="arena-fighter-meta">
              <strong id="arenaP0Name"></strong>
              <span id="arenaP0Faction"></span>
            </div>
            <div class="arena-hp-track"><div class="arena-hp-fill" id="arenaP0HpFill"></div></div>
            <div class="arena-res-track"><div class="arena-res-fill" id="arenaP0ResFill"></div></div>
          </div>

          <div class="arena-center-clock">
            <div class="arena-map-badge">${escapeHtml(mapDef.name)}</div>
            <div class="arena-timer-val" id="arenaClockVal">3:00</div>
            <div class="arena-alive-sub" id="arenaAliveSub">${match.fighters.length}/${match.fighters.length} Alive</div>
          </div>

          ${
            isMultiBrawl
              ? `<div class="arena-squad-board" id="arenaSquadBoard"></div>`
              : `
                <div class="arena-fighter-bar is-right">
                  <div class="arena-fighter-meta">
                    <strong id="arenaP1Name"></strong>
                    <span id="arenaP1Faction"></span>
                  </div>
                  <div class="arena-hp-track"><div class="arena-hp-fill is-enemy" id="arenaP1HpFill"></div></div>
                  <div class="arena-res-track"><div class="arena-res-fill is-enemy" id="arenaP1ResFill"></div></div>
                </div>
              `
          }

          <div class="arena-top-right-actions">
            ${
              mode === 'online_match'
                ? `<button type="button" class="arena-hud-exit-btn" id="arenaAnkiDrawerToggleBtn">${
                    roomAnkiDeck?.cards.length ? `Anki (${roomAnkiDeck.cards.length})` : 'Anki Sync'
                  }</button>`
                : ''
            }
            <button type="button" class="arena-hud-exit-btn" id="arenaLeaveCombatBtn">Lobby</button>
          </div>
        </div>

        <div class="arena-anki-drawer hidden" id="arenaCombatAnkiDrawer"></div>
        <div class="arena-banner-center hidden" id="arenaCenterBanner"></div>
        <div class="arena-killfeed" id="arenaKillFeed"></div>

        <div class="arena-bottom-hud">
          <div class="arena-movement-panel">
            <canvas id="arenaRadarCanvas" width="132" height="132" class="arena-radar"></canvas>
            <div class="arena-touch-stick" id="arenaTouchStick" role="group" aria-label="Drag to move"><span></span><small>MOVE</small></div>
          </div>
          <div class="arena-skill-dock">
            ${profile.skills
              .map(
                (sk, idx) => `
                  <button type="button" class="arena-hud-skill" data-cast-slot="${idx}">
                    <span class="arena-hud-skill-key">${escapeHtml(sk.keyLabel)}</span>
                    <span class="arena-hud-skill-name">${escapeHtml(sk.name)}</span>
                    <span class="arena-hud-skill-cd" id="arenaSkillCd${idx}">Ready</span>
                  </button>
                `,
              )
              .join('')}
            <button type="button" class="arena-hud-skill is-guard" id="arenaGuardBtn">
              <span class="arena-hud-skill-key">Shift / RMB</span>
              <span class="arena-hud-skill-name">${escapeHtml(profile.guardName)}</span>
              <span class="arena-hud-skill-cd" id="arenaGuardCd">Ready</span>
            </button>
          </div>
          <div class="arena-control-note">WASD Move · Mouse Aim · LMB / 1–4 Skills · Shift Guard/Parry</div>
        </div>

        <div class="arena-result-overlay hidden" id="arenaResultOverlay">
          <div class="arena-result-card">
            <p class="arena-kicker" id="arenaResultKicker">Battle Concluded</p>
            <h2 id="arenaResultTitle">Victory</h2>
            <p id="arenaResultSub"></p>
            <div class="arena-result-standings" id="arenaResultStandings"></div>
            <div class="arena-result-actions">
              <button type="button" class="arena-btn-primary" id="arenaRematchBtn">Rematch</button>
              ${
                mode === 'online_match'
                  ? `<button type="button" class="arena-btn-secondary" id="arenaResultAnkiBtn">Study Synced Anki Deck</button>`
                  : ''
              }
              <button type="button" class="arena-btn-secondary" id="arenaBackLobbyBtn">Change Map / Faction</button>
              <button type="button" class="arena-btn-ghost" id="arenaResultMenuBtn">Main Menu</button>
            </div>
          </div>
        </div>
      </div>
    `;

    hudLayer.querySelector('#arenaAnkiDrawerToggleBtn')?.addEventListener('click', () => {
      ankiDrawerOpen = !ankiDrawerOpen;
      renderCombatAnkiDrawer();
    });

    hudLayer.querySelector('#arenaResultAnkiBtn')?.addEventListener('click', () => {
      ankiDrawerOpen = true;
      renderCombatAnkiDrawer();
    });

    hudLayer.querySelector('#arenaLeaveCombatBtn')?.addEventListener('click', () => {
      if (mode === 'online_match' && activeRoom) {
        sendWs({ type: 'leave_room' });
        activeRoom = null;
        roomAnkiDeck = null;
        roomAnkiPeerCount = 0;
        writeStoredActiveArenaRoom(null);
      }
      ankiDrawerOpen = false;
      localMatch = null;
      mode = 'lobby';
      renderHud();
    });

    const stick = hudLayer.querySelector<HTMLElement>('#arenaTouchStick');
    if (stick) {
      const updateStick = (e: PointerEvent) => {
        const rect = stick.getBoundingClientRect();
        const dx = (e.clientX - rect.left - rect.width / 2) / (rect.width / 2);
        const dz = (e.clientY - rect.top - rect.height / 2) / (rect.height / 2);
        const magnitude = Math.hypot(dx, dz);
        const scale = magnitude < 0.15 ? 0 : 1 / Math.max(1, magnitude);
        touchMoveX = dx * scale;
        touchMoveZ = dz * scale;
        hasPointerAim = false;
        stick.style.setProperty('--stick-x', `${touchMoveX * 28}px`);
        stick.style.setProperty('--stick-y', `${touchMoveZ * 28}px`);
      };
      stick.addEventListener('pointerdown', e => {
        if (touchPointer !== null) return;
        e.preventDefault();
        e.stopPropagation();
        touchPointer = e.pointerId;
        stick.setPointerCapture(e.pointerId);
        updateStick(e);
      });
      stick.addEventListener('pointermove', e => {
        if (touchPointer === e.pointerId) { e.stopPropagation(); updateStick(e); }
      });
      const release = (e: PointerEvent) => {
        if (touchPointer !== e.pointerId) return;
        touchPointer = null;
        touchMoveX = touchMoveZ = 0;
        stick.style.removeProperty('--stick-x');
        stick.style.removeProperty('--stick-y');
      };
      for (const event of ['pointerup','pointercancel','lostpointercapture'] as const) stick.addEventListener(event, release);
    }

    hudLayer.querySelectorAll<HTMLButtonElement>('[data-cast-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const slot = Number(btn.dataset.castSlot) as SkillSlotIndex;
        if (slot >= 0 && slot <= 3) pendingCastSlot = slot;
      });
    });

    hudLayer.querySelector('#arenaGuardBtn')?.addEventListener('click', () => {
      pendingGuard = true;
    });

    hudLayer.querySelector('#arenaRematchBtn')?.addEventListener('click', () => {
      if (mode === 'solo_practice') {
        startPracticeMatch(localMatch && localMatch.fighters.length > 2 ? 8 : 2);
      } else {
        sendWs({ type: 'rematch' });
      }
    });

    hudLayer.querySelector('#arenaBackLobbyBtn')?.addEventListener('click', () => {
      if (mode === 'online_match' && activeRoom) {
        sendWs({ type: 'leave_room' });
        activeRoom = null;
        roomAnkiDeck = null;
        roomAnkiPeerCount = 0;
        writeStoredActiveArenaRoom(null);
      }
      ankiDrawerOpen = false;
      localMatch = null;
      mode = 'lobby';
      renderHud();
    });

    hudLayer.querySelector('#arenaResultMenuBtn')?.addEventListener('click', options.onExitToMenu);
    renderCombatAnkiDrawer();
  }

  function renderCombatHudOnly(): void {
    const match = localMatch;
    if (!match || mode === 'lobby') return;

    const myIdx = resolveMyFighterIndex(match);
    const mine = match.fighters[myIdx];
    const p0Name = hudLayer.querySelector('#arenaP0Name');
    const p0Faction = hudLayer.querySelector('#arenaP0Faction');
    const p0Hp = hudLayer.querySelector<HTMLElement>('#arenaP0HpFill');
    const p0Res = hudLayer.querySelector<HTMLElement>('#arenaP0ResFill');
    const p1Name = hudLayer.querySelector('#arenaP1Name');
    const p1Faction = hudLayer.querySelector('#arenaP1Faction');
    const p1Hp = hudLayer.querySelector<HTMLElement>('#arenaP1HpFill');
    const p1Res = hudLayer.querySelector<HTMLElement>('#arenaP1ResFill');
    const squadBoard = hudLayer.querySelector('#arenaSquadBoard');
    const aliveSub = hudLayer.querySelector('#arenaAliveSub');
    const clockEl = hudLayer.querySelector('#arenaClockVal');
    const bannerEl = hudLayer.querySelector('#arenaCenterBanner');
    const feedEl = hudLayer.querySelector('#arenaKillFeed');
    const resultEl = hudLayer.querySelector('#arenaResultOverlay');

    if (!p0Name) return;

    const aliveCount = match.fighters.filter((f) => f.alive).length;
    if (aliveSub) {
      if (match.matchMode === 'faction') {
        const aliveHumans = match.fighters.filter((f) => f.alive && f.faction === 'human').length;
        const aliveSouls = match.fighters.filter((f) => f.alive && f.faction === 'soul_hall').length;
        aliveSub.textContent = `Human ${aliveHumans} vs Soul ${aliveSouls}`;
      } else {
        aliveSub.textContent = `${aliveCount}/${match.fighters.length} Alive · FFA`;
      }
    }

    p0Name.textContent = mine.alive ? `${mine.name} (You)` : `${mine.name} (KO)`;
    if (p0Faction) {
      p0Faction.textContent = `${ARENA_FACTIONS[mine.faction].name} · ${Math.ceil(mine.hp)}/${mine.maxHp}`;
    }
    if (p0Hp) p0Hp.style.width = `${Math.max(0, Math.min(100, (mine.hp / mine.maxHp) * 100))}%`;
    if (p0Res) p0Res.style.width = `${Math.max(0, Math.min(100, (mine.resource / mine.maxResource) * 100))}%`;

    if (match.fighters.length === 2 && p1Name) {
      const opp = match.fighters[myIdx === 0 ? 1 : 0];
      p1Name.textContent = opp.name;
      if (p1Faction) {
        p1Faction.textContent = `${ARENA_FACTIONS[opp.faction].name} · ${Math.ceil(opp.hp)}/${opp.maxHp}`;
      }
      if (p1Hp) p1Hp.style.width = `${Math.max(0, Math.min(100, (opp.hp / opp.maxHp) * 100))}%`;
      if (p1Res) p1Res.style.width = `${Math.max(0, Math.min(100, (opp.resource / opp.maxResource) * 100))}%`;
    } else if (squadBoard) {
      const sorted = match.fighters
        .slice()
        .sort((a, b) => Number(b.alive) - Number(a.alive) || b.kills - a.kills || b.hp - a.hp);
      squadBoard.innerHTML = sorted
        .map((f) => {
          const pct = Math.max(0, Math.min(100, (f.hp / f.maxHp) * 100));
          const isMe = f.slot === myIdx;
          const isAlly = !isMe && !isHostileFighter(match, mine, f);
          const color = ARENA_FACTIONS[f.faction].accentCssHex;
          return `
            <div class="arena-squad-row ${f.alive ? '' : 'is-ko'} ${isMe ? 'is-me' : ''}">
              <div class="arena-squad-row-top">
                <span class="arena-squad-name" style="color:${color}">${escapeHtml(f.name)}${isMe ? ' (You)' : isAlly ? ' (Ally)' : ''}</span>
                <span class="arena-squad-stat">${f.alive ? `${f.kills} KO` : 'KO'}</span>
              </div>
              <div class="arena-squad-hp-track">
                <div class="arena-squad-hp-fill" style="width:${pct}%;background:${isMe ? '#3de095' : isAlly ? '#38bdf8' : color}"></div>
              </div>
            </div>
          `;
        })
        .join('');
    }

    const remSec = Math.max(0, Math.ceil(match.maxDurationSec - match.elapsedSec));
    if (clockEl) {
      clockEl.textContent = `${Math.floor(remSec / 60)}:${String(remSec % 60).padStart(2, '0')}`;
    }

    if (bannerEl) {
      if (match.phase === 'countdown') {
        bannerEl.classList.remove('hidden');
        bannerEl.textContent = mode === 'solo_practice' && practicePreparing ? 'Preparing arena…' : `BATTLE IN ${Math.max(1, Math.ceil(match.countdownSec))}`;
      } else if (!mine.alive && match.phase === 'fighting') {
        bannerEl.classList.remove('hidden');
        bannerEl.textContent = 'ELIMINATED · SPECTATING';
      } else {
        bannerEl.classList.add('hidden');
      }
    }

    if (feedEl) {
      feedEl.innerHTML = match.killFeed
        .slice(0, 4)
        .map((line) => `<div class="arena-feed-line">${escapeHtml(line)}</div>`)
        .join('');
    }

    for (let s = 0; s < 4; s += 1) {
      const cdEl = hudLayer.querySelector(`#arenaSkillCd${s}`);
      if (cdEl) {
        const cd = mine.cooldowns[s];
        const cost = ARENA_FACTIONS[mine.faction].skills[s].cost;
        if (cd > 0.05) {
          cdEl.textContent = `${cd.toFixed(1)}s`;
        } else if (mine.resource < cost) {
          cdEl.textContent = `Need ${cost}`;
        } else {
          cdEl.textContent = 'Ready';
        }
      }
    }

    const guardCdEl = hudLayer.querySelector('#arenaGuardCd');
    if (guardCdEl) {
      guardCdEl.textContent = mine.guardCooldown > 0.05 ? `${mine.guardCooldown.toFixed(1)}s` : 'Ready';
    }

    if (resultEl) {
      if (match.phase === 'finished') {
        resultEl.classList.remove('hidden');
        const kickerEl = resultEl.querySelector('#arenaResultKicker');
        const titleEl = resultEl.querySelector('#arenaResultTitle');
        const subEl = resultEl.querySelector('#arenaResultSub');
        const standingsEl = resultEl.querySelector('#arenaResultStandings');

        const isDraw = match.winnerSlot === 'draw';
        const isWin =
          !isDraw &&
          (match.matchMode === 'faction'
            ? match.winnerFaction === mine.faction
            : match.winnerSlot === myIdx);
        const eloUpdatesBySlot = new Map(
          (match.eloUpdates ?? []).map((u) => [u.slot, u]),
        );
        const myEloUpdate = eloUpdatesBySlot.get(myIdx);

        if (kickerEl) {
          kickerEl.textContent = `${match.queueType === 'ranked' ? 'Ranked ' : ''}${match.fighters.length}-Warrior ${match.matchMode === 'faction' ? 'Faction War' : 'Arena Brawl'} Concluded`;
        }
        if (titleEl) titleEl.textContent = isDraw ? 'Draw' : isWin ? 'Victory!' : 'Defeated';
        if (subEl) {
          const eloNote = myEloUpdate
            ? ` · Rating: ${myEloUpdate.newElo} (${myEloUpdate.delta >= 0 ? '+' : ''}${myEloUpdate.delta})`
            : '';
          subEl.textContent = `${match.winReason || ''} · Your Damage: ${mine.damageDealt} · Kills: ${mine.kills}${eloNote}`;
        }
        if (standingsEl) {
          const ranked = match.fighters
            .slice()
            .sort(
              (a, b) =>
                Number(b.alive) - Number(a.alive) ||
                b.kills - a.kills ||
                b.damageDealt - a.damageDealt,
            );
          standingsEl.innerHTML = ranked
            .map((f, rankIdx) => {
              const fac = ARENA_FACTIONS[f.faction];
              const upd = eloUpdatesBySlot.get(f.slot);
              const eloSpan = upd
                ? ` · <span class="${upd.delta >= 0 ? 'arena-elo-pos' : 'arena-elo-neg'}">${upd.newElo} (${upd.delta >= 0 ? '+' : ''}${upd.delta})</span>`
                : '';
              return `
                <div class="arena-standing-row ${f.slot === myIdx ? 'is-me' : ''}">
                  <span class="arena-standing-rank">#${rankIdx + 1}</span>
                  <span class="arena-standing-name">${escapeHtml(f.name)}${f.slot === myIdx ? ' (You)' : ''}</span>
                  <span class="arena-standing-fac" style="color:${fac.accentCssHex}">${escapeHtml(fac.name)}</span>
                  <span class="arena-standing-num">${f.kills} KO · ${f.damageDealt} DMG${eloSpan}</span>
                </div>
              `;
            })
            .join('');
        }
      } else {
        resultEl.classList.add('hidden');
      }
    }

    // Draw compact Arena Radar for all 2-8 fighters
    const radar = hudLayer.querySelector<HTMLCanvasElement>('#arenaRadarCanvas');
    if (radar) {
      const ctx = radar.getContext('2d');
      if (ctx) {
        const w = radar.width;
        const h = radar.height;
        const cx = w / 2;
        const cy = h / 2;
        const map = ARENA_MAPS[match.mapId];
        const scale = (w * 0.44) / map.arenaRadius;

        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = 'rgba(14, 10, 14, 0.85)';
        ctx.beginPath();
        ctx.arc(cx, cy, w * 0.47, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(244, 63, 94, 0.55)';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = 'rgba(180, 160, 165, 0.45)';
        for (const obs of map.obstacles) {
          ctx.beginPath();
          ctx.arc(cx + obs.x * scale, cy + obs.z * scale, Math.max(2, obs.radius * scale), 0, Math.PI * 2);
          ctx.fill();
        }

        for (const f of match.fighters) {
          if (!f.alive || f.slot === myIdx) continue;
          const hostile = isHostileFighter(match, mine, f);
          if (hostile && f.stealthTimer > 0) continue;
          ctx.fillStyle = !hostile
            ? '#38bdf8'
            : f.faction === 'human'
              ? '#f2c14e'
              : '#f43f5e';
          ctx.beginPath();
          ctx.arc(cx + f.x * scale, cy + f.z * scale, 4.0, 0, Math.PI * 2);
          ctx.fill();
        }

        if (mine.alive) {
          ctx.fillStyle = '#3de095';
          ctx.beginPath();
          ctx.arc(cx + mine.x * scale, cy + mine.z * scale, 4.8, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }

  // --- INPUT & POINTER LISTENERS ---
  const onKeyDown = (e: KeyboardEvent) => {
    if (disposed) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    if (mode === 'lobby') return;
    keysHeld.add(e.code);
    if (e.repeat) return;

    if (e.code === 'Digit1' || e.code === 'KeyF') {
      e.preventDefault();
      pendingCastSlot = 0;
    } else if (e.code === 'Digit2' || e.code === 'KeyQ') {
      e.preventDefault();
      pendingCastSlot = 1;
    } else if (e.code === 'Digit3' || e.code === 'KeyE') {
      e.preventDefault();
      pendingCastSlot = 2;
    } else if (e.code === 'Digit4' || e.code === 'KeyR') {
      e.preventDefault();
      pendingCastSlot = 3;
    } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'Space') {
      e.preventDefault();
      pendingGuard = true;
    } else if (e.code === 'Escape') {
      e.preventDefault();
      if (ankiDrawerOpen) {
        ankiDrawerOpen = false;
        renderCombatAnkiDrawer();
        return;
      }
      if (mode === 'online_match' && activeRoom) {
        sendWs({ type: 'leave_room' });
        activeRoom = null;
        roomAnkiDeck = null;
        roomAnkiPeerCount = 0;
        writeStoredActiveArenaRoom(null);
      }
      localMatch = null;
      mode = 'lobby';
      renderHud();
    }
  };

  const onKeyUp = (e: KeyboardEvent) => {
    keysHeld.delete(e.code);
  };

  const onPointerMove = (e: PointerEvent) => {
    if (mode === 'lobby' || !localMatch || !renderer || e.pointerType !== 'mouse' || (e.target as HTMLElement)?.closest('button, .arena-touch-stick, .arena-anki-drawer, .arena-result-overlay')) return;
    const rect = renderer.domElement.getBoundingClientRect();
    pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNdc, camera);
    const mine = localMatch.fighters[resolveMyFighterIndex(localMatch)];
    if (!mine) return;
    aimPlane.constant = -mine.y;
    if (raycaster.ray.intersectPlane(aimPlane, aimHitVec)) {
      pointerWorldHeading = Math.atan2(aimHitVec.x - mine.x, aimHitVec.z - mine.z);
      hasPointerAim = true;
    }
  };

  const onPointerDown = (e: PointerEvent) => {
    if (mode === 'lobby' || !localMatch) return;
    if (e.pointerType !== 'mouse' || (e.target as HTMLElement)?.closest('button, .arena-touch-stick, .arena-anki-drawer, .arena-result-overlay')) return;
    if (e.button === 0) pendingCastSlot = 0;
    else if (e.button === 2) pendingGuard = true;
  };

  const onContextMenu = (e: MouseEvent) => {
    if (mode !== 'lobby') e.preventDefault();
  };

  const onResize = () => {
    if (disposed) return;
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    if(renderer&&graphicsProfile)applyGraphicsProfile(renderer,graphicsProfile);
  };

  const onVisibility = () => { if (document.hidden) clearMovement(); };
  window.addEventListener('blur', clearMovement);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('resize', onResize);

  // --- VISUAL PROJECTILE & VFX SYNC ---
  const sharedOrbGeo = new THREE.SphereGeometry(0.45, 10, 10);
  const sharedRingGeo = new THREE.RingGeometry(0.65, 1.0, 28);
  sharedRingGeo.rotateX(-Math.PI / 2);

  function syncMatchVisuals(match: ArenaMatchState, dt: number, timeSec: number): void {
    if(match.phase==='countdown'&&lastVisualPhase!=='countdown')clearRoundEffects();
    lastVisualPhase=match.phase;
    loadArenaMapVisuals(match.mapId);
    ensureFighterRigCount(match.fighters.length);
    for (let i = 0; i < match.fighters.length; i += 1) {
      syncFighterRigType(i, match.fighters[i].faction);
      updateDuelistRigFromState(fighterRigs[i], match.fighters[i], dt, timeSec);
    }

    // Sync Projectiles (+ muzzle cast burst on newly spawned projectiles)
    const activeProjIds = new Set<number>();
    for (const p of match.projectiles) {
      activeProjIds.add(p.id);
      let mesh = projectileMeshes.get(p.id);
      if (!mesh) {
        mesh = new THREE.Mesh(
          sharedOrbGeo,
          new THREE.MeshBasicMaterial({ color: p.colorHex }),
        );
        mesh.scale.setScalar(p.kind === 'lotus' ? 1.85 : p.kind === 'chain' ? 1.45 : 1.0);
        projectilesGroup.add(mesh);
        projectileMeshes.set(p.id, mesh);
      }
      if (!spawnedProjCastIds.has(p.id)) {
        spawnedProjCastIds.add(p.id);
        const burstStyle: ElementalBurstStyle =
          p.kind === 'lotus'
            ? 'flame_lotus'
            : p.kind === 'cannon'
              ? 'jade_qi'
              : 'nether_soul';
        const customProjBurst = applyVfxConfigToBurstParams(
          {
            x: p.x,
            y: p.y,
            z: p.z,
            style: burstStyle,
            radius: p.kind === 'lotus' ? 3.2 : 2.1,
            durationSec: 0.42,
            heading: Math.atan2(p.vx, p.vz),
            directionalCone: true,
            primaryColorHex: p.colorHex,
            secondaryColorHex: p.kind === 'cannon' ? 0xffe48f : p.kind === 'lotus' ? 0xffd24d : 0xc084fc,
            intensity: p.kind === 'lotus' ? 1.25 : 0.9,
          },
          getActiveVfxConfig(),
        );
        if (customProjBurst) {
          arenaBursts.spawn(customProjBurst);
        }
      }
      mesh.position.set(p.x, p.y, p.z);
    }
    for (const [id, mesh] of projectileMeshes.entries()) {
      if (!activeProjIds.has(id)) {
        projectilesGroup.remove(mesh);
        (mesh.material as THREE.Material).dispose();
        projectileMeshes.delete(id);
        spawnedProjCastIds.delete(id);
      }
    }

    // Sync AOE & Impact VFX (+ layered GPU elemental spell burst animations)
    const activeVfxIds = new Set<number>();
    for (const ev of match.vfxEvents) {
      activeVfxIds.add(ev.id);
      let mesh = vfxMeshes.get(ev.id);
      if (!mesh) {
        mesh = new THREE.Mesh(
          sharedRingGeo,
          new THREE.MeshBasicMaterial({
            color: ev.colorHex,
            transparent: true,
            opacity: 0.8,
            side: THREE.DoubleSide,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          }),
        );
        vfxGroup.add(mesh);
        vfxMeshes.set(ev.id, mesh);
      }
      if (!spawnedVfxBurstIds.has(ev.id)) {
        spawnedVfxBurstIds.add(ev.id);
        const style: ElementalBurstStyle =
          ev.kind === 'lotus_blast'
            ? 'flame_lotus'
            : ev.kind === 'shockwave' || ev.kind === 'parry_flash'
              ? 'azure_thunder'
              : ev.kind === 'soul_harvest' || ev.kind === 'chain_yank'
                ? 'nether_soul'
                : 'jade_qi';
        const secHex =
          style === 'flame_lotus'
            ? 0xffd24d
            : style === 'azure_thunder'
              ? 0xe0f7ff
              : style === 'nether_soul'
                ? 0xc084fc
                : 0xf2c14e;
        const customEventBurst = applyVfxConfigToBurstParams(
          {
            x: ev.x,
            y: ev.y,
            z: ev.z,
            style,
            radius: Math.max(2.6, ev.radius * 0.85),
            durationSec: Math.max(0.45, ev.maxTtl + 0.14),
            primaryColorHex: ev.colorHex,
            secondaryColorHex: secHex,
            intensity: ev.kind === 'lotus_blast' || ev.kind === 'soul_harvest' ? 1.55 : 1.15,
          },
          getActiveVfxConfig(),
        );
        if (customEventBurst) {
          arenaBursts.spawn(customEventBurst);
        }
      }
      const progress = 1 - Math.max(0, ev.ttl / ev.maxTtl);
      const scale = Math.max(0.4, ev.radius * (0.25 + progress * 0.85));
      mesh.position.set(ev.x, ev.y + 0.12, ev.z);
      mesh.scale.setScalar(scale);
      (mesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0, (1 - progress) * 0.85);
    }
    for (const [id, mesh] of vfxMeshes.entries()) {
      if (!activeVfxIds.has(id)) {
        vfxGroup.remove(mesh);
        (mesh.material as THREE.Material).dispose();
        vfxMeshes.delete(id);
        spawnedVfxBurstIds.delete(id);
      }
    }
  }

  // --- MAIN RENDER & INPUT LOOP ---
  renderHud();
  connectWebSocket();

  let lastFrameMs = performance.now();
  let lastRenderMs = 0;
  let lastInputSentMs = -Infinity;
  let practiceClockMatch: ArenaMatchState | null = null;
  let practiceRemainder = 0;
  let practiceCountdownDeadline = 0;
  let rafId = 0;
  const camTargetVec = new THREE.Vector3();
  const camPosVec = new THREE.Vector3();
  let lastCameraFocusId = '';
  const nameplateProjVec = new THREE.Vector3();

  function updateOverheadNameplates(match: ArenaMatchState): void {
    const layer = hudLayer.querySelector<HTMLElement>('#arenaNameplatesLayer');
    if (!layer) return;
    const myIdx = resolveMyFighterIndex(match);
    const mine = match.fighters[myIdx];
    const width = window.innerWidth;
    const height = window.innerHeight;

    let html = '';
    for (const f of match.fighters) {
      if (!f.alive) continue;
      const hostile = isHostileFighter(match, mine, f);
      if (hostile && f.stealthTimer > 0) continue;

      nameplateProjVec.set(f.x, f.y + 3.05, f.z).project(camera);
      if (nameplateProjVec.z < -1 || nameplateProjVec.z > 1) continue;

      const sx = (nameplateProjVec.x * 0.5 + 0.5) * width;
      const sy = (-nameplateProjVec.y * 0.5 + 0.5) * height;
      if (sx < -80 || sx > width + 80 || sy < -40 || sy > height + 40) continue;

      const hpPct = Math.max(0, Math.min(100, (f.hp / f.maxHp) * 100));
      const color =
        f.slot === myIdx
          ? '#3de095'
          : !hostile
            ? '#38bdf8'
            : ARENA_FACTIONS[f.faction].accentCssHex;

      html += `
        <div class="arena-nameplate" style="transform:translate3d(${sx.toFixed(1)}px,${sy.toFixed(1)}px,0)">
          <div class="arena-nameplate-label" style="color:${color}">${escapeHtml(f.name)}</div>
          <div class="arena-nameplate-track"><div class="arena-nameplate-fill" style="width:${hpPct.toFixed(1)}%;background:${color}"></div></div>
        </div>
      `;
    }
    layer.innerHTML = html;
  }

  const tick = (nowMs: number) => {
    if (disposed) return;
    rafId = requestAnimationFrame(tick);

    const elapsedMs = Math.max(0, nowMs - lastFrameMs);
    lastFrameMs = nowMs;
    if(mode==='lobby') { practiceClockMatch=null; lastCameraFocusId=''; return; }
    if(!ensureBattleRenderer()||!renderer){
      if(activeRoom)sendWs({type:'leave_room'});
      activeRoom=null;localMatch=null;mode='lobby';writeStoredActiveArenaRoom(null);
      statusNotice='3D graphics are unavailable on this device. You can still play room games.';
      renderHud();
      return;
    }
    const timeSec = nowMs / 1000;
    if(localMatch)loadArenaMapVisuals(localMatch.mapId);

    // Input and offline simulation run even on frames skipped by the GPU budget.
    if (localMatch) {
      const myIdx = resolveMyFighterIndex(localMatch);
      const mine = localMatch.fighters[myIdx];
      const nearestOpp = findNearestHostile(localMatch, mine);
      let moveX = touchMoveX;
      let moveZ = touchMoveZ;
      if (keysHeld.has('KeyA') || keysHeld.has('ArrowLeft')) moveX -= 1;
      if (keysHeld.has('KeyD') || keysHeld.has('ArrowRight')) moveX += 1;
      if (keysHeld.has('KeyW') || keysHeld.has('ArrowUp')) moveZ -= 1;
      if (keysHeld.has('KeyS') || keysHeld.has('ArrowDown')) moveZ += 1;
      const aimHeading = hasPointerAim ? pointerWorldHeading : nearestOpp
        ? Math.atan2(nearestOpp.x - mine.x, nearestOpp.z - mine.z) : mine.heading;
      const frameInput: ArenaInputFrame = {
        moveX: Math.max(-1, Math.min(1, moveX)), moveZ: Math.max(-1, Math.min(1, moveZ)), aimHeading,
        castSlot: pendingCastSlot, guardPressed: pendingGuard,
      };
      if (mode === 'solo_practice') {
        if (practiceClockMatch !== localMatch) {
          practiceClockMatch = localMatch;
          practiceRemainder = 0;
          practiceCountdownDeadline = 0;
          delete canvasHost.dataset.practiceCountdownStartedMs;
          delete canvasHost.dataset.practiceCountdownFinishedMs;
        }
        if (localMatch.phase === 'countdown') {
          const countdownNow = performance.now();
          if (!practicePreparing) {
            stepArenaMatch(localMatch, ARENA_SIM_STEP_MS / 1000, [], Math.max(0, (practiceCountdownDeadline - countdownNow) / 1000));
            if (localMatch.countdownSec === 0) canvasHost.dataset.practiceCountdownFinishedMs = String(countdownNow);
          }
          practiceRemainder = 0;
          pendingCastSlot = null;
          pendingGuard = false;
        } else {
          const budget = advanceArenaClock(practiceRemainder, elapsedMs);
          practiceRemainder = budget.remainderMs;
          for (let i = 0; i < budget.steps; i++) {
            const inputs: ArenaInputFrame[] = [{...frameInput, castSlot: i === 0 ? frameInput.castSlot : null, guardPressed: i === 0 && frameInput.guardPressed}];
            for (let j = 1; j < localMatch.fighters.length; j++) inputs.push(computeSparringAiInput(localMatch, j));
            stepArenaMatch(localMatch, ARENA_SIM_STEP_MS / 1000, inputs);
            pendingCastSlot = null;
            pendingGuard = false;
          }
        }
      } else if (mode === 'online_match') {
        practiceClockMatch = null;
        if (localMatch.phase !== 'fighting') {
          pendingCastSlot = null;
          pendingGuard = false;
        } else if (arenaInputDue(nowMs, lastInputSentMs)) {
          sendWs({ type: 'input', frame: frameInput });
          lastInputSentMs = nowMs;
          pendingCastSlot = null;
          pendingGuard = false;
        }
      }
    }
    // Wait briefly for local PBR textures before the first expensive shader draw.
    // Fall back to solid materials if they fail or take too long.
    if (mode === 'solo_practice' && practicePreparing && canvasHost.dataset.pbrStatus === 'loading' && performance.now() - practicePrepareAt < 5000) return;
    // On software GL, keep the prepared scene still during the countdown.
    // Updating the DOM clock must not queue more expensive GPU work.
    if (isSoftwareGl && mode === 'solo_practice' && !practicePreparing && localMatch?.phase === 'countdown') {
      renderCombatHudOnly();
      return;
    }
    if (isSoftwareGl && nowMs - lastRenderMs < 48) return;
    const frameDelta = Math.min(0.1, Math.max(0.001, (nowMs - lastRenderMs) / 1000));
    lastRenderMs = nowMs;

    if (currentMapHandle) {
      currentMapHandle.particles.rotation.y = timeSec * 0.03;
      for (let i = 0; i < currentMapHandle.brazierFlames.length; i += 1) {
        const fl = currentMapHandle.brazierFlames[i];
        fl.rotation.y = timeSec * 2.2 + i;
        fl.scale.y = 1.25 + Math.sin(timeSec * 6.5 + i * 1.3) * 0.25;
      }
    }
    if (localMatch) {
      const mine = localMatch.fighters[resolveMyFighterIndex(localMatch)];
      if (mode === 'solo_practice') renderCombatHudOnly();
      syncMatchVisuals(localMatch, frameDelta, timeSec);

      // Responsive 3rd-person arena camera (follows player or spectates leading alive fighter on KO)
      const camFocus = mine.alive
        ? mine
        : localMatch.fighters.find((f) => f.alive) ?? mine;
      const camLookOpp = camFocus.alive ? findNearestHostile(localMatch, camFocus) : null;
      const lookMixX = camLookOpp ? camFocus.x * 0.82 + camLookOpp.x * 0.18 : camFocus.x;
      const lookMixZ = camLookOpp ? camFocus.z * 0.82 + camLookOpp.z * 0.18 : camFocus.z;
      const preferred = arenaCameraTarget(localMatch.mapId,camFocus);
      camPosVec.set(preferred.x,preferred.y,preferred.z);
      const sightFocus={x:camFocus.x,y:camFocus.y+1.15,z:camFocus.z};
      const focusKey=localMatch.mapId+'/'+camFocus.id;
      if(lastCameraFocusId!==focusKey){
        camera.position.copy(camPosVec);
        lastCameraFocusId=focusKey;
      }else{
        camera.position.lerp(camPosVec,1-Math.exp(-8*frameDelta));
        if(arenaCameraSightBlocked(localMatch.mapId,sightFocus,camera.position)) camera.position.copy(camPosVec);
      }
      const sightClear=String(!arenaCameraSightBlocked(localMatch.mapId,sightFocus,camera.position));
      if(canvasHost.dataset.cameraSightClear!==sightClear)canvasHost.dataset.cameraSightClear=sightClear;
      camTargetVec.set(lookMixX, camFocus.y + 1.6, lookMixZ);
      camera.lookAt(camTargetVec);
      camera.updateMatrixWorld();

      updateOverheadNameplates(localMatch);
    }

    arenaBursts.update(frameDelta);
    renderer.render(scene, camera);
    if (mode === 'solo_practice' && practicePreparing && localMatch) {
      // Drain queued initialization work on software GL once, before starting
      // the countdown. Avoid synchronous GPU fences during actual combat.
      if (isSoftwareGl) renderer.getContext().finish();
      practicePreparing = false;
      const countdownStart = performance.now();
      practiceCountdownDeadline = countdownStart + localMatch.countdownSec * 1000;
      canvasHost.dataset.practiceCountdownStartedMs = String(countdownStart);
      renderCombatHudOnly();
    }
    // Record lightweight visual diagnostics only after a newly loaded map has rendered.
    if(canvasHost.dataset.pbrStatus==='ready'&&canvasHost.dataset.renderedPbrMap!==loadedMapId){
      canvasHost.dataset.renderedPbrMap=loadedMapId??'';
      canvasHost.dataset.renderDrawCalls=String(renderer.info.render.calls);
      canvasHost.dataset.renderTriangles=String(renderer.info.render.triangles);
      canvasHost.dataset.initialSpellBursts=String(arenaBursts.slots.filter(slot=>slot.active).length);
    }
  };

  rafId = requestAnimationFrame(tick);

  return {
    captureViewportSnapshot: () => {
      if (disposed || !renderer || mode==='lobby') return null;
      try {
        renderer.render(scene, camera);
        const src = renderer.domElement;
        const snap = document.createElement('canvas');
        snap.width = Math.min(1280, src.width || 640);
        snap.height = Math.min(720, src.height || 360);
        const ctx = snap.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(src, 0, 0, snap.width, snap.height);
        return snap;
      } catch {
        return null;
      }
    },
    destroy: () => {
      if (disposed) return;
      disposed = true;
      authUnsub();
      cancelAnimationFrame(rafId);
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
      if (ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
      window.removeEventListener('blur', clearMovement);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('resize', onResize);

      vfxEditorModal?.destroy();
      vfxEditorModal = null;
      if (currentMapHandle) currentMapHandle.dispose();
      arenaBursts.dispose();
      for (const rig of fighterRigs) {
        disposeRig(rig);
      }
      for (const m of projectileMeshes.values()) (m.material as THREE.Material).dispose();
      for (const m of vfxMeshes.values()) (m.material as THREE.Material).dispose();
      sharedOrbGeo.dispose();
      sharedRingGeo.dispose();
      envTarget?.dispose();
      renderer?.dispose();
      renderer?.forceContextLoss();
      root.innerHTML = '';
    },
  };
}
