import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spatialTabCards, spatialViewportKind } from '../src/browser/spatialWorkspace.ts';
import type { ChromiumTab } from '../src/browser.ts';

const tabs = (count: number): ChromiumTab[] => Array.from({length: count}, (_, i) => ({ id: `t${i}`, title: `Tab ${i}`, url: `https://example.com/${i}`, displayUrl: `https://example.com/${i}`, portalVariant: 'A', history: [], historyIndex: 0, proxyMode: true, isLoading: false }));
for (const count of [1, 4, 12, 24]) test(`Spatial room exposes all ${count} tab records without rendering pages`, () => {
  const list = tabs(count);
  const cards = spatialTabCards(list, `t${count - 1}`, () => true);
  assert.equal(cards.length, count);
  assert.equal(cards.filter(t => t.selected).length, 1);
  assert.equal(cards.at(-1)?.id, `t${count - 1}`);
  assert.equal(spatialViewportKind(true, false, true, false), 'none');
  assert.equal(spatialViewportKind(true, false, false, false), 'none');
});
test('Study mode filters disallowed cards and viewport budget selects one surface', () => {
  assert.deepEqual(spatialTabCards(tabs(4), 't3', url => url.endsWith('/3')).map(t => t.id), ['t3']);
  assert.equal(spatialViewportKind(false, true, true, false), 'none');
  assert.equal(spatialViewportKind(false, false, true, false), 'native');
  assert.equal(spatialViewportKind(false, false, true, true), 'frame');
  assert.equal(spatialViewportKind(false, false, false, false), 'frame');
});

test('Committed location survives sleeping, redirect replaces navigation, back/forward history stays coherent', async () => {
  const { commitSpatialLocation } = await import('../src/browser/spatialWorkspace.ts');
  const tab = tabs(1)[0];
  tab.history = [tab.url];
  assert.equal(commitSpatialLocation(tab, 'https://example.com/redirected', true), true);
  assert.deepEqual(tab.history, ['https://example.com/redirected']);
  assert.equal(tab.url, 'https://example.com/redirected');
  assert.equal(commitSpatialLocation(tab, 'https://example.com/article', false), true);
  assert.deepEqual(tab.history, ['https://example.com/redirected', 'https://example.com/article']);
  assert.equal(tab.historyIndex, 1);
  assert.equal(commitSpatialLocation(tab, 'javascript:alert(1)', false), false);
  assert.equal(commitSpatialLocation(tab, 'https://user:password@example.com/', false), false);
  assert.equal(tab.url, 'https://example.com/article');
});

test('3D wings retain access to every screen while bounding live geometry to eight', async () => {
  const { galleryWing, galleryScreenPosition, selectedGalleryWing } = await import('../src/browser/spatialGalleryModel.ts');
  const cards = spatialTabCards(tabs(24), 't23', () => true);
  assert.equal(selectedGalleryWing(cards), 2);
  assert.deepEqual([0,1,2].flatMap(index=>galleryWing(cards,index).cards.map(card=>card.id)), cards.map(card=>card.id));
  assert.equal(galleryWing(cards,100).index,2);
  assert.equal(galleryWing(cards,-1).index,0);
  assert.equal(galleryWing([],5).count,1);
  assert.equal(new Set(Array.from({length:8},(_,i)=>JSON.stringify(galleryScreenPosition(i)))).size,8);
});
