import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('PWA manifest exposes every primary SnakeCity destination', async () => {
  const manifest = JSON.parse(
    await readFile(new URL('../public/manifest.json', import.meta.url), 'utf8'),
  );
  const shortcuts = new Map(manifest.shortcuts.map((shortcut) => [shortcut.short_name, shortcut.url]));
  assert.equal(shortcuts.get('Play Game'), '/');
  assert.equal(shortcuts.get('Browser'), '/?mode=browser');
  assert.equal(shortcuts.get('Study Center'), '/?mode=study');
  assert.equal(shortcuts.get('Battle Arena'), '/?mode=arena');
});
