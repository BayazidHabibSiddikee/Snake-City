import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BEAST_DISCOVERY_SIGHT_RADIUS,
  enqueueBeastDiscoveryNotice,
  formatBeastDiscoveryCopy,
  getBeastDiscoveryAccentHex,
  type BeastDiscoveryNotice,
} from '../src/beastDiscovery.ts';

function makeNotice(overrides: Partial<BeastDiscoveryNotice> = {}): BeastDiscoveryNotice {
  return {
    speciesId: 'dire_ridge_wolf',
    kind: 'wolf',
    biome: 'mountain',
    name: 'Dire Ridge Wolf',
    epithet: 'Frost-Crowned Pack Stalker',
    classification: 'Alpine Predator',
    habitat: 'Lower Pine Foothills & Granite Passes',
    portraitUrl: '/mock/wolf.jpg',
    portraitToneClass: 'tone-alpine',
    threatRating: 'common',
    threatLabel: 'Common',
    isBoss: false,
    discoveryKind: 'sighted',
    discoveredCount: 0,
    sightedCount: 1,
    totalSpeciesCount: 10,
    accentHex: '#3de095',
    ...overrides,
  };
}

describe('Beast Discovery Notification Engine (src/beastDiscovery.ts)', () => {
  it('assigns distinct accent colors by threat tier and boss status', () => {
    assert.equal(getBeastDiscoveryAccentHex('common', false), '#3de095');
    assert.equal(getBeastDiscoveryAccentHex('elite', false), '#c084fc');
    assert.equal(getBeastDiscoveryAccentHex('legendary', false), '#f2c14e');
    assert.equal(getBeastDiscoveryAccentHex('common', true), '#f2c14e');
    assert.ok(BEAST_DISCOVERY_SIGHT_RADIUS >= 36);
  });

  it('formats sighted and cataloged discovery copy with Bestiary CTAs', () => {
    const sightedCopy = formatBeastDiscoveryCopy(makeNotice({ discoveryKind: 'sighted', sightedCount: 2 }));
    assert.equal(sightedCopy.kicker, 'New Beast Discovered · 2 / 10');
    assert.match(sightedCopy.subtitle, /Alpine Predator/);
    assert.match(sightedCopy.ctaLabel, /Bestiary/i);

    const catalogedCopy = formatBeastDiscoveryCopy(
      makeNotice({ discoveryKind: 'cataloged', discoveredCount: 3 }),
    );
    assert.equal(catalogedCopy.kicker, 'Bestiary Entry Unlocked · 3 / 10');
    assert.match(catalogedCopy.subtitle, /Frost-Crowned Pack Stalker/);
    assert.match(catalogedCopy.ctaLabel, /Bestiary/i);
  });

  it('deduplicates, queues multiple species, and upgrades sighted notices in place when cataloged', () => {
    const wolfSighted = makeNotice({ speciesId: 'dire_ridge_wolf', discoveryKind: 'sighted' });
    const wolfCataloged = makeNotice({
      speciesId: 'dire_ridge_wolf',
      discoveryKind: 'cataloged',
      discoveredCount: 1,
    });
    const eagleSighted = makeNotice({
      speciesId: 'stormcrest_roc',
      kind: 'eagle',
      name: 'Stormcrest Roc',
      threatRating: 'elite',
      threatLabel: 'Elite',
      discoveryKind: 'sighted',
      sightedCount: 2,
    });

    // First sighting presents immediately
    const r1 = enqueueBeastDiscoveryNotice(null, [], wolfSighted);
    assert.equal(r1.action, 'present_now');
    assert.equal(r1.nextActive?.speciesId, 'dire_ridge_wolf');
    assert.equal(r1.nextQueue.length, 0);

    // Duplicate sighting is ignored
    const rDup = enqueueBeastDiscoveryNotice(r1.nextActive, r1.nextQueue, wolfSighted);
    assert.equal(rDup.action, 'ignored');

    // Second distinct species queues cleanly behind active pop-up
    const r2 = enqueueBeastDiscoveryNotice(r1.nextActive, r1.nextQueue, eagleSighted);
    assert.equal(r2.action, 'queued');
    assert.equal(r2.nextQueue.length, 1);
    assert.equal(r2.nextQueue[0].speciesId, 'stormcrest_roc');

    // Defeating active sighted species upgrades active pop-up cleanly instead of duplicating
    const rUpgrade = enqueueBeastDiscoveryNotice(r2.nextActive, r2.nextQueue, wolfCataloged);
    assert.equal(rUpgrade.action, 'upgrade_active');
    assert.equal(rUpgrade.nextActive?.discoveryKind, 'cataloged');
    assert.equal(rUpgrade.nextQueue.length, 1);

    // Sighted never downgrades an already cataloged active pop-up
    const rNoDowngrade = enqueueBeastDiscoveryNotice(rUpgrade.nextActive, rUpgrade.nextQueue, wolfSighted);
    assert.equal(rNoDowngrade.action, 'ignored');
    assert.equal(rNoDowngrade.nextActive?.discoveryKind, 'cataloged');

    // Queued sighted species also upgrades in place when cataloged
    const eagleCataloged = makeNotice({
      speciesId: 'stormcrest_roc',
      kind: 'eagle',
      name: 'Stormcrest Roc',
      discoveryKind: 'cataloged',
      discoveredCount: 2,
    });
    const rQueuedUpgrade = enqueueBeastDiscoveryNotice(rUpgrade.nextActive, rUpgrade.nextQueue, eagleCataloged);
    assert.equal(rQueuedUpgrade.action, 'queued');
    assert.equal(rQueuedUpgrade.nextQueue.length, 1);
    assert.equal(rQueuedUpgrade.nextQueue[0].discoveryKind, 'cataloged');
  });
});
