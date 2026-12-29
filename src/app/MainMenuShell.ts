import heroArtUrl from '../assets/images/hero_serpent_peaks_1795775367743.webp';
import gameWorldArtUrl from '../assets/images/card_game_world_1795775370616.webp';
import browserWorldArtUrl from '../assets/images/card_browser_world_1795775371271.webp';
import type { GlobalLeaderboardModal } from '../components/GlobalLeaderboardModal';
import type { MenuBestiaryModal } from '../components/MenuBestiaryModal';
import type { ParticleVfxEditorModal } from '../components/ParticleVfxEditorModal';
import { hasServerCheckout, hasSupporterCheckout, SUPPORTER_CHECKOUT_URL } from '../monetization';

interface SavedJourneyPreview {
  hasProgress: boolean;
  level: number;
  peaksCount: number;
  bestScore: number;
  discoveredBeastsCount: number;
  stageLabel: string;
}

const STAGE_TITLES: readonly string[] = [
  'Valley Hatchling',
  'Foothill Viper',
  'Ridge Python',
  'Horned Adder',
  'Highland Wyrm',
  'Cliffside Drake',
  'Cloud Serpent',
  'Naga Initiate',
  'Mountain Naga',
  'Half-Human Mystic',
  'Almost Human',
  'Ascended Human',
];

function readSavedJourneyPreview(): SavedJourneyPreview {
  const fallback: SavedJourneyPreview = {
    hasProgress: false,
    level: 1,
    peaksCount: 0,
    bestScore: 0,
    discoveredBeastsCount: 0,
    stageLabel: STAGE_TITLES[0],
  };
  if (typeof window === 'undefined' || !window.localStorage) return fallback;
  try {
    const rawJourney = window.localStorage.getItem('SERPENT_PEAKS_JOURNEY_V1');
    const rawBest = window.localStorage.getItem('SERPENT_PEAKS_BEST_SCORE');
    const bestScore = rawBest ? Math.max(0, parseInt(rawBest, 10) || 0) : 0;
    if (!rawJourney) {
      return { ...fallback, bestScore, hasProgress: bestScore > 0 };
    }
    const parsed = JSON.parse(rawJourney) as {
      level?: number;
      xp?: number;
      visitedLandmarkIds?: unknown[];
      bestiary?: Record<string, { encountered?: boolean; defeatedCount?: number }>;
    };
    const level = Math.max(1, Math.min(12, Number(parsed.level) || 1));
    const peaksCount = Array.isArray(parsed.visitedLandmarkIds)
      ? Math.min(12, parsed.visitedLandmarkIds.length)
      : 0;
    const xp = Math.max(0, Number(parsed.xp) || 0);
    const bestiaryEntries = parsed.bestiary && typeof parsed.bestiary === 'object' ? Object.values(parsed.bestiary) : [];
    const discoveredBeastsCount = bestiaryEntries.filter(
      (rec) => Boolean(rec && (rec.encountered || (Number(rec.defeatedCount) || 0) > 0)),
    ).length;
    return {
      hasProgress: level > 1 || peaksCount > 0 || xp > 0 || bestScore > 0 || discoveredBeastsCount > 0,
      level,
      peaksCount,
      bestScore,
      discoveredBeastsCount,
      stageLabel: STAGE_TITLES[level - 1] ?? STAGE_TITLES[0],
    };
  } catch {
    return fallback;
  }
}

/**
 * Editorial, high-craft front page shell for Serpent Peaks (Snake City).
 * Renders immediately with zero Three.js / WebGL or browser iframe overhead until
 * the user launches the 3D Game World or Standalone Portal Browser.
 */
export class MainMenuShell {
  private readonly root: HTMLElement;
  private readonly container: HTMLDivElement;
  private readonly onEnterSnakeCity: () => void;
  private leaderboardModal: GlobalLeaderboardModal | null = null;
  private leaderboardLoading = false;
  private bestiaryModal: MenuBestiaryModal | null = null;
  private bestiaryLoading = false;
  private vfxEditorModal: ParticleVfxEditorModal | null = null;
  private vfxEditorLoading = false;
  private destroyed = false;

  constructor(
    root: HTMLElement,
    callbacks: {
      onEnterSnakeCity: () => void;
      onOpenQuickBrowser: () => void;
      onOpenStudyCenter: () => void;
      onEnterBattleArena?: () => void;
    },
  ) {
    this.root = root;
    this.onEnterSnakeCity = callbacks.onEnterSnakeCity;
    const progress = readSavedJourneyPreview();

    this.container = document.createElement('div');
    this.container.className = 'snake-city-menu-shell scm-simple-mode';

    const progressLine = progress.hasProgress
      ? `Stage ${progress.level} of 12 · ${progress.stageLabel} · ${progress.peaksCount}/12 Trial Peaks · Best ${progress.bestScore.toLocaleString()}`
      : 'Stage 1 of 12 · Valley Hatchling · 12 Alpine Trial Peaks Await';

    const primaryCtaLabel = progress.hasProgress ? 'Continue Game' : 'Play Adventure';

    this.container.innerHTML = `
      <div class="scm-backdrop" aria-hidden="true">
        <img
          src="${heroArtUrl}"
          alt=""
          class="scm-backdrop-img"
          referrerpolicy="no-referrer"
          onerror="this.style.display='none'"
        />
        <div class="scm-backdrop-scrim"></div>
      </div>

      <div class="scm-page">
        <header class="scm-topbar">
          <a href="#scmHero" class="scm-brand" id="scmBrandLink">Snake City</a>
          <nav class="scm-nav" aria-label="Primary navigation">
            <button type="button" class="scm-nav-link scm-nav-action" id="scmNavStudyBtn">Study Center</button>
            <button type="button" class="scm-nav-link scm-nav-action" id="scmNavBrowserBtn">Browser</button>
          </nav>
          <div class="scm-topbar-cta">
            <button type="button" class="scm-btn-top" id="scmTopPlayBtn">Play Now</button>
          </div>
        </header>

        <main class="scm-main">
          <section class="scm-hero" id="scmHero">
            <p class="scm-kicker">LEARN · BROWSE · PLAY</p>
            <h1 class="scm-title">Your space to learn and play</h1>
            <p class="scm-subtitle">
              Open a PDF, explore the web, or play with friends. Everything starts here.
            </p>

            <div class="scm-hero-actions">
              <button type="button" class="scm-btn-primary" id="scmEnterWorldBtn">
                <span>${primaryCtaLabel}</span>
                <svg class="scm-btn-icon" viewBox="0 0 20 20" width="18" height="18" fill="none" aria-hidden="true">
                  <path d="M4.5 10H15.5M15.5 10L10.75 5.25M15.5 10L10.75 14.75" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
              </button>
              <button type="button" class="scm-btn-secondary" id="scmArenaHeroBtn">
                Games with friends
              </button>
              <button type="button" class="scm-btn-secondary" id="scmHeroBrowseBtn">Browse the web</button>
              <button type="button" class="scm-btn-secondary" id="scmStudyHeroBtn">
                Study center
              </button>
            </div>

            <div class="scm-progress-row">
              <p class="scm-progress-meta">${progressLine}</p>
            </div>
          </section>

          <section class="scm-worlds" id="scmWorlds" aria-label="Choose your destination">
            <article class="scm-world-card scm-study-card">
              <div class="scm-card-media scm-media-study" aria-hidden="true">
                <div class="scm-study-glyph">Aa</div>
                <div class="scm-card-media-scrim"></div>
              </div>
              <div class="scm-card-body">
                <p class="scm-card-meta">Reader · Focused Study Mode · AI Material Handoff</p>
                <h2 class="scm-card-title">02. Study Center</h2>
                <p class="scm-card-copy">
                  Read PDFs and documents, convert files, build flashcards, and hand selected material
                  to ChatGPT, Gemini, or Copilot through the StudyFish bridge. Focused Study Mode blocks
                  feeds, shorts, and non-educational browsing.
                </p>
                <div class="scm-card-footer">
                  <button type="button" class="scm-card-cta scm-card-cta-study" id="scmCardStudyBtn">
                    Open Study Center
                    <span aria-hidden="true">→</span>
                  </button>
                </div>
              </div>
            </article>

            <article class="scm-world-card">
              <div class="scm-card-media scm-media-game">
                <img
                  src="${gameWorldArtUrl}"
                  alt="Ancient jade trial shrine perched on misty alpine cliffs at twilight"
                  class="scm-card-img"
                  referrerpolicy="no-referrer"
                  onerror="this.style.display='none'"
                />
                <div class="scm-card-media-scrim" aria-hidden="true"></div>
              </div>
              <div class="scm-card-body">
                <p class="scm-card-meta">3D WebGL World · 12 Evolution Stages · Dynamic Climates</p>
                <h2 class="scm-card-title">01. The Cultivation World</h2>
                <p class="scm-card-copy">
                  Begin in the Central Sanctuary as a Valley Hatchling. Conquer all twelve Trial Peak
                  shrines, master Soul Clan disciplines inside the Forgotten Soul Foundry, and
                  evolve into an Ascended Human.
                </p>
                <div class="scm-card-footer">
                  <button type="button" class="scm-card-cta" id="scmCardEnterWorldBtn">
                    Enter 3D World
                    <span aria-hidden="true">→</span>
                  </button>
                </div>
              </div>
            </article>

            <article class="scm-world-card">
              <div class="scm-card-media scm-media-browser">
                <img
                  src="${browserWorldArtUrl}"
                  alt="Carved obsidian and gold celestial portal archway overlooking twilight peaks"
                  class="scm-card-img"
                  referrerpolicy="no-referrer"
                  onerror="this.style.display='none'"
                />
                <div class="scm-card-media-scrim" aria-hidden="true"></div>
              </div>
              <div class="scm-card-body">
                <p class="scm-card-meta">Portal Chromium · Safe Proxy Shield · Zero 3D Overhead</p>
                <h2 class="scm-card-title">03. The Portal Browser</h2>
                <p class="scm-card-copy">
                  Your tabs, bookmarks, and recovered sessions take physical form as mountain
                  portals. Launch directly into the lightweight multi-tab browser with isolated
                  proxy shielding and offline caching.
                </p>
                <div class="scm-card-footer">
                  <button type="button" class="scm-card-cta scm-card-cta-alt" id="scmCardBrowserBtn">
                    Launch Browser
                    <span aria-hidden="true">→</span>
                  </button>
                </div>
              </div>
            </article>

            <article class="scm-world-card">
              <div class="scm-card-media scm-media-arena">
                <div class="scm-card-media-scrim" aria-hidden="true"></div>
              </div>
              <div class="scm-card-body">
                <p class="scm-card-meta">Up to 8 Players · Human vs Hall of Soul · 4 Battle Maps</p>
                <h2 class="scm-card-title">04. Multiplayer Battle Arena</h2>
                <p class="scm-card-copy">
                  Choose Human Cultivator or Member of Hall of Soul with definite combat skills and battle
                  with up to 8 players across the Crimson Buried Graveyard surrounded by sunken bones and skeletal ruins.
                </p>
                <div class="scm-card-footer">
                  <button type="button" class="scm-card-cta scm-card-cta-crimson" id="scmCardArenaBtn">
                    Enter Battle Arena
                    <span aria-hidden="true">→</span>
                  </button>
                </div>
              </div>
            </article>
          </section>

          <section class="scm-pillars" id="scmProgression" aria-label="Journey highlights">
            <div class="scm-pillar">
              <span class="scm-pillar-num">12</span>
              <h3 class="scm-pillar-label">Evolution Realms</h3>
              <p class="scm-pillar-desc">Progress from Valley Hatchling through Half-Human Mystic to full Human Ascension with four Dou Qi combat skills.</p>
            </div>
            <div class="scm-pillar">
              <span class="scm-pillar-num">7</span>
              <h3 class="scm-pillar-label">Living Mountain Climates</h3>
              <p class="scm-pillar-desc">Clear skies, highland mist, storms, blizzards, and volcanic ashstorms shift dynamically with procedural soundscapes.</p>
            </div>
            <div class="scm-pillar">
              <span class="scm-pillar-num">3</span>
              <h3 class="scm-pillar-label">Foundry Trials &amp; Bosses</h3>
              <p class="scm-pillar-desc">Solve gear synchronization, conduit routing, and hydraulic mechanisms to challenge the Soulbound Colossus.</p>
            </div>
            <div class="scm-pillar">
              <span class="scm-pillar-num">2</span>
              <h3 class="scm-pillar-label">Unified Modes</h3>
              <p class="scm-pillar-desc">Switch seamlessly between the full 3D WebGL mountain world and the fast, isolated Portal Chromium browser.</p>
            </div>
          </section>

          <section class="scm-controls" id="scmControls" aria-label="Controls overview">
            <div class="scm-controls-head">
              <h2 class="scm-controls-title">Quick Controls</h2>
              <p class="scm-controls-sub">Desktop keyboard and mobile relative joystick supported out of the box.</p>
            </div>
            <div class="scm-controls-grid">
              <div class="scm-control-item">
                <span class="scm-control-keys">A / D · Joystick</span>
                <span class="scm-control-desc">Steer smoothly along mountain trails</span>
              </div>
              <div class="scm-control-item">
                <span class="scm-control-keys">W / Space · S</span>
                <span class="scm-control-desc">Uphill boost &amp; precision downhill brake</span>
              </div>
              <div class="scm-control-item">
                <span class="scm-control-keys">1 · 2 · 3 · 4</span>
                <span class="scm-control-desc">Fang Bolt, Shockwave, Coil Dash &amp; Flame Lotus</span>
              </div>
              <div class="scm-control-item">
                <span class="scm-control-keys">G · L · Esc</span>
                <span class="scm-control-desc">Portal Browser, Global Leaderboard &amp; pause</span>
              </div>
            </div>
          </section>
        </main>

        <footer class="scm-footer">
          <span>Serpent Peaks</span>
          <span aria-hidden="true">·</span>
          <span>12-Stage Cultivation Adventure</span>
          <span aria-hidden="true">·</span>
          <span>Secure Proxy Shield</span>
          <span aria-hidden="true">·</span>
          <span>Offline Service Worker Cache</span>
          <span id="scmCheckoutStatus" class="scm-checkout-status hidden" aria-live="polite"></span>
          ${hasSupporterCheckout() ? `<span aria-hidden="true">·</span><a class="scm-support-link" href="${SUPPORTER_CHECKOUT_URL}" target="_blank" rel="noopener noreferrer">Support SnakeCity</a>` : ''}
          ${!hasSupporterCheckout() && hasServerCheckout() ? '<span aria-hidden="true">·</span><button class="scm-support-link scm-support-button" id="scmSupportBtn" type="button">Support SnakeCity</button>' : ''}
        </footer>
      </div>
    `;

    this.root.innerHTML = '';
    this.root.appendChild(this.container);
    void this.verifyCheckoutReturn();

    const enterWorld = () => {
      if (this.destroyed) return;
      callbacks.onEnterSnakeCity();
    };

    const openBrowser = () => {
      if (this.destroyed) return;
      callbacks.onOpenQuickBrowser();
    };

    const openLeaderboard = () => {
      if (this.destroyed) return;
      void this.openGlobalLeaderboard();
    };

    const openBestiary = () => {
      if (this.destroyed) return;
      void this.openBestiaryPanel();
    };

    const openArena = () => {
      if (this.destroyed) return;
      callbacks.onEnterBattleArena?.();
    };

    this.container.querySelector('#scmEnterWorldBtn')?.addEventListener('click', enterWorld);
    this.container.querySelector('#scmTopPlayBtn')?.addEventListener('click', enterWorld);
    this.container.querySelector('#scmCardEnterWorldBtn')?.addEventListener('click', enterWorld);

    this.container.querySelector('#scmStudyHeroBtn')?.addEventListener('click', callbacks.onOpenStudyCenter);
    this.container.querySelector('#scmNavStudyBtn')?.addEventListener('click', callbacks.onOpenStudyCenter);
    this.container.querySelector('#scmCardStudyBtn')?.addEventListener('click', callbacks.onOpenStudyCenter);
    this.container.querySelector('#scmNavBrowserBtn')?.addEventListener('click', openBrowser);
    this.container.querySelector('#scmHeroBrowseBtn')?.addEventListener('click', callbacks.onOpenQuickBrowser);
    this.container.querySelector('#scmCardBrowserBtn')?.addEventListener('click', openBrowser);

    this.container.querySelector('#scmArenaHeroBtn')?.addEventListener('click', openArena);
    this.container.querySelector('#scmNavArenaBtn')?.addEventListener('click', openArena);
    this.container.querySelector('#scmCardArenaBtn')?.addEventListener('click', openArena);

    this.container.querySelector('#scmNavBestiaryBtn')?.addEventListener('click', openBestiary);
    this.container.querySelector('#scmHeroBestiaryBtn')?.addEventListener('click', openBestiary);

    this.container.querySelector('#scmNavLeaderboardBtn')?.addEventListener('click', openLeaderboard);
    this.container.querySelector('#scmHeroLeaderboardBtn')?.addEventListener('click', openLeaderboard);
    this.container.querySelector('#scmHeroVfxBtn')?.addEventListener('click', () => {
      if (!this.destroyed) void this.openVfxStudioPanel();
    });

    this.container.querySelector<HTMLButtonElement>('#scmSupportBtn')?.addEventListener('click', async (event) => {
      const button = event.currentTarget as HTMLButtonElement;
      button.disabled = true;
      button.textContent = 'Opening checkout…';
      try {
        const response = await fetch('/api/billing/create-checkout-session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        });
        const payload = (await response.json().catch(() => ({}))) as { url?: unknown };
        if (!response.ok || typeof payload.url !== 'string' || !/^https:\/\//i.test(payload.url)) {
          throw new Error('Checkout unavailable');
        }
        // Navigate in the current top-level page. Electron deliberately blocks
        // popups so remote checkout pages cannot inherit the app shell.
        window.location.assign(payload.url);
      } catch {
        button.disabled = false;
        button.textContent = 'Support SnakeCity';
        window.alert('Supporter checkout is temporarily unavailable.');
      }
    });

    // Smooth-scroll internal section anchors within the scrollable menu shell
    this.container.querySelectorAll<HTMLAnchorElement>('a[href^="#"]').forEach((link) => {
      link.addEventListener('click', (e) => {
        const targetId = link.getAttribute('href')?.slice(1);
        if (!targetId) return;
        const target = this.container.querySelector<HTMLElement>(`#${targetId}`);
        if (!target) return;
        e.preventDefault();
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
  }

  private async verifyCheckoutReturn(): Promise<void> {
    if (typeof window === 'undefined' || this.destroyed) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('checkout') !== 'success') return;
    const status = this.container.querySelector<HTMLElement>('#scmCheckoutStatus');
    if (!status) return;
    const sessionId = params.get('session_id')?.trim() ?? '';
    status.classList.remove('hidden');
    if (!sessionId) {
      status.textContent = 'Thanks for supporting SnakeCity.';
      return;
    }
    status.textContent = 'Confirming your supporter checkout…';
    try {
      const response = await fetch(`/api/billing/verify-session?session_id=${encodeURIComponent(sessionId)}`);
      const payload = (await response.json().catch(() => ({}))) as { supporter?: unknown };
      if (!response.ok || payload.supporter !== true) throw new Error('Checkout is not paid');
      status.textContent = 'Supporter checkout confirmed. Thank you for backing SnakeCity.';
    } catch {
      status.textContent = 'Checkout return received. Your payment may still be processing.';
    }
  }

  private async openGlobalLeaderboard(): Promise<void> {
    if (this.destroyed) return;
    if (this.leaderboardModal) {
      this.leaderboardModal.open();
      return;
    }
    if (this.leaderboardLoading) return;
    this.leaderboardLoading = true;
    try {
      const { GlobalLeaderboardModal } = await import('../components/GlobalLeaderboardModal');
      if (this.destroyed) return;
      this.leaderboardModal = new GlobalLeaderboardModal({
        mountTarget: this.container,
        maxResults: 50,
        onPlayNow: () => {
          if (!this.destroyed) {
            this.onEnterSnakeCity();
          }
        },
      });
      this.leaderboardModal.open();
    } catch (err) {
      console.error('Failed to load Global Leaderboard modal:', err);
    } finally {
      this.leaderboardLoading = false;
    }
  }

  private async openBestiaryPanel(): Promise<void> {
    if (this.destroyed) return;
    if (this.bestiaryModal) {
      this.bestiaryModal.open();
      return;
    }
    if (this.bestiaryLoading) return;
    this.bestiaryLoading = true;
    try {
      const { MenuBestiaryModal } = await import('../components/MenuBestiaryModal');
      if (this.destroyed) return;
      this.bestiaryModal = new MenuBestiaryModal({
        mountTarget: this.container,
        onEnterWorld: () => {
          if (!this.destroyed) {
            this.onEnterSnakeCity();
          }
        },
      });
      this.bestiaryModal.open();
    } catch (err) {
      console.error('Failed to load Bestiary panel:', err);
    } finally {
      this.bestiaryLoading = false;
    }
  }

  private async openVfxStudioPanel(): Promise<void> {
    if (this.destroyed) return;
    if (this.vfxEditorModal) {
      this.vfxEditorModal.open();
      return;
    }
    if (this.vfxEditorLoading) return;
    this.vfxEditorLoading = true;
    try {
      const { ParticleVfxEditorModal } = await import('../components/ParticleVfxEditorModal');
      if (this.destroyed) return;
      this.vfxEditorModal = new ParticleVfxEditorModal({
        mountTarget: this.container,
        initialSubject: 'serpent',
      });
      this.vfxEditorModal.open('serpent');
    } catch (err) {
      console.error('Failed to load Particle VFX Studio:', err);
    } finally {
      this.vfxEditorLoading = false;
    }
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.leaderboardModal) {
      this.leaderboardModal.destroy();
      this.leaderboardModal = null;
    }
    if (this.bestiaryModal) {
      this.bestiaryModal.destroy();
      this.bestiaryModal = null;
    }
    if (this.vfxEditorModal) {
      this.vfxEditorModal.destroy();
      this.vfxEditorModal = null;
    }
    this.container.remove();
  }
}
