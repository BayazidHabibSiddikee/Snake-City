import { ARENA_FILE_SHARE_MAX_BYTES } from './arenaTypes.ts';

export const ARENA_FILE_CHUNK_BYTES = 160 * 1024;
export const MAX_ARENA_FILE_CHUNKS = Math.ceil(ARENA_FILE_SHARE_MAX_BYTES / ARENA_FILE_CHUNK_BYTES);
export const MAX_ARENA_BASE64_CHUNK_CHARS = 4 * Math.ceil(ARENA_FILE_CHUNK_BYTES / 3);

export function getArenaFileChunkCount(size: number): number {
  if (!Number.isSafeInteger(size) || size <= 0 || size > ARENA_FILE_SHARE_MAX_BYTES) return 0;
  return Math.ceil(size / ARENA_FILE_CHUNK_BYTES);
}

export function decodeArenaFileChunk(data: unknown, index: number, size: number): Uint8Array | null {
  const totalChunks = getArenaFileChunkCount(size);
  if (!totalChunks || !Number.isInteger(index) || index < 0 || index >= totalChunks) return null;
  if (typeof data !== 'string' || data.length > MAX_ARENA_BASE64_CHUNK_CHARS) return null;
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) return null;
  const expectedBytes = Math.min(ARENA_FILE_CHUNK_BYTES, size - index * ARENA_FILE_CHUNK_BYTES);
  if (data.length !== 4 * Math.ceil(expectedBytes / 3)) return null;

  try {
    const binary = atob(data);
    if (binary.length !== expectedBytes) return null;
    const bytes = new Uint8Array(expectedBytes);
    for (let offset = 0; offset < binary.length; offset += 1) bytes[offset] = binary.charCodeAt(offset);
    return bytes;
  } catch {
    return null;
  }
}
