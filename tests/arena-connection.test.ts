import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildArenaWebSocketUrl,
  normalizeArenaServerOrigin,
  persistArenaServerOrigin,
  readArenaServerOrigin,
} from '../src/arena/arenaConnection.ts';

describe('Arena LAN server connection', () => {
  it('normalizes local addresses and derives the correct WebSocket endpoint', () => {
    assert.equal(normalizeArenaServerOrigin('192.168.1.20:3000', 'https://snakecity.example'), 'http://192.168.1.20:3000');
    assert.equal(buildArenaWebSocketUrl('https://snakecity.example/anything'), 'wss://snakecity.example/ws/arena');
    assert.equal(buildArenaWebSocketUrl('http://192.168.1.20:3000'), 'ws://192.168.1.20:3000/ws/arena');
  });

  it('rejects unsafe URL forms and persists only normalized origins', () => {
    assert.equal(normalizeArenaServerOrigin('javascript:alert(1)', 'https://snakecity.example'), null);
    assert.equal(normalizeArenaServerOrigin('https://user:pass@example.com', 'https://snakecity.example'), null);
    assert.equal(normalizeArenaServerOrigin('https://example.com/?token=secret', 'https://snakecity.example'), null);
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };
    assert.equal(persistArenaServerOrigin(storage, '192.168.0.4:3000/path'), true);
    assert.equal(readArenaServerOrigin(storage, 'https://snakecity.example'), 'http://192.168.0.4:3000');
  });
});
