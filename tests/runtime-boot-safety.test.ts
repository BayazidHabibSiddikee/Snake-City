import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isDevRuntimeModuleUrl, SW_CACHE_NAMES } from '../src/offlineCache.ts';

describe('Runtime boot & interactive overlay safety', () => {
  it('excludes Vite dev source modules from Service Worker core asset caching', () => {
    const devUrls = [
      'http://localhost:3000/src/game.ts',
      'http://localhost:3000/src/ui.ts?t=1700000000',
      'http://localhost:3000/@vite/client',
      'http://localhost:3000/@fs/app/applet/src/index.ts',
      'http://localhost:3000/@id/__x00__virtual:test',
      'http://localhost:3000/node_modules/.vite/deps/three.js?v=abc123',
      'http://localhost:3000/src/index.css?direct',
      'http://localhost:3000/assets/index.js.map',
    ];
    for (const url of devUrls) {
      assert.equal(isDevRuntimeModuleUrl(url), true, `Expected dev/module URL to be excluded: ${url}`);
    }

    const prodUrls = [
      'http://localhost:3000/',
      'http://localhost:3000/?mode=browser',
      'http://localhost:3000/manifest.json',
      'http://localhost:3000/favicon.ico',
      'http://localhost:3000/icons/icon-192.png',
      'http://localhost:3000/assets/index-8f4a21c0.js',
      'http://localhost:3000/assets/index-8f4a21c0.css',
    ];
    for (const url of prodUrls) {
      assert.equal(isDevRuntimeModuleUrl(url), false, `Expected production asset to be allowed: ${url}`);
    }
  });

  it('keeps public/sw.js cache version synchronized with offlineCache.ts', () => {
    const swSrc = fs.readFileSync(path.resolve('public/sw.js'), 'utf8');
    assert.match(swSrc, /const SW_VERSION = '3\.0\.0';/);
    assert.match(swSrc, new RegExp(`const CORE_CACHE = '${SW_CACHE_NAMES.core}';`));
    assert.match(swSrc, /isViteDevOrModuleAsset/);
  });

  it('ensures interactive overlays inside .ui-layer declare pointer-events: auto', () => {
    const css = fs.readFileSync(path.resolve('src/index.css'), 'utf8');
    const selectors = [
      '.tutorial-overlay',
      '.chromium-portal-backdrop',
      '.mobile-orientation-banner',
      '.mobile-left-cluster',
      '.mobile-action-row',
      '.offline-status-banner',
    ];
    for (const sel of selectors) {
      const idx = css.indexOf(`${sel} {`);
      assert.notEqual(idx, -1, `Expected CSS block for ${sel}`);
      const end = css.indexOf('}', idx);
      const block = css.slice(idx, end + 1);
      assert.match(block, /pointer-events:\s*auto;/, `${sel} must set pointer-events: auto`);
    }
  });

  it('keeps the in-game pause menu focused while preserving advanced tools behind disclosure', () => {
    const ui = fs.readFileSync(path.resolve('src/ui.ts'), 'utf8');
    const pauseStart = ui.indexOf('<!-- PAUSE MODAL -->');
    const pauseEnd = ui.indexOf('<!-- PORTAL LOOT RELIQUARY MODAL -->', pauseStart);
    assert.ok(pauseStart >= 0 && pauseEnd > pauseStart, 'Expected pause modal source block');
    const pause = ui.slice(pauseStart, pauseEnd);
    assert.match(pause, /class="modal-actions pause-quick-actions"/);
    assert.match(pause, /id="pausePortalBrowserBtn"/);
    assert.match(pause, /id="pauseMultiplayerArenaBtn"/);
    assert.match(pause, /<details class="pause-advanced-tools">/);
    assert.match(pause, /id="pauseGlobalRankingBtn"/);
    assert.equal((pause.match(/<button\b/g) ?? []).length, 19, 'Pause controls should not duplicate or grow unexpectedly');
  });
});
