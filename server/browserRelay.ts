import net from 'node:net';
import { extractMappedIpv4 } from './security.ts';

export type BrowserRelayMode = 'disabled' | 'loopback' | 'private';

export function readBrowserRelayMode(value: string | undefined, production: boolean): BrowserRelayMode {
  if (value === undefined) return production ? 'disabled' : 'loopback';
  return value === 'private' || value === 'loopback' ? value : 'disabled';
}

function localAddress(address: string, allowLan: boolean): boolean {
  const ip = address.replace(/^\[|\]$/g, '').toLowerCase();
  const normalized = extractMappedIpv4(ip) ?? ip;
  if (normalized === '::1') return true;
  if (net.isIPv4(normalized)) {
    const [a, b] = normalized.split('.').map(Number);
    return a === 127 || (allowLan && (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)));
  }
  return allowLan && net.isIPv6(normalized) && /^f[cd][0-9a-f]{2}:/.test(normalized);
}

/** No public relay, even with a forged forwarded client address. Private mode
 * is for a directly connected, firewall-protected personal/LAN server only. */
export function browserRelayAllowed(mode: BrowserRelayMode, peer: string | undefined, host: string | undefined, forwarded: boolean, fetchSite: string | undefined): boolean {
  if (mode === 'disabled' || forwarded || !peer || !host) return false;
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return false;
  if (!localAddress(peer, mode === 'private')) return false;
  try {
    const parsed = new URL('http://' + host);
    if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) return false;
    return parsed.hostname === 'localhost' || localAddress(parsed.hostname, mode === 'private');
  } catch { return false; }
}

/** One shared in-flight budget for page and media routes, with idempotent leases. */
export class BrowserRelayBudget {
  private active = 0;
  private readonly clients = new Map<string, number>();
  private readonly maxTotal: number;
  private readonly maxPerClient: number;
  constructor(maxTotal = 8, maxPerClient = 2) {
    this.maxTotal = maxTotal;
    this.maxPerClient = maxPerClient;
  }
  acquire(client: string): (() => void) | null {
    const count = this.clients.get(client) ?? 0;
    if (this.active >= this.maxTotal || count >= this.maxPerClient) return null;
    this.active++;
    this.clients.set(client, count + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      const remaining = (this.clients.get(client) ?? 1) - 1;
      if (remaining) this.clients.set(client, remaining);
      else this.clients.delete(client);
    };
  }
}
