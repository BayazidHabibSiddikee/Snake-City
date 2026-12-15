const VAULT_KEY = 'SERPENT_PEAKS_LOCAL_VAULT_V1';

export interface VaultRecord { site: string; username: string; password: string; }
interface StoredVault { salt: string; iv: string; payload: string; }

const encode = (bytes: Uint8Array): string => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};
const decode = (value: string): Uint8Array => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

async function deriveKey(master: string, salt: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(master), 'PBKDF2', false, ['deriveKey']);
  const safeSalt = new Uint8Array(new ArrayBuffer(salt.byteLength));
  safeSalt.set(salt);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: safeSalt.buffer, iterations: 150_000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function saveLocalVault(master: string, records: VaultRecord[]): Promise<void> {
  if (master.length < 8) throw new Error('Use a master password of at least 8 characters.');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(master, salt);
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(records)));
  localStorage.setItem(VAULT_KEY, JSON.stringify({ salt: encode(salt), iv: encode(iv), payload: encode(new Uint8Array(encrypted)) } satisfies StoredVault));
}

export async function unlockLocalVault(master: string): Promise<VaultRecord[]> {
  const raw = localStorage.getItem(VAULT_KEY);
  if (!raw) return [];
  const stored = JSON.parse(raw) as StoredVault;
  const key = await deriveKey(master, decode(stored.salt));
  const iv = decode(stored.iv);
  const payload = decode(stored.payload);
  const safeIv = new Uint8Array(new ArrayBuffer(iv.byteLength));
  safeIv.set(iv);
  const safePayload = new Uint8Array(new ArrayBuffer(payload.byteLength));
  safePayload.set(payload);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: safeIv.buffer }, key, safePayload.buffer);
  const parsed = JSON.parse(new TextDecoder().decode(plain));
  return Array.isArray(parsed) ? parsed.filter((item): item is VaultRecord => item && typeof item.site === 'string' && typeof item.username === 'string' && typeof item.password === 'string') : [];
}

export function hasLocalVault(): boolean {
  return Boolean(localStorage.getItem(VAULT_KEY));
}
