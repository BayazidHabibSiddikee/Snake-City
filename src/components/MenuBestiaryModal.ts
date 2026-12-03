import {
  BestiaryDossierTab,
  BestiaryFilter,
  BestiarySnapshot,
  buildBestiarySnapshot,
  matchesBestiaryQuery,
  renderBestiaryCrestSvg,
  renderBestiaryDossierHtml,
  renderThreatBadgeHtml,
} from '../bestiary';
import { loadJourneyProgress } from '../evolution';
import type { BestiaryEntryId } from '../types';

export interface MenuBestiaryModalOptions {
  mountTarget: HTMLElement;
  onEnterWorld?: () => void;
}

/**
 * Standalone Bestiary Panel modal for the Main Menu (`MainMenuShell`).
 * Reads persisted discovery & hunt records from localStorage with zero Three.js overhead,
 * sharing the exact dossier layout (Threat Level, Habitat & Territory, Detailed Lore) with GameUI.
 */
export class MenuBestiaryModal {
  private readonly backdrop: HTMLDivElement;
  private readonly summaryMetaEl: HTMLElement;
  private readonly searchInput: HTMLInputElement;
  private readonly searchClearBtn: HTMLButtonElement;
  private readonly indexEl: HTMLElement;
  private readonly dossierEl: HTMLElement;
  private readonly onEnterWorld?: () => void;
  private readonly onKeyDown: (e: KeyboardEvent) => void;

  private activeFilter: BestiaryFilter = 'discovered';
  private searchQuery = '';
  private selectedSpeciesId: BestiaryEntryId = 'dire_ridge_wolf';
  private activeDossierTab: BestiaryDossierTab = 'dossier';
  private destroyed = false;

  constructor(options: MenuBestiaryModalOptions) {
    this.onEnterWorld = options.onEnterWorld;

    this.backdrop = document.createElement('div');
    this.backdrop.className = 'modal-backdrop hidden menu-bestiary-backdrop';
    this.backdrop.setAttribute('role', 'dialog');
    this.backdrop.setAttribute('aria-modal', 'true');
    this.backdrop.setAttribute('aria-labelledby', 'menuBestiaryTitle');

    this.backdrop.innerHTML = `
      <div class="modal-card bestiary-card">
        <div class="bestiary-header">
          <div class="bestiary-header-copy">
            <p class="bestiary-meta-line" id="menuBestiaryMeta">0 of 10 Beasts Discovered · 0 of 30 Lore Chapters</p>
            <h2 class="bestiary-title" id="menuBestiaryTitle">Magical Bestiary</h2>
            <p class="bestiary-sub">Inspect threat levels, habitats, and unlocked field lore for every beast discovered across the Serpent Peaks.</p>
          </div>
          <div class="bestiary-controls-row">
            <div class="bestiary-search-wrap">
              <svg class="bestiary-search-icon" viewBox="0 0 20 20" width="15" height="15" aria-hidden="true">
                <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" stroke-width="1.8" />
                <line x1="12.7" y1="12.7" x2="17.2" y2="17.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
              </svg>
              <input
                type="search"
                id="menuBestiarySearchInput"
                class="bestiary-search-input"
                placeholder="Search beast, habitat, threat, or lore..."
                aria-label="Search discovered beasts by name, habitat, threat, or lore"
                autocomplete="off"
                spellcheck="false"
              />
              <button
                type="button"
                id="menuBestiarySearchClear"
                class="bestiary-search-clear hidden"
                aria-label="Clear search query"
              >×</button>
            </div>
            <div class="bestiary-filter-bar" role="tablist" aria-label="Filter bestiary entries">
              <button type="button" class="bestiary-filter-btn active" data-mbfilter="discovered" role="tab" aria-selected="true">Discovered</button>
              <button type="button" class="bestiary-filter-btn" data-mbfilter="all" role="tab" aria-selected="false">All Species</button>
              <button type="button" class="bestiary-filter-btn" data-mbfilter="mountain" role="tab" aria-selected="false">Alpine</button>
              <button type="button" class="bestiary-filter-btn" data-mbfilter="jungle" role="tab" aria-selected="false">Jungle</button>
              <span class="bestiary-filter-sep" aria-hidden="true"></span>
              <button type="button" class="bestiary-filter-btn filter-threat-common" data-mbfilter="common" role="tab" aria-selected="false">Common</button>
              <button type="button" class="bestiary-filter-btn filter-threat-elite" data-mbfilter="elite" role="tab" aria-selected="false">Elite</button>
              <button type="button" class="bestiary-filter-btn filter-threat-legendary" data-mbfilter="legendary" role="tab" aria-selected="false">Legendary</button>
            </div>
          </div>
        </div>

        <div class="bestiary-columns">
          <nav class="bestiary-index" id="menuBestiaryIndex" aria-label="Discovered beasts index"></nav>
          <article class="bestiary-dossier" id="menuBestiaryDossier"></article>
        </div>

        <div class="bestiary-footer">
          <button type="button" class="secondary-cta compact" id="menuBestiaryPlayBtn">Enter 3D World</button>
          <button type="button" class="primary-cta compact" id="menuBestiaryCloseBtn">Close Bestiary</button>
        </div>
      </div>
    `;

    options.mountTarget.appendChild(this.backdrop);

    this.summaryMetaEl = this.backdrop.querySelector('#menuBestiaryMeta')!;
    this.searchInput = this.backdrop.querySelector('#menuBestiarySearchInput')!;
    this.searchClearBtn = this.backdrop.querySelector('#menuBestiarySearchClear')!;
    this.indexEl = this.backdrop.querySelector('#menuBestiaryIndex')!;
    this.dossierEl = this.backdrop.querySelector('#menuBestiaryDossier')!;

    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop) {
        this.close();
      }
    });

    this.backdrop.querySelector('#menuBestiaryCloseBtn')!.addEventListener('click', () => {
      this.close();
    });

    this.backdrop.querySelector('#menuBestiaryPlayBtn')!.addEventListener('click', () => {
      this.close();
      this.onEnterWorld?.();
    });

    this.searchInput.addEventListener('input', () => {
      this.searchQuery = this.searchInput.value;
      this.searchClearBtn.classList.toggle('hidden', this.searchQuery.length === 0);
      this.render();
    });

    this.searchClearBtn.addEventListener('click', () => {
      this.searchQuery = '';
      this.searchInput.value = '';
      this.searchClearBtn.classList.add('hidden');
      this.render();
      this.searchInput.focus();
    });

    this.backdrop.querySelectorAll<HTMLButtonElement>('.bestiary-filter-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const filter = btn.dataset.mbfilter as BestiaryFilter | undefined;
        if (!filter) return;
        this.activeFilter = filter;
        this.render();
      });
    });

    this.indexEl.addEventListener('click', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLButtonElement>('.bestiary-row');
      if (!row || !row.dataset.species) return;
      this.selectedSpeciesId = row.dataset.species as BestiaryEntryId;
      this.render();
    });

    this.dossierEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const tabBtn = target.closest<HTMLButtonElement>('[data-bdossier-tab]');
      if (tabBtn) {
        const nextTab = tabBtn.dataset.bdossierTab as BestiaryDossierTab | undefined;
        if (nextTab && nextTab !== this.activeDossierTab) {
          this.activeDossierTab = nextTab;
          this.render();
        }
        return;
      }
      if (target.closest('#menuBestiaryShowAllBtn')) {
        this.activeFilter = 'all';
        this.searchQuery = '';
        this.searchInput.value = '';
        this.searchClearBtn.classList.add('hidden');
        this.render();
      }
    });

    this.onKeyDown = (e: KeyboardEvent) => {
      if (this.destroyed || this.backdrop.classList.contains('hidden')) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      }
    };
    window.addEventListener('keydown', this.onKeyDown);
  }

  public open(): void {
    if (this.destroyed) return;
    const snap = this.loadSnapshot();
    // Default to 'discovered' when the player has discovered beasts, or 'all' if brand new
    this.activeFilter = snap.discoveredCount > 0 ? 'discovered' : 'all';
    const firstDiscovered = snap.entries.find((e) => e.discovered);
    if (firstDiscovered) {
      this.selectedSpeciesId = firstDiscovered.def.id;
    }
    this.backdrop.classList.remove('hidden');
    this.render(snap);
  }

  public close(): void {
    if (this.destroyed) return;
    this.backdrop.classList.add('hidden');
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    window.removeEventListener('keydown', this.onKeyDown);
    this.backdrop.remove();
  }

  private loadSnapshot(): BestiarySnapshot {
    const saved = loadJourneyProgress();
    return buildBestiarySnapshot(saved.bestiary ?? {}, saved.level);
  }

  private render(preloaded?: BestiarySnapshot): void {
    const snap = preloaded ?? this.loadSnapshot();

    this.summaryMetaEl.textContent =
      `${snap.discoveredCount} of ${snap.totalSpeciesCount} Beasts Discovered · ` +
      `${snap.unlockedLoreCount} of ${snap.totalLoreCount} Lore Chapters · ` +
      `${snap.totalDefeated} Vanquished`;

    this.backdrop.querySelectorAll<HTMLButtonElement>('.bestiary-filter-btn').forEach((btn) => {
      const filter = btn.dataset.mbfilter;
      const active = filter === this.activeFilter;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      if (filter === 'discovered') {
        btn.textContent = `Discovered (${snap.discoveredCount})`;
      }
    });

    const hasSearch = this.searchQuery.trim().length > 0;
    const filtered = snap.entries.filter((entry) => {
      if (this.activeFilter === 'discovered' && !entry.discovered) return false;
      if (this.activeFilter === 'mountain' && entry.def.biome !== 'mountain') return false;
      if (this.activeFilter === 'jungle' && entry.def.biome !== 'jungle') return false;
      if (
        (this.activeFilter === 'common' ||
          this.activeFilter === 'elite' ||
          this.activeFilter === 'legendary') &&
        entry.threat.rating !== this.activeFilter
      ) {
        return false;
      }
      return matchesBestiaryQuery(entry, this.searchQuery);
    });

    if (filtered.length === 0) {
      const safeQuery = this.searchQuery
        .trim()
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
      this.indexEl.innerHTML = `
        <div class="bestiary-empty-index">
          <p class="bestiary-empty-title">${hasSearch ? 'No matching beasts' : 'No discovered beasts yet'}</p>
          <p class="bestiary-empty-copy">${
            hasSearch
              ? `No Bestiary entries matched “${safeQuery}” under this filter.`
              : 'Explore the Alpine Continent and Jungle Highlands to discover wild creatures and unlock their lore.'
          }</p>
        </div>
      `;
      this.dossierEl.innerHTML = `
        <div class="bestiary-empty-dossier">
          <div class="bestiary-empty-crest">${renderBestiaryCrestSvg('guardian')}</div>
          <h3 class="bestiary-empty-heading">${
            hasSearch ? `No Specimens Match “${safeQuery}”` : 'Bestiary Awaiting Field Discoveries'
          }</h3>
          <p class="bestiary-empty-copy">${
            hasSearch
              ? 'Try another creature name, habitat, threat tier, or lore keyword.'
              : 'Encounter beasts in the 3D world to unlock their habitats, threat assessments, and detailed field lore—or browse All Species to preview sighting rumors.'
          }</p>
          <button type="button" class="secondary-cta compact" id="menuBestiaryShowAllBtn">Browse All Species</button>
        </div>
      `;
      return;
    }

    if (!filtered.some((e) => e.def.id === this.selectedSpeciesId)) {
      this.selectedSpeciesId = filtered[0].def.id;
    }
    const selected = filtered.find((e) => e.def.id === this.selectedSpeciesId) ?? filtered[0];

    this.indexEl.innerHTML = filtered
      .map((entry) => {
        const isSel = entry.def.id === selected.def.id;
        const biomeName = entry.def.biome === 'jungle' ? 'Jungle' : 'Alpine';
        const statusLine = entry.cataloged
          ? `${biomeName} · ${entry.record.defeatedCount} vanquished · ${entry.unlockedLoreCount}/${entry.totalLoreCount} lore`
          : entry.discovered
            ? `${biomeName} · Discovered · ${entry.unlockedLoreCount}/${entry.totalLoreCount} lore`
            : `${biomeName} · Uncharted`;
        const displayTitle = entry.discovered ? entry.def.name : 'Uncharted Specimen';
        const thumbClass = entry.cataloged
          ? entry.def.portraitToneClass
          : entry.discovered
            ? `${entry.def.portraitToneClass} is-sighted`
            : 'is-masked';
        return `
          <button type="button" class="bestiary-row${isSel ? ' active' : ''}${entry.discovered ? ' discovered' : ''}${entry.def.isBoss ? ' is-boss' : ''} row-threat-${entry.threat.rating}" data-species="${entry.def.id}">
            <div class="bestiary-thumb-wrap ${thumbClass}">
              <img class="bestiary-thumb-img" src="${entry.def.portraitUrl}" alt="${displayTitle}" referrerpolicy="no-referrer" />
              <div class="bestiary-thumb-fallback hidden">${renderBestiaryCrestSvg(entry.def.kind)}</div>
            </div>
            <div class="bestiary-row-body">
              <div class="bestiary-row-top">
                <span class="bestiary-row-title">${displayTitle}</span>
                ${renderThreatBadgeHtml(entry.threat, 'compact', !entry.discovered)}
              </div>
              <div class="bestiary-row-meta">${statusLine}</div>
            </div>
          </button>
        `;
      })
      .join('');

    this.dossierEl.innerHTML = renderBestiaryDossierHtml(
      selected,
      snap.playerLevel,
      false,
      this.activeDossierTab,
    );

    this.backdrop.querySelectorAll<HTMLImageElement>('img.bestiary-thumb-img, img.bestiary-hero-img').forEach((img) => {
      img.addEventListener(
        'error',
        () => {
          img.classList.add('hidden');
          const fb = img.parentElement?.querySelector('.bestiary-thumb-fallback, .bestiary-hero-fallback');
          fb?.classList.remove('hidden');
        },
        { once: true },
      );
    });
  }
}
