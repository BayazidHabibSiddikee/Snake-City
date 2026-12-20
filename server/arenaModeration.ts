import { ARENA_FILE_SHARE_MAX_BYTES } from '../src/arena/arenaTypes.ts';
import { ARENA_FILE_CHUNK_BYTES, MAX_ARENA_FILE_CHUNKS } from '../src/arena/fileTransfer.ts';

export const MAX_ARENA_FILE_BYTES = ARENA_FILE_SHARE_MAX_BYTES;
export { ARENA_FILE_CHUNK_BYTES, MAX_ARENA_FILE_CHUNKS };
export const MAX_ACTIVE_FILE_TRANSFERS_PER_CLIENT = 2;

export function sanitizeArenaChatText(raw: unknown, blockedTerms: readonly string[] = []): string {
  if (typeof raw !== 'string') return '';
  let cleaned = raw.replace(/[\r\n\t<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600);
  for (const term of blockedTerms) {
    const normalized = term.trim();
    if (!normalized) continue;
    const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    cleaned = cleaned.replace(new RegExp(escaped, 'gi'), '•••');
  }
  return cleaned;
}

export function sanitizeArenaFileName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\r\n\t<>]/g, ' ')
    .replace(/[\\/]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

export function sanitizeArenaMime(raw: unknown): string {
  if (typeof raw !== 'string') return 'application/octet-stream';
  const cleaned = raw.trim().toLowerCase().slice(0, 100);
  return /^[a-z0-9][a-z0-9!#$&^_.+\-\/]*$/.test(cleaned) ? cleaned : 'application/octet-stream';
}

export function isSafeArenaBase64Chunk(raw: unknown, maxLength = 220_000): raw is string {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= maxLength && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(raw);
}
