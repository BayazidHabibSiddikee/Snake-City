import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_BESTIARY_INTERACTION_HISTORY,
  appendBestiaryInteraction,
  formatBestiaryInteractionTimestamp,
  renderBestiaryInteractionHistoryTabHtml,
  sanitizeBestiaryInteractions,
} from '../src/bestiaryHistory.ts';
import type { BestiaryInteractionEntry, BestiaryRecord } from '../src/types.ts';

function makeEntry(overrides: Partial<BestiaryInteractionEntry> = {}): BestiaryInteractionEntry {
  return {
    timestamp: 1_700_000_000_000,
    location: 'Pine Valley Foothills',
    altitudeMeters: 120,
    weather: 'mist',
    weatherLabel: 'Highland Mist',
    circumstance: 'Spotted prowling territory during Highland Mist.',
    outcome: 'sighted',
    playerLevel: 2,
    ...overrides,
  };
}

describe('Bestiary Interaction History (src/bestiaryHistory.ts)', () => {
  it('retains strictly the last three interactions in reverse-chronological order', () => {
    let list: BestiaryInteractionEntry[] = [];
    list = appendBestiaryInteraction(
      list,
      makeEntry({ timestamp: 1_000, location: 'Location One', outcome: 'vanquished' }),
    );
    list = appendBestiaryInteraction(
      list,
      makeEntry({ timestamp: 30_000, location: 'Location Two', outcome: 'vanquished' }),
    );
    list = appendBestiaryInteraction(
      list,
      makeEntry({ timestamp: 60_000, location: 'Location Three', outcome: 'engaged' }),
    );
    list = appendBestiaryInteraction(
      list,
      makeEntry({ timestamp: 95_000, location: 'Location Four', outcome: 'vanquished' }),
    );

    assert.equal(list.length, MAX_BESTIARY_INTERACTION_HISTORY);
    assert.deepEqual(
      list.map((e) => e.location),
      ['Location Four', 'Location Three', 'Location Two'],
    );
  });

  it('consolidates escalating outcomes within a single skirmish at the same location instead of duplicating slots', () => {
    const baseTs = 500_000;
    let list = appendBestiaryInteraction(
      [makeEntry({ timestamp: 100_000, location: 'Summit Ridge', outcome: 'vanquished' })],
      makeEntry({
        timestamp: baseTs,
        location: 'High Mountain Pass',
        outcome: 'sighted',
        circumstance: 'Spotted prowling territory.',
      }),
    );
    assert.equal(list.length, 2);

    // Same skirmish escalates sighted -> engaged within 4 seconds
    list = appendBestiaryInteraction(
      list,
      makeEntry({
        timestamp: baseTs + 4_000,
        location: 'High Mountain Pass',
        outcome: 'engaged',
        circumstance: 'Engaged with serpent Dou Qi magic.',
      }),
    );
    assert.equal(list.length, 2);
    assert.equal(list[0].outcome, 'engaged');

    // Same skirmish escalates engaged -> vanquished within 10 seconds
    list = appendBestiaryInteraction(
      list,
      makeEntry({
        timestamp: baseTs + 10_000,
        location: 'High Mountain Pass',
        outcome: 'vanquished',
        circumstance: 'Vanquished in combat at Stage 3.',
      }),
    );
    assert.equal(list.length, 2);
    assert.equal(list[0].outcome, 'vanquished');
    assert.equal(list[1].location, 'Summit Ridge');

    // Fighting a second specimen immediately after creates a new entry
    list = appendBestiaryInteraction(
      list,
      makeEntry({
        timestamp: baseTs + 12_000,
        location: 'High Mountain Pass',
        outcome: 'sighted',
        circumstance: 'Second specimen spotted nearby.',
      }),
    );
    assert.equal(list.length, 3);
    assert.equal(list[0].outcome, 'sighted');
    assert.equal(list[1].outcome, 'vanquished');
  });

  it('sanitizes persisted interaction history arrays safely and caps length at 3', () => {
    const sanitized = sanitizeBestiaryInteractions([
      {
        timestamp: 123456,
        location: '  Jade Sanctuary\n  ',
        altitudeMeters: -25,
        weather: 'storm',
        weatherLabel: 'Thunder Gale',
        circumstance: 'Emerged from ambush',
        outcome: 'ambush',
        playerLevel: 99,
      },
      { invalid: true },
      { location: 'Pass 2', outcome: 'unknown_mode', weather: 'bad_weather', playerLevel: 0 },
      { location: 'Pass 3', outcome: 'vanquished' },
      { location: 'Pass 4', outcome: 'sighted' },
    ]);

    assert.equal(sanitized.length, 3);
    assert.equal(sanitized[0].location, 'Jade Sanctuary');
    assert.equal(sanitized[0].altitudeMeters, 0);
    assert.equal(sanitized[0].playerLevel, 12);
    assert.equal(sanitized[0].outcome, 'ambush');
    assert.equal(sanitized[1].outcome, 'sighted');
    assert.equal(sanitized[1].weather, 'mist');
    assert.equal(sanitized[1].playerLevel, 1);
  });

  it('renders escaped location, circumstance, outcome, and legacy fallback in the Interaction History tab HTML', () => {
    const nowMs = 1_700_000_600_000;
    const record: BestiaryRecord = {
      encountered: true,
      inspected: true,
      defeatedCount: 2,
      firstDefeatedAt: nowMs - 120_000,
      firstDefeatedLevel: 3,
      lowestTierDefeated: 3,
      highestAltitudeMeters: 420,
      recentInteractions: [
        makeEntry({
          timestamp: nowMs - 90_000,
          location: 'Ashen Censer Redoubt <T7>',
          altitudeMeters: 420,
          weather: 'ashstorm',
          weatherLabel: 'Volcanic Ashstorm',
          circumstance: 'Vanquished in combat at Stage 5 during Volcanic Ashstorm.',
          outcome: 'vanquished',
          playerLevel: 5,
        }),
      ],
    };

    const html = renderBestiaryInteractionHistoryTabHtml(
      { discovered: true, biomeLabel: 'Alpine Continent', record },
      nowMs,
    );
    assert.match(html, /Showing 1 of 3 slots/);
    assert.match(html, /Ashen Censer Redoubt &lt;T7&gt;/);
    assert.match(html, /420 m alt/);
    assert.match(html, /Volcanic Ashstorm/);
    assert.match(html, /Stage 5/);
    assert.match(html, /1m ago/);
    assert.match(html, /Vanquished/);

    const emptyHtml = renderBestiaryInteractionHistoryTabHtml(
      {
        discovered: true,
        biomeLabel: 'Alpine Continent',
        record: { ...record, recentInteractions: [] },
      },
      nowMs,
    );
    assert.match(emptyHtml, /No Recent Coordinates Logged Yet/);
    assert.match(emptyHtml, /Legacy|Archive summary/i);
    assert.match(formatBestiaryInteractionTimestamp(nowMs - 10_000, nowMs), /Just now/);
  });
});
