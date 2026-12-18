import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const root = new URL('../extensions/snakecity-shield/', import.meta.url);

test('SnakeCity Shield is a bounded Manifest V3 declarative blocker', async () => {
  const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8')) as {
    manifest_version?: number;
    permissions?: string[];
    host_permissions?: string[];
    declarative_net_request?: { rule_resources?: Array<{ id?: string; enabled?: boolean; path?: string }> };
  };
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ['declarativeNetRequest']);
  assert.deepEqual(manifest.host_permissions, ['http://*/*', 'https://*/*']);
  assert.deepEqual(manifest.declarative_net_request?.rule_resources, [
    { id: 'snakecity-shield-rules', enabled: true, path: 'rules.json' },
  ]);

  const rules = JSON.parse(await readFile(new URL('rules.json', root), 'utf8')) as Array<{
    id?: number;
    priority?: number;
    action?: { type?: string };
    condition?: { urlFilter?: string; resourceTypes?: string[] };
  }>;
  assert.ok(rules.length >= 5);
  assert.equal(new Set(rules.map((rule) => rule.id)).size, rules.length);
  for (const rule of rules) {
    assert.equal(rule.action?.type, 'block');
    assert.equal(rule.priority, 1);
    assert.match(rule.condition?.urlFilter ?? '', /^\|\|/);
    assert.ok((rule.condition?.resourceTypes?.length ?? 0) > 0);
  }
});
