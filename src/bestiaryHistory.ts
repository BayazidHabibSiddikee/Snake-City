import type {
  BestiaryInteractionEntry,
  BestiaryInteractionOutcome,
  BestiaryRecord,
  WeatherMode,
} from './types.ts';

export const MAX_BESTIARY_INTERACTION_HISTORY = 3;
const SKIRMISH_MERGE_WINDOW_MS = 20_000;

const VALID_WEATHERS = new Set<WeatherMode>([
  'clear',
  'mist',
  'fog',
  'rain',
  'storm',
  'blizzard',
  'ashstorm',
]);

const VALID_OUTCOMES = new Set<BestiaryInteractionOutcome>([
  'sighted',
  'ambush',
  'engaged',
  'vanquished',
]);

const OUTCOME_ESCALATION_RANK: Record<BestiaryInteractionOutcome, number> = {
  sighted: 1,
  ambush: 2,
  engaged: 2,
  vanquished: 3,
};

export function escapeBestiaryHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeLine(raw: unknown, maxLen: number, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen);
  return cleaned || fallback;
}

export function normalizeBestiaryInteractionEntry(
  raw: Partial<BestiaryInteractionEntry> | null | undefined,
): BestiaryInteractionEntry | null {
  if (!raw || typeof raw !== 'object') return null;

  const outcome: BestiaryInteractionOutcome =
    typeof raw.outcome === 'string' && VALID_OUTCOMES.has(raw.outcome as BestiaryInteractionOutcome)
      ? (raw.outcome as BestiaryInteractionOutcome)
      : 'sighted';

  const weather: WeatherMode =
    typeof raw.weather === 'string' && VALID_WEATHERS.has(raw.weather as WeatherMode)
      ? (raw.weather as WeatherMode)
      : 'mist';

  const timestamp =
    typeof raw.timestamp === 'number' && Number.isFinite(raw.timestamp) && raw.timestamp > 0
      ? Math.round(raw.timestamp)
      : Date.now();

  const altitudeMeters =
    typeof raw.altitudeMeters === 'number' && Number.isFinite(raw.altitudeMeters)
      ? Math.max(0, Math.round(raw.altitudeMeters))
      : 0;

  const playerLevel =
    typeof raw.playerLevel === 'number' && Number.isFinite(raw.playerLevel)
      ? Math.max(1, Math.min(12, Math.floor(raw.playerLevel)))
      : 1;

  return {
    timestamp,
    location: sanitizeLine(raw.location, 72, 'Mountain Wilds'),
    altitudeMeters,
    weather,
    weatherLabel: sanitizeLine(raw.weatherLabel, 32, 'Highland Mist'),
    circumstance: sanitizeLine(raw.circumstance, 140, 'Encountered in the mountain wilds.'),
    outcome,
    playerLevel,
  };
}

export function sanitizeBestiaryInteractions(raw: unknown): BestiaryInteractionEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: BestiaryInteractionEntry[] = [];
  for (const item of raw) {
    const normalized = normalizeBestiaryInteractionEntry(item as Partial<BestiaryInteractionEntry>);
    if (normalized) {
      out.push(normalized);
      if (out.length >= MAX_BESTIARY_INTERACTION_HISTORY) break;
    }
  }
  return out;
}

/**
 * Records a beast encounter in reverse-chronological order (newest first), capped at the last 3
 * interactions. Consolidates rapid escalation within a single active skirmish at the same location
 * (e.g. sighted -> engaged -> vanquished) so one fight doesn't overwrite all three history slots.
 */
export function appendBestiaryInteraction(
  existing: readonly BestiaryInteractionEntry[] | undefined,
  candidate: BestiaryInteractionEntry,
): BestiaryInteractionEntry[] {
  const normalized = normalizeBestiaryInteractionEntry(candidate);
  const current = sanitizeBestiaryInteractions(existing);
  if (!normalized) return current;

  const top = current[0];
  if (
    top &&
    top.outcome !== 'vanquished' &&
    top.location === normalized.location &&
    Math.abs(normalized.timestamp - top.timestamp) <= SKIRMISH_MERGE_WINDOW_MS
  ) {
    const prevRank = OUTCOME_ESCALATION_RANK[top.outcome];
    const nextRank = OUTCOME_ESCALATION_RANK[normalized.outcome];
    if (nextRank > prevRank) {
      return [normalized, ...current.slice(1)].slice(0, MAX_BESTIARY_INTERACTION_HISTORY);
    }
    return current;
  }

  return [normalized, ...current].slice(0, MAX_BESTIARY_INTERACTION_HISTORY);
}

export function getBestiaryInteractionOutcomeMeta(outcome: BestiaryInteractionOutcome): {
  label: string;
  toneClass: string;
} {
  switch (outcome) {
    case 'vanquished':
      return { label: 'Vanquished', toneClass: 'outcome-vanquished' };
    case 'engaged':
      return { label: 'Engaged', toneClass: 'outcome-engaged' };
    case 'ambush':
      return { label: 'Ambush', toneClass: 'outcome-ambush' };
    case 'sighted':
      return { label: 'Sighted', toneClass: 'outcome-sighted' };
  }
}

export function formatBestiaryInteractionTimestamp(
  timestamp: number,
  nowMs = Date.now(),
): string {
  const safeTs = Number.isFinite(timestamp) && timestamp > 0 ? timestamp : nowMs;
  const diffMs = Math.max(0, nowMs - safeTs);
  let relative = '';
  if (diffMs < 60_000) {
    relative = 'Just now';
  } else if (diffMs < 3_600_000) {
    relative = `${Math.floor(diffMs / 60_000)}m ago`;
  } else if (diffMs < 86_400_000) {
    relative = `${Math.floor(diffMs / 3_600_000)}h ago`;
  } else {
    relative = `${Math.floor(diffMs / 86_400_000)}d ago`;
  }

  const d = new Date(safeTs);
  const formattedDate = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const formattedTime = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${relative} · ${formattedDate}, ${formattedTime}`;
}

export function renderBestiaryInteractionHistoryTabHtml(
  entryData: {
    discovered: boolean;
    biomeLabel: string;
    record: BestiaryRecord;
  },
  nowMs = Date.now(),
): string {
  const { discovered, biomeLabel, record } = entryData;
  const interactions = sanitizeBestiaryInteractions(record.recentInteractions);

  if (interactions.length === 0) {
    const legacyNote =
      discovered && record.firstDefeatedAt !== null
        ? `<p class="bestiary-history-legacy">Archive summary: First cataloged at Stage ${record.firstDefeatedLevel} (peak encounter altitude ${record.highestAltitudeMeters} m).</p>`
        : '';

    return `
      <section class="bestiary-section bestiary-history-section" aria-label="Interaction history">
        <div class="bestiary-section-head">
          <h4 class="bestiary-section-title">Recent Encounters (Last 3)</h4>
          <span class="bestiary-section-note">0 logged</span>
        </div>
        <div class="bestiary-history-empty">
          <p class="bestiary-history-empty-title">${
            discovered ? 'No Recent Coordinates Logged Yet' : 'No Encounters Recorded Yet'
          }</p>
          <p class="bestiary-history-empty-copy">${
            discovered
              ? 'Cross paths with or battle this species in the 3D world to record the last three locations and circumstances here.'
              : `Venture into the ${escapeBestiaryHtml(biomeLabel)} to encounter this beast and automatically log its last three encounter locations and circumstances.`
          }</p>
          ${legacyNote}
        </div>
      </section>
    `;
  }

  const cardsHtml = interactions
    .map((item, idx) => {
      const meta = getBestiaryInteractionOutcomeMeta(item.outcome);
      const timeText = formatBestiaryInteractionTimestamp(item.timestamp, nowMs);
      const ordinalLabel = idx === 0 ? 'Latest Encounter' : `Encounter #${idx + 1}`;
      return `
        <article class="bestiary-history-card ${meta.toneClass}">
          <div class="bestiary-history-card-top">
            <span class="bestiary-history-ordinal">${ordinalLabel}</span>
            <span class="bestiary-history-outcome ${meta.toneClass}">${meta.label}</span>
          </div>
          <div class="bestiary-history-location-row">
            <span class="bestiary-history-location">${escapeBestiaryHtml(item.location)}</span>
            <span class="bestiary-history-alt">${item.altitudeMeters} m alt</span>
          </div>
          <p class="bestiary-history-circumstance">${escapeBestiaryHtml(item.circumstance)}</p>
          <div class="bestiary-history-meta">
            <span>${escapeBestiaryHtml(item.weatherLabel)}</span>
            <span aria-hidden="true">·</span>
            <span>Stage ${item.playerLevel}</span>
            <span aria-hidden="true">·</span>
            <span>${escapeBestiaryHtml(timeText)}</span>
          </div>
        </article>
      `;
    })
    .join('');

  return `
    <section class="bestiary-section bestiary-history-section" aria-label="Interaction history">
      <div class="bestiary-section-head">
        <h4 class="bestiary-section-title">Recent Encounters (Last 3)</h4>
        <span class="bestiary-section-note">Showing ${interactions.length} of ${MAX_BESTIARY_INTERACTION_HISTORY} slots</span>
      </div>
      <div class="bestiary-history-list">
        ${cardsHtml}
      </div>
    </section>
  `;
}
