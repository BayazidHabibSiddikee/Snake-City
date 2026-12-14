import {
  type AnkiCardInputPayload,
  type AnkiStudyRating,
  type SyncedAnkiCard,
  type SyncedAnkiDeckState,
  normalizeRoomCode,
  sanitizeDisplayText,
} from './ankiSync.ts';
import type {
  ArenaClientMessage,
  ArenaPublicRoomListing,
  ArenaServerMessage,
} from './arena/arenaTypes.ts';

export type AnkiWsConnectionStatus = 'disconnected' | 'connecting' | 'reconnecting' | 'connected';

export interface AnkiDeckSyncClientSnapshot {
  status: AnkiWsConnectionStatus;
  roomCode: string;
  peerName: string;
  peerCount: number;
  roomExists: boolean;
  lastEventNote: string;
  openRooms: ArenaPublicRoomListing[];
}

export interface AnkiDeckSyncClientCallbacks {
  onStatusChange?: (snapshot: AnkiDeckSyncClientSnapshot) => void;
  onDeckState?: (deck: SyncedAnkiDeckState | null, reason?: string) => void;
  onCardSynced?: (payload: {
    roomCode: string;
    deckId: string;
    revision: number;
    card: SyncedAnkiCard;
    actorName: string;
  }) => void;
  onRoomList?: (rooms: ArenaPublicRoomListing[]) => void;
  onError?: (message: string) => void;
}

export class AnkiDeckSyncClient {
  private readonly callbacks: AnkiDeckSyncClientCallbacks;
  private readonly explicitWsUrl?: string;
  private ws: WebSocket | null = null;
  private status: AnkiWsConnectionStatus = 'disconnected';
  private roomCode = '';
  private peerName = 'Ocrianano Scholar';
  private peerCount = 0;
  private roomExists = false;
  private lastEventNote = 'Not synced to a battle room';
  private openRooms: ArenaPublicRoomListing[] = [];
  private pendingQueue: ArenaClientMessage[] = [];
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private subscribedActive = false;
  private destroyed = false;

  constructor(callbacks: AnkiDeckSyncClientCallbacks = {}, explicitWsUrl?: string) {
    this.callbacks = callbacks;
    this.explicitWsUrl = explicitWsUrl;
  }

  public getSnapshot(): AnkiDeckSyncClientSnapshot {
    return {
      status: this.status,
      roomCode: this.roomCode,
      peerName: this.peerName,
      peerCount: this.peerCount,
      roomExists: this.roomExists,
      lastEventNote: this.lastEventNote,
      openRooms: this.openRooms,
    };
  }

  private resolveWsUrl(): string {
    if (this.explicitWsUrl) return this.explicitWsUrl;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws/arena`;
  }

  private emitStatus(): void {
    this.callbacks.onStatusChange?.(this.getSnapshot());
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private ensureSocket(): void {
    if (this.destroyed) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.clearReconnectTimer();
    this.status = this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting';
    this.emitStatus();

    try {
      const socket = new WebSocket(this.resolveWsUrl());
      this.ws = socket;

      socket.addEventListener('open', () => {
        if (this.destroyed || this.ws !== socket) return;
        this.reconnectAttempt = 0;
        this.status = 'connected';
        this.sendRaw({ type: 'list_rooms' });
        if (this.roomCode) {
          this.subscribedActive = false;
          this.sendRaw({
            type: 'anki_subscribe',
            roomCode: this.roomCode,
            name: this.peerName,
            surface: 'ocrianano',
          });
        }
        this.emitStatus();
      });

      socket.addEventListener('message', (ev) => {
        if (this.destroyed || this.ws !== socket) return;
        try {
          const msg = JSON.parse(String(ev.data)) as ArenaServerMessage;
          this.handleServerMessage(msg);
        } catch {
          // ignore malformed frames
        }
      });

      socket.addEventListener('close', () => {
        if (this.destroyed || this.ws !== socket) return;
        this.ws = null;
        this.subscribedActive = false;
        if (this.roomCode) {
          this.status = 'reconnecting';
          this.lastEventNote = 'Connection lost · Reconnecting...';
          this.scheduleReconnect();
        } else {
          this.status = 'disconnected';
          this.lastEventNote = 'Disconnected';
        }
        this.emitStatus();
      });

      socket.addEventListener('error', () => {
        if (this.destroyed || this.ws !== socket) return;
        this.lastEventNote = 'WebSocket connection issue';
        this.emitStatus();
      });
    } catch {
      this.status = 'disconnected';
      this.lastEventNote = 'Unable to open WebSocket connection';
      this.emitStatus();
    }
  }

  private scheduleReconnect(): void {
    if (this.destroyed || !this.roomCode || this.reconnectTimer !== null) return;
    const delayMs = Math.min(5000, 1400 + this.reconnectAttempt * 1200);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.destroyed && this.roomCode) {
        this.ensureSocket();
      }
    }, delayMs);
  }

  private sendRaw(msg: ArenaClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  private enqueueOrSend(msg: ArenaClientMessage): void {
    if (this.subscribedActive && this.sendRaw(msg)) {
      return;
    }
    this.pendingQueue.push(msg);
    if (this.pendingQueue.length > 24) {
      this.pendingQueue.shift();
    }
    this.ensureSocket();
  }

  private flushPendingQueue(): void {
    if (!this.subscribedActive || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    while (this.pendingQueue.length > 0) {
      const next = this.pendingQueue.shift();
      if (next) this.sendRaw(next);
    }
  }

  private handleServerMessage(msg: ArenaServerMessage): void {
    switch (msg.type) {
      case 'room_list': {
        this.openRooms = msg.rooms;
        this.callbacks.onRoomList?.(msg.rooms);
        this.emitStatus();
        break;
      }
      case 'anki_subscribed': {
        if (msg.roomCode !== this.roomCode) return;
        this.subscribedActive = true;
        this.status = 'connected';
        this.peerCount = msg.peerCount;
        this.roomExists = msg.roomExists;
        this.lastEventNote = msg.deck
          ? `Synced with Room ${msg.roomCode} (${msg.deck.cards.length} cards)`
          : msg.roomExists
            ? `Connected to Room ${msg.roomCode} · Ready to sync deck`
            : `Room ${msg.roomCode} channel open · Ready when duelists join`;
        this.emitStatus();
        this.callbacks.onDeckState?.(msg.deck, 'initial_sync');
        this.flushPendingQueue();
        break;
      }
      case 'anki_deck_state': {
        if (msg.roomCode !== this.roomCode) return;
        this.peerCount = msg.peerCount;
        this.lastEventNote = msg.reason || `Deck updated in Room ${msg.roomCode}`;
        this.emitStatus();
        this.callbacks.onDeckState?.(msg.deck, msg.reason);
        break;
      }
      case 'anki_card_synced': {
        if (msg.roomCode !== this.roomCode) return;
        this.peerCount = msg.peerCount;
        this.lastEventNote = `${msg.actorName} studied a card in Room ${msg.roomCode}`;
        this.emitStatus();
        this.callbacks.onCardSynced?.({
          roomCode: msg.roomCode,
          deckId: msg.deckId,
          revision: msg.revision,
          card: msg.card,
          actorName: msg.actorName,
        });
        break;
      }
      case 'error': {
        this.lastEventNote = msg.message;
        this.emitStatus();
        this.callbacks.onError?.(msg.message);
        break;
      }
    }
  }

  public requestOpenRooms(): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendRaw({ type: 'list_rooms' });
    } else {
      this.ensureSocket();
    }
  }

  public connectAndSubscribe(roomCodeRaw: string, peerNameRaw?: string): boolean {
    const code = normalizeRoomCode(roomCodeRaw);
    if (!code) return false;
    const nextName = sanitizeDisplayText(peerNameRaw, 22, this.peerName);
    const switchingRooms = Boolean(this.roomCode && this.roomCode !== code);

    if (switchingRooms && this.ws?.readyState === WebSocket.OPEN) {
      this.sendRaw({ type: 'anki_unsubscribe', roomCode: this.roomCode });
      this.pendingQueue = [];
    }

    this.roomCode = code;
    this.peerName = nextName;
    this.subscribedActive = false;
    this.lastEventNote = `Subscribing to Room ${code}...`;

    if (this.ws?.readyState === WebSocket.OPEN) {
      this.status = 'connected';
      this.sendRaw({
        type: 'anki_subscribe',
        roomCode: code,
        name: nextName,
        surface: 'ocrianano',
      });
      this.emitStatus();
    } else {
      this.ensureSocket();
    }
    return true;
  }

  public disconnect(): void {
    this.clearReconnectTimer();
    const prevRoom = this.roomCode;
    this.roomCode = '';
    this.subscribedActive = false;
    this.peerCount = 0;
    this.roomExists = false;
    this.pendingQueue = [];
    if (prevRoom && this.ws?.readyState === WebSocket.OPEN) {
      this.sendRaw({ type: 'anki_unsubscribe', roomCode: prevRoom });
    }
    if (this.ws) {
      const s = this.ws;
      this.ws = null;
      try {
        s.close();
      } catch {
        // ignore
      }
    }
    this.status = 'disconnected';
    this.lastEventNote = 'Disconnected from battle room sync';
    this.emitStatus();
  }

  public pushDeck(params: {
    deckId?: string;
    deckName: string;
    sourceName: string;
    cards: AnkiCardInputPayload[];
    updatedAtMs?: number;
  }): boolean {
    if (!this.roomCode || params.cards.length === 0) return false;
    this.enqueueOrSend({
      type: 'anki_push_deck',
      roomCode: this.roomCode,
      deckId: params.deckId,
      deckName: params.deckName,
      sourceName: params.sourceName,
      cards: params.cards,
      updatedAtMs: params.updatedAtMs ?? Date.now(),
    });
    return true;
  }

  public studyCard(params: {
    deckId?: string;
    cardId: string;
    flipped?: boolean;
    rating?: AnkiStudyRating;
    mastery?: number;
    updatedAtMs?: number;
  }): boolean {
    if (!this.roomCode || !params.cardId) return false;
    this.enqueueOrSend({
      type: 'anki_study_card',
      roomCode: this.roomCode,
      deckId: params.deckId,
      cardId: params.cardId,
      flipped: params.flipped,
      rating: params.rating,
      mastery: params.mastery,
      updatedAtMs: params.updatedAtMs ?? Date.now(),
    });
    return true;
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.disconnect();
  }
}
