export const ARENA_SERVER_STORAGE_KEY = 'SNAKECITY_ARENA_SERVER_ORIGIN_V1';

export interface ArenaStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

function withHttpScheme(raw: string): string {
  const value = raw.trim();
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(value)) return value;
  return `http://${value}`;
}

/**
 * Returns an origin suitable for the arena host field. LAN hosts are allowed,
 * but credentials, fragments, queries, and non-web schemes are rejected.
 */
export function normalizeArenaServerOrigin(raw: string, fallbackOrigin: string): string | null {
  const candidate = raw.trim() || fallbackOrigin.trim();
  if (!candidate) return null;
  try {
    const parsed = new URL(withHttpScheme(candidate));
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function buildArenaWebSocketUrl(origin: string): string | null {
  const normalized = normalizeArenaServerOrigin(origin, '');
  if (!normalized) return null;
  const parsed = new URL(normalized);
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  parsed.pathname = '/ws/arena';
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
}

export function readArenaServerOrigin(storage: ArenaStorageLike | null | undefined, fallbackOrigin: string): string {
  let stored = '';
  try {
    stored = storage?.getItem(ARENA_SERVER_STORAGE_KEY) ?? '';
  } catch {
    stored = '';
  }
  return normalizeArenaServerOrigin(stored, fallbackOrigin) ?? fallbackOrigin;
}

export function persistArenaServerOrigin(storage: ArenaStorageLike | null | undefined, origin: string): boolean {
  try {
    const normalized = normalizeArenaServerOrigin(origin, '');
    if (!normalized) return false;
    storage?.setItem(ARENA_SERVER_STORAGE_KEY, normalized);
    return true;
  } catch {
    return false;
  }
}
