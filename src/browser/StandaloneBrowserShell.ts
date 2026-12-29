import { PortalChromiumManager } from '../browser';
import { ASSISTANT_URLS } from './assistantHandoff';
import { galleryWing, selectedGalleryWing, GALLERY_WING_SIZE } from './spatialGalleryModel';
import type { SpatialGalleryScene } from './SpatialGalleryScene';
import { renderSpatialFocusDock, renderSpatialTabCards, revealSelectedSpatialScreen, spatialTabCards, spatialViewportKind } from './spatialWorkspace';
import { getToolsRouteForId, parseToolsRoute } from '../browserTools';
import { PortalOfflineCacheController, extractBookmarkCacheableUrls } from '../offlineCache';
import { isAllowedDuringStudyMode } from './studyMode';
import type { BrowserToolsWorkspace } from './BrowserToolsWorkspace';
import { hasLocalVault, saveLocalVault, unlockLocalVault, type VaultRecord } from './localVault';

/**
 * Lightweight Standalone Portal Browser shell mounted when starting in `?mode=browser`.
 * Zero Three.js / WebGL / game-world initialization occurs until the user clicks "Enter 3D World".
 */
export class StandaloneBrowserShell {
  private readonly root: HTMLElement;
  private readonly browser = new PortalChromiumManager(true);
  private readonly offlineCache = new PortalOfflineCacheController();
  private readonly onEnterGameWorld: () => void;
  private readonly onReturnToMainMenu?: () => void;
  private readonly container: HTMLDivElement;
  private readonly tabStripEl: HTMLDivElement;
  private readonly omniboxEl: HTMLInputElement;
  private readonly bookmarkBtnEl: HTMLButtonElement;
  private readonly toolsBtnEl: HTMLButtonElement;
  private readonly proxyBtnEl: HTMLButtonElement;
  private iframeEl: HTMLIFrameElement | null = null;
  private nativeWebviewEl: HTMLElement | null = null;
  private readonly isNativeDesktop: boolean;
  private readonly toolsPanelEl: HTMLDivElement;
  private toolsWorkspace: BrowserToolsWorkspace | null = null;
  private readonly statusEl: HTMLSpanElement;
  private readonly messageHandler: (e: MessageEvent) => void;
  private studyMode = false;
  private vaultMaster: string | null = null;
  private lastFrameKey = '';
  private destroyed = false;
  private nativePolicyReady: Promise<boolean> = Promise.resolve(true);
  private spatialOverview = false;
  private spatialEnabled = false;
  private viewportGeneration = 0;
  private assistantGeneration = 0;
  private galleryEnabled = false;
  private galleryIndex = 0;
  private galleryGeneration = 0;
  private galleryScene: SpatialGalleryScene | null = null;
  private galleryLoading = false;
  private protectedTabId: string | null = null;
  private readonly onSpatialResize = () => {
    const dock = this.container.querySelector<HTMLElement>('#sbsSpatialDockList');
    if (dock && this.spatialEnabled && !this.spatialOverview) revealSelectedSpatialScreen(dock);
    if (!this.toolsPanelEl?.classList.contains('hidden')) this.toolsWorkspace?.refreshReaderLayout();
  };

  constructor(
    root: HTMLElement,
    onEnterGameWorld: () => void,
    onReturnToMainMenu?: () => void,
    initialRoute = 'chrome://newtab',
    initialStudyMode = false,
    private readonly onOpenGames?: () => void,
  ) {
    this.studyMode = initialStudyMode;
    if (!initialStudyMode && initialRoute === 'chrome://newtab') {
      try {
        const view = localStorage.getItem('snakecity.spatial-view.v1');
        this.spatialOverview = view === 'overview';
        this.spatialEnabled = this.spatialOverview || view === 'focused';
      } catch { /* storage unavailable */ }
    }
    this.root = root;
    this.onEnterGameWorld = onEnterGameWorld;
    this.onReturnToMainMenu = onReturnToMainMenu;
    this.isNativeDesktop = Boolean(window.snakeCityDesktop?.nativeWebview);
    this.syncNativeStudyMode();

    this.container = document.createElement('div');
    this.container.className = 'standalone-browser-shell';
    this.container.innerHTML = `
      <header class="sbs-topbar">
        <div class="sbs-brand">
          <span class="sbs-brand-mark">SP</span>
          <div class="sbs-brand-text">
            <strong>SnakeCity Browser</strong>
            <span>Study tools · private browsing · media controls</span>
          </div>
        </div>
        <div class="sbs-tabstrip" id="sbsTabStrip"></div>
        <div class="sbs-top-actions">
          ${onReturnToMainMenu ? '<button type="button" class="sbs-btn" id="sbsMainMenuBtn">Home</button>' : ''}
          <button type="button" class="sbs-btn spatial-entry" id="sbsSpatialBtn" aria-pressed="false">Room</button>
          <button type="button" class="sbs-btn spatial-keep-awake" id="sbsKeepAwake" aria-pressed="false" title="Prevent Snake City from sleeping or reloading the selected screen">Keep awake</button>
          <button type="button" class="sbs-btn" id="sbsNewTabBtn" title="New Tab">+ Tab</button>
          <button type="button" class="sbs-btn" id="sbsReaderBtn" title="Open the PDF reader">Study</button>
          ${this.onOpenGames ? '<button type="button" class="sbs-btn" id="sbsGamesBtn" title="Open local multiplayer games">Games</button>' : ''}
          <button type="button" class="sbs-btn" id="sbsAssistantBtn" aria-expanded="false" title="Open an AI assistant beside this page">Ask AI</button>
          <button type="button" class="sbs-btn" id="sbsMoreBtn" aria-expanded="false" aria-controls="sbsMoreActions">More</button>
        </div>
      </header>
      <div class="sbs-navbar">
        <button type="button" class="sbs-nav-btn" id="sbsBackBtn" title="Back">←</button>
        <button type="button" class="sbs-nav-btn" id="sbsFwdBtn" title="Forward">→</button>
        <button type="button" class="sbs-nav-btn" id="sbsReloadBtn" title="Reload">↻</button>
        <form class="sbs-omnibox-form" id="sbsOmniForm">
          <input
            type="text"
            id="sbsOmnibox"
            class="sbs-omnibox"
            placeholder="Search or enter a website" aria-label="Search or enter a website"
            autocomplete="off"
          />
        </form>
        <button type="button" class="sbs-nav-btn" id="sbsBookmarkBtn" title="Bookmark page">☆</button>
      </div>
      <div class="sbs-more-actions hidden" id="sbsMoreActions" aria-label="More browser controls"><div class="sbs-study-destinations hidden" id="sbsStudyDestinations" role="group" aria-label="Study workspace tabs">
          <span>STUDY ·</span>
          <button type="button" class="sbs-btn" data-study-route="chrome://pdf-reader">Reader</button>
          <button type="button" class="sbs-btn" data-study-route="https://chatgpt.com/">ChatGPT</button>
          <button type="button" class="sbs-btn" data-study-route="https://gemini.google.com/app">Gemini</button>
          <button type="button" class="sbs-btn" data-study-route="https://copilot.microsoft.com/">Copilot</button>
          ${this.isNativeDesktop
            ? '<button type="button" class="sbs-btn" data-study-route="https://www.khanacademy.org/" title="Open educational lessons and videos on Khan Academy">Khan Academy</button>'
            : '<span class="sbs-study-unavailable" title="The isolated web reader blocks third-party cookies required by Khan Academy">Learning videos available in desktop Chromium</span>'}
        </div><button type="button" class="sbs-btn" id="sbsStudyModeBtn" title="Block general browsing while studying">Study: OFF</button><button type="button" class="sbs-btn" id="sbsExtensionsBtn" title="Manage browser extensions">Extensions</button><button type="button" class="sbs-btn" id="sbsVaultBtn" title="Open encrypted local password vault">Vault</button><button type="button" class="sbs-btn primary" id="sbsEnterWorldBtn">Enter Snake City</button><button type="button" class="sbs-nav-btn" id="sbsToolsBtn" title="Image, ZIP, PDF &amp; Document Tools (chrome://tools)">Tools</button><button type="button" class="sbs-nav-btn" id="sbsMediaBtn" title="Control video and audio in the active page">Media</button><button type="button" class="sbs-nav-btn" id="sbsProxyBtn" title="Toggle privacy shield and ad blocking">Shield: ON</button></div>
      <div class="sbs-media-panel hidden" id="sbsMediaPanel" aria-label="Media controls">
        <strong>Media control</strong>
        <button type="button" class="sbs-nav-btn" data-media-action="play">Play</button>
        <button type="button" class="sbs-nav-btn" data-media-action="pause">Pause</button>
        <button type="button" class="sbs-nav-btn" data-media-action="mute">Mute</button>
        <button type="button" class="sbs-nav-btn" data-media-action="volume-up">Volume +</button>
        <button type="button" class="sbs-nav-btn" data-media-action="volume-down">Volume −</button>
        <button type="button" class="sbs-nav-btn" data-media-action="download">Download Media</button>
        <span id="sbsMediaStatus">No media detected</span>
      </div>
      <section class="sbs-utility-panel hidden" id="sbsExtensionsPanel">
        <strong>Extensions</strong>
        <span>SnakeCity runs extensions through explicit bridges inside the isolated browser.</span>
        <div class="sbs-extension-card"><b>SnakeCity Shield</b><small>Bundled Manifest V3 ad and tracker blocker for Chromium desktop</small><a class="sbs-nav-btn" href="/api/browser/extensions/shield/download" download="snakecity-shield.zip">Download extension</a></div>
        <div class="sbs-extension-card"><b>SnakeCity Study Material Bridge</b><small>ChatGPT · Gemini · Copilot material insertion</small><a class="sbs-nav-btn" href="/api/browser/extensions/studyfish/download" download="snakecity-studyfish-ai-bridge.zip">Download extension</a><button type="button" class="sbs-nav-btn" id="sbsExtensionGuideBtn">Setup guide</button></div>
        ${this.isNativeDesktop ? '<div class="sbs-extension-card"><b>Installed extensions</b><div id="sbsInstalledExtensions"><small>Loading…</small></div><small>Only install extensions you trust. ZIP and CRX packages are imported into this profile; CRX signatures are not independently verified by SnakeCity.</small><div class="sbs-extension-actions"><button type="button" class="sbs-nav-btn" id="sbsInstallExtensionBtn">Choose folder</button><button type="button" class="sbs-nav-btn" id="sbsInstallExtensionPackageBtn">Import ZIP / CRX</button></div><form class="sbs-extension-webstore-form" id="sbsExtensionWebStoreForm"><input id="sbsExtensionWebStoreUrl" type="url" placeholder="Chrome Web Store listing URL" autocomplete="off" required><button type="submit" class="sbs-nav-btn">Install from Web Store</button></form><span id="sbsExtensionInstallStatus"></span></div>' : '<small>Install additional extensions from the Electron desktop build; the web/PWA build cannot access local extension folders.</small>'}
      </section>
      <section class="sbs-utility-panel hidden" id="sbsVaultPanel">
        <strong>Local Password Vault</strong>
        <span id="sbsVaultStatus">${hasLocalVault() ? 'Vault locked' : 'Create an encrypted vault on this device'}</span>
        <form id="sbsVaultUnlockForm" class="sbs-vault-form"><input id="sbsVaultMaster" type="password" minlength="8" placeholder="Master password" required><button type="submit" class="sbs-nav-btn">${hasLocalVault() ? 'Unlock' : 'Create'}</button></form>
        <div id="sbsVaultEntries" class="sbs-vault-entries hidden"></div>
        <form id="sbsVaultEntryForm" class="sbs-vault-form hidden"><input id="sbsVaultSite" placeholder="Site" required><input id="sbsVaultUsername" placeholder="Username" required><input id="sbsVaultPassword" type="password" placeholder="Password" required><button type="submit" class="sbs-nav-btn">Save login</button></form>
      </section>
      <main class="sbs-viewport-wrap">
        <aside class="spatial-focus-dock hidden" id="sbsSpatialDock" aria-label="Spatial screens">
          <header><span class="spatial-dock-kicker">THE STUDY DECK</span><strong id="sbsSpatialFocusTitle">Your screens</strong><small id="sbsSpatialFocusCount" role="status"></small><small class="spatial-sleep-hint">Sleeping screens reload the page. Save work first.</small></header>
          <div class="spatial-dock-list" id="sbsSpatialDockList" role="group" aria-label="Switch screens"></div>
          <button type="button" class="spatial-dock-overview" id="sbsSpatialDockOverview">All screens ↗</button>
        </aside>
        <div id="sbsToolsPanel" class="sbs-tools-panel hidden"></div>
        <section class="spatial-room hidden" id="sbsSpatialRoom" aria-label="Spatial Browser room">
          <div class="spatial-ceiling" aria-hidden="true"></div><div class="spatial-floor" aria-hidden="true"></div>
          <div class="spatial-room-content">
            <header class="spatial-room-header"><div><p class="spatial-eyebrow">SNAKE CITY / SPATIAL BROWSER</p><h1>Focus room</h1><p>Choose a screen to wake it. Other tabs remain unloaded.</p></div><div class="spatial-room-actions"><span id="sbsSpatialCount" role="status"></span><button type="button" class="sbs-btn" id="sbsSpatialGalleryToggle" aria-pressed="false">3D gallery</button><button type="button" class="sbs-btn" id="sbsSpatialResume">Resume selected</button><button type="button" class="sbs-btn" id="sbsSpatialExit">Standard browser</button></div></header>
            <section id="sbsSpatialGallery" class="spatial-gallery hidden" aria-label="Interactive 3D screen gallery">
              <div class="spatial-gallery-controls"><button type="button" class="sbs-btn" id="sbsGalleryPrevious">‹ Previous wing</button><span id="sbsGalleryWing" role="status">Wing 1 / 1</span><button type="button" class="sbs-btn" id="sbsGalleryNext">Next wing ›</button><span class="spatial-gallery-spacer"></span><button type="button" class="sbs-btn" id="sbsGalleryLookLeft" aria-label="Turn viewpoint left">← View</button><button type="button" class="sbs-btn" id="sbsGalleryCenter">Center</button><button type="button" class="sbs-btn" id="sbsGalleryLookRight" aria-label="Turn viewpoint right">View →</button></div>
              <div id="sbsGalleryCanvasHost" class="spatial-gallery-host"></div><p id="sbsGalleryNotice" class="spatial-gallery-notice">Click a screen to open it, or choose a screen below. No webpages run in the gallery.</p><div id="sbsGalleryScreenList" class="spatial-gallery-list" role="group" aria-label="Open screen"></div>
            </section>
            <div class="spatial-wall" id="sbsSpatialCards" role="group" aria-label="All browser tabs"></div>
            <footer>Private previews show only titles and addresses. Reopening reloads the page; unsaved website edits may be lost.</footer>
          </div>
        </section>
        ${this.isNativeDesktop ? `<aside class="sbs-assistant-panel hidden" id="sbsAssistantPanel" aria-label="AI assistant">
          <div class="sbs-assistant-header"><label for="sbsAssistantProvider">AI assistant</label>
            <select id="sbsAssistantProvider" aria-label="Choose AI assistant"><option>ChatGPT</option><option>Gemini</option><option>Copilot</option></select>
            <button type="button" class="sbs-btn" id="sbsAssistantClose" aria-label="Close AI sidebar">Close</button></div>
          <p class="sbs-assistant-note">Use your own account. Provider limits may apply. Material is shared only when you choose to insert and send it.</p>

        </aside>` : ''}
      </main>
      <footer class="sbs-statusbar">
        <span id="sbsStatusText">Portal Browser Ready · Opaque Sandbox Isolation Active</span>
        <span>Game mode stays separate for a fast, focused start</span>
      </footer>
    `;

    this.root.innerHTML = '';
    this.root.appendChild(this.container);

    if (initialRoute !== 'chrome://newtab') {
      this.browser.navigateActiveTab(initialRoute, false);
    }

    this.tabStripEl = this.container.querySelector('#sbsTabStrip')!;
    this.omniboxEl = this.container.querySelector('#sbsOmnibox')!;
    this.bookmarkBtnEl = this.container.querySelector('#sbsBookmarkBtn')!;
    this.toolsBtnEl = this.container.querySelector('#sbsToolsBtn')!;
    this.proxyBtnEl = this.container.querySelector('#sbsProxyBtn')!;
    this.toolsPanelEl = this.container.querySelector('#sbsToolsPanel')!;
    this.statusEl = this.container.querySelector('#sbsStatusText')!;

    this.bindEvents();
    const moreButton=this.container.querySelector<HTMLButtonElement>('#sbsMoreBtn');
    const moreActions=this.container.querySelector<HTMLElement>('#sbsMoreActions');
    moreButton?.addEventListener('click',()=>{
      const open=moreActions?.classList.toggle('hidden')===false;
      moreButton.setAttribute('aria-expanded',String(open));
      this.toolsWorkspace?.refreshReaderLayout();
    });
    window.addEventListener('resize', this.onSpatialResize);

    this.messageHandler = (e: MessageEvent) => {
      if (this.destroyed) return;
      if (!this.iframeEl || e.source !== this.iframeEl.contentWindow) return;
      if (e.origin !== 'null' && e.origin !== window.location.origin) return;
      const data = e.data as {
        type?: string;
        bridgeToken?: string;
        url?: string;
        title?: string;
        action?: string;
        target?: string;
        mediaUrl?: string;
        mediaKind?: string;
        playing?: boolean;
      } | null;
      if (!data || typeof data !== 'object') return;
      if (data.bridgeToken !== this.browser.getBridgeToken()) return;

      if (data.type === 'SERPENT_PORTAL_NAVIGATE' && typeof data.url === 'string') {
        this.navigate(data.url);
      } else if (data.type === 'SERPENT_MEDIA_STATUS') {
        const mediaStatus = this.container.querySelector('#sbsMediaStatus');
        if (mediaStatus) mediaStatus.textContent = data.mediaKind ? `${data.mediaKind} · ${data.playing ? 'Playing' : 'Paused'}` : 'No media detected';
      } else if (data.type === 'SERPENT_MEDIA_DOWNLOAD' && typeof data.mediaUrl === 'string') {
        if (!this.canSleepActiveScreen()) return;
        this.statusEl.textContent = 'Downloading media through the safe proxy…';
        this.browser.createTab(`/api/browser/media-download?url=${encodeURIComponent(data.mediaUrl)}`);
        this.render(true);
      } else if (data.type === 'SERPENT_PORTAL_TAB_LOADED') {
        if (data.url && /^https?:\/\//i.test(data.url) && (!this.studyMode || this.isAllowedDuringStudyMode(data.url))) {
          this.browser.commitActiveBrowserLocation(data.url, true, data.title);
          this.syncActiveFrameKey();
        } else this.browser.updateActiveTabMetadata(undefined, data.title);
        this.render(false);
      } else if (data.type === 'SERPENT_PORTAL_ACTION') {
        const activeUrl = this.browser.getActiveTab().url;
        if (!activeUrl.startsWith('chrome://')) return;
        if (data.action === 'remove_bookmark' && data.target) {
          this.browser.removeCustomBookmark(data.target);
          this.render(true);
        } else if (data.action === 'remove_search_history' && data.target) {
          this.browser.removeSearchHistoryEntry(data.target);
          this.render(true);
        } else if (data.action === 'open_milestone' || data.action === 'open_portal') {
          this.transitionToGameWorld();
        }
      }
    };
    window.addEventListener('message', this.messageHandler);

    this.render(true);
    if (this.studyMode) {
      this.container.querySelector<HTMLButtonElement>('[data-study-route="chrome://pdf-reader"]')?.focus();
    }
    void this.initOfflineCache();
  }

  private bindEvents(): void {
    this.container.querySelector('#sbsKeepAwake')?.addEventListener('click', () => {
      const id = this.browser.getActiveTab().id;
      if (this.protectedTabId === id) {
        this.protectedTabId = null;
        this.statusEl.textContent = 'Sleep allowed. Save any unsaved website work before switching.';
      } else if (this.spatialEnabled && !this.spatialOverview && /^https?:\/\//i.test(this.browser.getActiveTab().url)) {
        this.protectedTabId = id;
        this.statusEl.textContent = 'Screen kept awake. Unlock before switching or reloading through Snake City.';
      }
      this.render(false);
    });
    this.container.querySelector('#sbsSpatialGalleryToggle')?.addEventListener('click', () => {
      this.galleryEnabled = !this.galleryEnabled;
      if (this.galleryEnabled) this.galleryIndex = selectedGalleryWing(this.visibleSpatialCards());
      this.render(false);
    });
    this.container.querySelector('#sbsGalleryPrevious')?.addEventListener('click', () => { this.galleryIndex--; this.render(false); });
    this.container.querySelector('#sbsGalleryNext')?.addEventListener('click', () => { this.galleryIndex++; this.render(false); });
    this.container.querySelector('#sbsGalleryLookLeft')?.addEventListener('click', () => this.galleryScene?.turn(-.23));
    this.container.querySelector('#sbsGalleryCenter')?.addEventListener('click', () => this.galleryScene?.center());
    this.container.querySelector('#sbsGalleryLookRight')?.addEventListener('click', () => this.galleryScene?.turn(.23));
    this.container.querySelector('#sbsSpatialBtn')?.addEventListener('click', () => {
      if (this.spatialOverview) this.focusSpatialTab(this.browser.getActiveTab().id);
      else {
        if (!this.canSleepActiveScreen()) return;
        this.spatialEnabled = true;
        this.spatialOverview = true;
        this.closeAssistant();
        this.render(false);
        this.container.querySelector<HTMLButtonElement>('#sbsSpatialResume')?.focus();
      }
    });
    this.container.querySelector('#sbsSpatialDockOverview')?.addEventListener('click', () => {
      if (!this.canSleepActiveScreen()) return;
      this.spatialOverview = true; this.closeAssistant(); this.render(false);
      this.container.querySelector<HTMLButtonElement>('#sbsSpatialResume')?.focus();
    });
    this.container.querySelector('#sbsSpatialResume')?.addEventListener('click', () => this.focusSpatialTab(this.browser.getActiveTab().id));
    this.container.querySelector('#sbsSpatialExit')?.addEventListener('click', () => {
      this.spatialEnabled = false;
      this.spatialOverview = false;
      this.render(false);
    });
    this.container.querySelector('#sbsReaderBtn')?.addEventListener('click', () => {
      if (!this.canSleepActiveScreen()) return;
      this.spatialOverview = false;
      this.browser.openOrFocusUrl('chrome://pdf-reader', 'PDF Reader');
      this.render(true);
    });
    this.container.querySelector('#sbsGamesBtn')?.addEventListener('click', () => { if (this.canSleepActiveScreen()) this.onOpenGames?.(); });
    this.container.querySelector('#sbsAssistantBtn')?.addEventListener('click', () => {
      const selected = this.container.querySelector<HTMLSelectElement>('#sbsAssistantProvider')?.value ?? 'ChatGPT';
      this.openAssistant(ASSISTANT_URLS[selected] ?? ASSISTANT_URLS.ChatGPT);
    });
    this.container.querySelector('#sbsAssistantClose')?.addEventListener('click', () => {
      this.closeAssistant();
    });
    this.container.querySelector<HTMLSelectElement>('#sbsAssistantProvider')?.addEventListener('change', (event) => {
      const provider = (event.currentTarget as HTMLSelectElement).value;
      if (ASSISTANT_URLS[provider]) this.openAssistant(ASSISTANT_URLS[provider]);
    });
    this.container.querySelector('#sbsNewTabBtn')?.addEventListener('click', () => {
      if (this.studyMode || !this.canSleepActiveScreen()) return;
      this.browser.createTab('chrome://newtab');
      this.render(true);
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-study-route]').forEach((button) => {
      button.addEventListener('click', () => {
        if (!this.studyMode || !this.canSleepActiveScreen()) return;
        const route = button.dataset.studyRoute;
        if (!route || !this.isAllowedDuringStudyMode(route)) return;
        const title = button.textContent?.trim() || 'Study workspace';
        this.spatialOverview = false;
        this.browser.openOrFocusUrl(route, title);
        this.render(true);
      });
    });

    this.container.querySelector('#sbsStudyModeBtn')?.addEventListener('click', () => {
      if (!this.studyMode && !isAllowedDuringStudyMode(this.browser.getActiveTab().url) && !this.canSleepActiveScreen()) return;
      this.studyMode = !this.studyMode;
      this.syncNativeStudyMode();
      if (this.studyMode && !isAllowedDuringStudyMode(this.browser.getActiveTab().url)) {
        this.browser.navigateActiveTab('chrome://newtab', false);
        this.lastFrameKey = '';
      }
      this.statusEl.textContent = this.studyMode
        ? this.isNativeDesktop
          ? 'Study Mode ON · Reader, approved AI assistants, and Khan Academy learning videos are available'
          : 'Study Mode ON · Reader and approved AI assistants are available; learning videos need desktop Chromium'
        : 'Study Mode OFF · Full browsing restored';
      this.render(false);
      const focusTarget = this.studyMode
        ? this.container.querySelector<HTMLButtonElement>('[data-study-route="chrome://pdf-reader"]')
        : this.container.querySelector<HTMLButtonElement>('#sbsNewTabBtn');
      focusTarget?.focus();
    });

    this.container.querySelector('#sbsEnterWorldBtn')?.addEventListener('click', () => {
      this.transitionToGameWorld();
    });

    this.container.querySelector('#sbsMainMenuBtn')?.addEventListener('click', () => {
      if (!this.onReturnToMainMenu || !this.canSleepActiveScreen()) return;
      this.destroy();
      this.onReturnToMainMenu();
    });

    this.container.querySelector('#sbsBackBtn')?.addEventListener('click', () => {
      if (!this.canSleepActiveScreen()) return;
      this.browser.goBack();
      this.render(true);
    });

    this.container.querySelector('#sbsFwdBtn')?.addEventListener('click', () => {
      if (!this.canSleepActiveScreen()) return;
      this.browser.goForward();
      this.render(true);
    });

    this.container.querySelector('#sbsReloadBtn')?.addEventListener('click', () => {
      if (!this.canSleepActiveScreen()) return;
      this.render(true);
    });

    this.container.querySelector('#sbsOmniForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = this.omniboxEl.value.trim();
      if (input) this.navigate(input);
    });

    this.bookmarkBtnEl.addEventListener('click', () => {
      const tab = this.browser.getActiveTab();
      const added = this.browser.toggleBookmark(tab.title, tab.url, tab.portalVariant);
      this.statusEl.textContent = added
        ? `Saved bookmark: ${tab.title}`
        : `Removed bookmark: ${tab.title}`;
      this.render(false);
    });

    this.toolsBtnEl.addEventListener('click', () => {
      if (!this.canSleepActiveScreen()) return;
      this.closeUtilityPanels();
      const active = this.browser.getActiveTab();
      if (parseToolsRoute(active.url) !== null) {
        if (this.browser.canGoBack()) {
          this.browser.goBack();
        } else {
          this.browser.navigateActiveTab('chrome://newtab');
        }
      } else {
        this.browser.navigateActiveTab('chrome://tools');
      }
      this.render(true);
    });

    this.proxyBtnEl.addEventListener('click', () => {
      if (!this.canSleepActiveScreen()) return;
      this.browser.toggleProxyMode();
      this.render(true);
    });

    this.container.querySelector('#sbsMediaBtn')?.addEventListener('click', () => {
      this.toggleUtilityPanel('sbsMediaPanel');
    });
    this.container.querySelector('#sbsExtensionsBtn')?.addEventListener('click', () => {
      const opened = this.toggleUtilityPanel('sbsExtensionsPanel');
      if (opened) void this.refreshInstalledExtensions();
    });
    this.container.querySelector('#sbsVaultBtn')?.addEventListener('click', () => {
      this.toggleUtilityPanel('sbsVaultPanel');
    });
    this.container.querySelector('#sbsExtensionGuideBtn')?.addEventListener('click', () => {
      this.statusEl.textContent = 'Extension guide: load extensions/snakecity-shield or extensions/studyfish-ai-bridge as unpacked extensions in Chrome or Edge.';
    });
    this.container.querySelector('#sbsInstallExtensionBtn')?.addEventListener('click', async () => {
      const status = this.container.querySelector<HTMLElement>('#sbsExtensionInstallStatus');
      if (status) status.textContent = 'Choose an unpacked extension folder…';
      try {
        const result = await window.snakeCityDesktop?.installExtension();
        if (!result || result.canceled) {
          if (status) status.textContent = 'Installation canceled.';
        } else if (result.ok) {
          if (status) status.textContent = `Loaded ${result.name ?? 'extension'}${result.alreadyLoaded ? ' (already loaded)' : ''}.`;
          this.statusEl.textContent = `Extension loaded: ${result.name ?? 'Chromium extension'}`;
          void this.refreshInstalledExtensions();
        } else {
          if (status) status.textContent = result.error ?? 'Could not load that extension.';
        }
      } catch {
        if (status) status.textContent = 'Extension installation is unavailable in this desktop session.';
      }
    });
    this.container.querySelector('#sbsInstallExtensionPackageBtn')?.addEventListener('click', async () => {
      const status = this.container.querySelector<HTMLElement>('#sbsExtensionInstallStatus');
      if (status) status.textContent = 'Choose a ZIP or CRX extension package…';
      try {
        const result = await window.snakeCityDesktop?.installExtensionPackage();
        if (!result || result.canceled) {
          if (status) status.textContent = 'Import canceled.';
        } else if (result.ok) {
          if (status) status.textContent = `Loaded ${result.name ?? 'extension'}${result.alreadyLoaded ? ' (already loaded)' : ''}.`;
          this.statusEl.textContent = `Extension loaded: ${result.name ?? 'Chromium extension'}`;
          void this.refreshInstalledExtensions();
        } else if (status) status.textContent = result.error ?? 'Could not import that extension.';
      } catch {
        if (status) status.textContent = 'Extension package import is unavailable in this desktop session.';
      }
    });
    this.container.querySelector('#sbsExtensionWebStoreForm')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = this.container.querySelector<HTMLInputElement>('#sbsExtensionWebStoreUrl');
      const status = this.container.querySelector<HTMLElement>('#sbsExtensionInstallStatus');
      if (!input) return;
      if (status) status.textContent = 'Downloading and validating the Chrome Web Store package…';
      try {
        const result = await window.snakeCityDesktop?.installExtensionWebStore(input.value);
        if (result?.ok) {
          if (status) status.textContent = `Loaded ${result.name ?? 'extension'}${result.alreadyLoaded ? ' (already loaded)' : ''}.`;
          this.statusEl.textContent = `Extension loaded: ${result.name ?? 'Chrome Web Store extension'}`;
          input.value = '';
          void this.refreshInstalledExtensions();
        } else if (status) status.textContent = result?.error ?? 'Could not install that Chrome extension.';
      } catch {
        if (status) status.textContent = 'Chrome Web Store installation is unavailable in this desktop session.';
      }
    });
    this.container.querySelector('#sbsVaultUnlockForm')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = this.container.querySelector<HTMLInputElement>('#sbsVaultMaster');
      const status = this.container.querySelector('#sbsVaultStatus');
      const entries = this.container.querySelector<HTMLElement>('#sbsVaultEntries');
      if (!input || !status || !entries) return;
      try {
        const records = hasLocalVault() ? await unlockLocalVault(input.value) : [];
        if (!hasLocalVault()) await saveLocalVault(input.value, records);
        this.vaultMaster = input.value;
        status.textContent = records.length ? `Unlocked · ${records.length} saved login${records.length === 1 ? '' : 's'}` : 'Unlocked · no saved logins yet';
        entries.innerHTML = records.length ? records.map((record) => `<div><b>${record.site.replace(/[<>&]/g, '')}</b><span>${record.username.replace(/[<>&]/g, '')}</span></div>`).join('') : '<small>No saved logins yet. Add one below; passwords remain encrypted locally.</small>';
        entries.classList.remove('hidden');
        this.container.querySelector('#sbsVaultEntryForm')?.classList.remove('hidden');
        input.value = '';
      } catch {
        status.textContent = 'Unlock failed · the master password did not match';
      }
    });
    this.container.querySelector('#sbsVaultEntryForm')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!this.vaultMaster) return;
      const site = this.container.querySelector<HTMLInputElement>('#sbsVaultSite')?.value.trim() ?? '';
      const username = this.container.querySelector<HTMLInputElement>('#sbsVaultUsername')?.value.trim() ?? '';
      const password = this.container.querySelector<HTMLInputElement>('#sbsVaultPassword')?.value ?? '';
      const status = this.container.querySelector('#sbsVaultStatus');
      if (!site || !username || !password) return;
      try {
        const records = await unlockLocalVault(this.vaultMaster);
        const next: VaultRecord[] = [...records.filter((record) => record.site !== site || record.username !== username), { site, username, password }];
        await saveLocalVault(this.vaultMaster, next);
        if (status) status.textContent = `Unlocked · ${next.length} saved login${next.length === 1 ? '' : 's'}`;
        const entries = this.container.querySelector<HTMLElement>('#sbsVaultEntries');
        if (entries) entries.innerHTML = next.map((record) => `<div><b>${record.site.replace(/[<>&]/g, '')}</b><span>${record.username.replace(/[<>&]/g, '')}</span></div>`).join('');
        this.container.querySelectorAll<HTMLInputElement>('#sbsVaultSite, #sbsVaultUsername, #sbsVaultPassword').forEach((field) => { field.value = ''; });
      } catch {
        if (status) status.textContent = 'Could not save login';
      }
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-media-action]').forEach((button) => {
      button.addEventListener('click', () => {
        const action = button.dataset.mediaAction;
        if (!action) return;
        if (this.nativeWebviewEl) {
          const command = JSON.stringify(action);
          void (this.nativeWebviewEl as HTMLElement & { executeJavaScript?: (code: string) => Promise<unknown> }).executeJavaScript?.(`document.querySelectorAll('video,audio').forEach((media) => { if (${command} === 'play') media.play(); else if (${command} === 'pause') media.pause(); else if (${command} === 'mute') media.muted = true; else if (${command} === 'volume-up') media.volume = Math.min(1, media.volume + 0.1); else if (${command} === 'volume-down') media.volume = Math.max(0, media.volume - 0.1); });`);
        } else {
          this.iframeEl?.contentWindow?.postMessage({ type: 'SERPENT_MEDIA_CONTROL', action, bridgeToken: this.browser.getBridgeToken() }, '*');
        }
      });
    });
  }

  private async refreshInstalledExtensions(): Promise<void> {
    const list = this.container.querySelector<HTMLElement>('#sbsInstalledExtensions');
    if (!list || !this.isNativeDesktop) return;
    try {
      const extensions = (await window.snakeCityDesktop?.listExtensions()) ?? [];
      list.innerHTML = extensions.length
        ? extensions.map((extension) => `<div class="sbs-installed-extension"><span>${this.escapeHtml(extension.name)} <small>v${this.escapeHtml(extension.version)}</small></span><button type="button" class="sbs-nav-btn" data-remove-extension="${this.escapeHtml(extension.id)}">Remove</button></div>`).join('')
        : '<small>No user-installed extensions.</small>';
      list.querySelectorAll<HTMLButtonElement>('[data-remove-extension]').forEach((button) => {
        button.addEventListener('click', async () => {
          const id = button.dataset.removeExtension;
          if (!id) return;
          button.disabled = true;
          const result = await window.snakeCityDesktop?.removeExtension(id);
          this.statusEl.textContent = result?.ok ? 'Extension removed.' : result?.error ?? 'Could not remove extension.';
          void this.refreshInstalledExtensions();
        });
      });
    } catch {
      list.innerHTML = '<small>Extension list unavailable in this desktop session.</small>';
    }
  }

  private closeUtilityPanels(): void {
    this.container.querySelectorAll<HTMLElement>('#sbsMediaPanel, #sbsExtensionsPanel, #sbsVaultPanel').forEach((panel) => {
      panel.classList.add('hidden');
    });
  }

  private toggleUtilityPanel(id: string): boolean {
    const panel = this.container.querySelector<HTMLElement>(`#${id}`);
    if (!panel) return false;
    const shouldOpen = panel.classList.contains('hidden');
    this.closeUtilityPanels();
    if (shouldOpen) panel.classList.remove('hidden');
    return shouldOpen;
  }

  private escapeHtml(raw: string): string {
    return String(raw ?? '').replace(/[&<>"']/g, (character) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[character] ?? character));
  }

  private navigate(raw: string): void {
    if (!this.canSleepActiveScreen()) return;
    if (this.studyMode && !this.isAllowedDuringStudyMode(raw)) {
      this.statusEl.textContent = 'Study Mode blocked this navigation. Open a document or use an approved study assistant.';
      return;
    }
    this.statusEl.textContent = this.studyMode ? 'Study Mode · Opening approved study source…' : 'Opening portal…';
    this.spatialOverview = false;
    this.browser.navigateActiveTab(raw);
    this.render(true);
  }

  private isAllowedDuringStudyMode(raw: string): boolean {
    return isAllowedDuringStudyMode(raw);
  }

  private render(forceFrameReload: boolean): void {
    // Apply the restriction to every entry path, including restored tabs and
    // back/forward navigation, before a viewport can load its destination.
    if (this.studyMode && !isAllowedDuringStudyMode(this.browser.getActiveTab().url)) {
      this.browser.navigateActiveTab('chrome://pdf-reader', false);
      this.lastFrameKey = '';
    }
    const tabs = this.browser.getTabs();
    const active = this.browser.getActiveTab();
    const toolsRoute = parseToolsRoute(active.url);
    this.container.classList.toggle('is-study-mode', this.studyMode);
    this.container.querySelector('#sbsStudyDestinations')?.classList.toggle('hidden', !this.studyMode);
    this.container.querySelectorAll<HTMLButtonElement>('[data-study-route]').forEach((button) => {
      if (button.dataset.studyRoute === active.url) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });

    this.tabStripEl.innerHTML = tabs
      .filter((tab) => !this.studyMode || isAllowedDuringStudyMode(tab.url))
      .map((t) => {
        const isActive = t.id === active.id;
        const safeTitle = t.title.replace(/[<>&"']/g, '').slice(0, 22);
        return `
          <div class="sbs-tab ${isActive ? 'active' : ''}" data-tab-id="${this.escapeHtml(t.id)}">
            <span class="sbs-tab-title">${safeTitle || 'Portal Tab'}</span>
            ${tabs.length > 1 ? `<button type="button" class="sbs-tab-close" data-close-id="${this.escapeHtml(t.id)}" aria-label="Close tab">×</button>` : ''}
          </div>
        `;
      })
      .join('');

    this.tabStripEl.querySelectorAll<HTMLElement>('.sbs-tab').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.dataset.tabId;
        if (id) {
          this.focusSpatialTab(id);
        }
      });
    });

    this.tabStripEl.querySelectorAll<HTMLButtonElement>('.sbs-tab-close').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.closeId;
        if (id) {
          if (id === this.browser.getActiveTab().id && !this.canSleepActiveScreen()) return;
          this.browser.closeTab(id);
          this.render(false);
        }
      });
    });

    this.omniboxEl.value = active.url;
    const isSaved = this.browser.isBookmarked(active.url);
    this.bookmarkBtnEl.textContent = isSaved ? '★' : '☆';
    this.toolsBtnEl.classList.toggle('is-active', toolsRoute !== null);
    this.proxyBtnEl.hidden = this.isNativeDesktop;
    this.proxyBtnEl.textContent = active.proxyMode ? 'Shield: ON' : 'Direct';
    const studyBtn = this.container.querySelector<HTMLButtonElement>('#sbsStudyModeBtn');
    if (studyBtn) {
      studyBtn.textContent = this.studyMode ? 'Study: ON' : 'Study: OFF';
      studyBtn.classList.toggle('is-active', this.studyMode);
    }

    const room = this.container.querySelector<HTMLElement>('#sbsSpatialRoom')!;
    room.classList.toggle('hidden', !this.spatialOverview);
    this.container.classList.toggle('spatial-enabled', this.spatialEnabled);
    this.container.classList.toggle('spatial-overview', this.spatialOverview);
    const focusMode = this.spatialEnabled && !this.spatialOverview;
    this.container.classList.toggle('spatial-focus-mode', focusMode);
    const keepAwake = this.container.querySelector<HTMLButtonElement>('#sbsKeepAwake')!;
    keepAwake.hidden = !focusMode || !/^https?:\/\//i.test(active.url);
    const locked = this.protectedTabId === active.id;
    keepAwake.textContent = locked ? 'Allow sleep' : 'Keep awake';
    keepAwake.setAttribute('aria-pressed', String(locked));
    keepAwake.classList.toggle('is-active', locked);
    const dock = this.container.querySelector<HTMLElement>('#sbsSpatialDock')!;
    const dockWasHidden = dock.classList.contains('hidden');
    dock.classList.toggle('hidden', !focusMode);
    if (focusMode) {
      const cards = spatialTabCards(tabs, active.id, url => !this.studyMode || this.isAllowedDuringStudyMode(url));
      renderSpatialFocusDock(dock.querySelector('#sbsSpatialDockList')!, cards, id => this.focusSpatialTab(id));
      if (dockWasHidden) revealSelectedSpatialScreen(dock.querySelector('#sbsSpatialDockList')!);
      dock.querySelector('#sbsSpatialFocusTitle')!.textContent = active.title;
      dock.querySelector('#sbsSpatialFocusCount')!.textContent = `${cards.length} screens · ${Math.max(0, cards.length - 1)} sleeping`;
    }
    try { localStorage.setItem('snakecity.spatial-view.v1', this.spatialOverview ? 'overview' : this.spatialEnabled ? 'focused' : 'standard'); } catch { /* storage unavailable */ }
    const roomButton = this.container.querySelector<HTMLButtonElement>('#sbsSpatialBtn')!;
    roomButton.textContent = this.spatialOverview ? 'Open selected' : this.spatialEnabled ? 'Back to room' : 'Room';
    roomButton.setAttribute('aria-pressed', String(this.spatialOverview));
    if (this.spatialOverview) {
      const cards = spatialTabCards(tabs, active.id, url => !this.studyMode || this.isAllowedDuringStudyMode(url));
      renderSpatialTabCards(this.container.querySelector('#sbsSpatialCards')!, cards, id => this.focusSpatialTab(id), id => {
        this.browser.closeTab(id);
        this.render(false);
        this.container.querySelector<HTMLButtonElement>('#sbsSpatialResume')?.focus();
      });
      this.container.querySelector('#sbsSpatialCount')!.textContent = `${cards.length} tab${cards.length === 1 ? '' : 's'} · 0 live pages`;
      this.toolsPanelEl.classList.add('hidden');
      this.disposePrimaryViewport();
      this.renderSpatialGallery(cards);
      this.statusEl.textContent = 'Spatial overview · all website views unloaded';
      return;
    }
    this.disposeSpatialGallery();
    const kind = spatialViewportKind(false, toolsRoute !== null, this.isNativeDesktop, active.url.startsWith('chrome://'));
    if (kind === 'none' && toolsRoute !== null) {
      this.disposePrimaryViewport();
      this.toolsPanelEl.classList.remove('hidden');
      this.statusEl.textContent = `Loading Study Center · ${active.title}`;
      void this.ensureToolsWorkspace(toolsRoute);
      return;
    }
    this.toolsPanelEl.classList.add('hidden');
    const frameKey = `${active.id}|${active.url}|${active.proxyMode ? '1' : '0'}`;
    if (!forceFrameReload && this.lastFrameKey === frameKey) return;
    // Removing the preceding element destroys its browsing context instead of merely hiding it.
    this.disposePrimaryViewport();
    this.lastFrameKey = frameKey;
    const generation = this.viewportGeneration;
    if (kind === 'native') {
      void this.nativePolicyReady.then(ready => {
        if (!ready || this.destroyed || generation !== this.viewportGeneration) return;
        this.mountNativeViewport(active.id, active.url, generation);
      }).catch(() => { if (generation === this.viewportGeneration) this.statusEl.textContent = 'Native Chromium could not open this page.'; });
    } else {
      const frameTarget = this.browser.getIframeSrcForTab(active);
      const frame = document.createElement('iframe');
      frame.id = 'sbsViewport';
      frame.className = 'sbs-viewport';
      frame.title = 'Portal Browser Viewport';
      frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups');
      frame.referrerPolicy = 'no-referrer';
      if (frameTarget.srcdoc !== undefined) frame.srcdoc = frameTarget.srcdoc;
      else if (frameTarget.src) frame.src = frameTarget.src;
      this.iframeEl = frame;
      frame.addEventListener('load', () => {
        if (this.iframeEl === frame && generation === this.viewportGeneration && !this.destroyed) {
          this.statusEl.textContent = active.url.startsWith('chrome://') ? 'Selected screen ready' : 'Selected viewport loaded · sites may restrict embedding';
        }
      });
      this.container.querySelector('.sbs-viewport-wrap')!.append(frame);
    }
  }

  private visibleSpatialCards() {
    return spatialTabCards(this.browser.getTabs(), this.browser.getActiveTab().id, url => !this.studyMode || this.isAllowedDuringStudyMode(url));
  }

  private disposeSpatialGallery(): void {
    if (this.galleryScene || this.galleryLoading) this.galleryGeneration++;
    this.galleryLoading = false;
    this.galleryScene?.dispose(); this.galleryScene = null;
  }

  private renderSpatialGallery(cards: ReturnType<typeof spatialTabCards>): void {
    const gallery = this.container.querySelector<HTMLElement>('#sbsSpatialGallery')!;
    const grid = this.container.querySelector<HTMLElement>('#sbsSpatialCards')!;
    const toggle = this.container.querySelector<HTMLButtonElement>('#sbsSpatialGalleryToggle')!;
    gallery.classList.toggle('hidden', !this.galleryEnabled);
    grid.classList.toggle('hidden', this.galleryEnabled);
    toggle.textContent = this.galleryEnabled ? 'List view' : '3D gallery';
    toggle.setAttribute('aria-pressed', String(this.galleryEnabled));
    if (!this.galleryEnabled) { this.disposeSpatialGallery(); return; }
    const wing = galleryWing(cards, this.galleryIndex); this.galleryIndex = wing.index;
    this.container.querySelector('#sbsGalleryWing')!.textContent = `Wing ${wing.index + 1} / ${wing.count}`;
    this.container.querySelector<HTMLButtonElement>('#sbsGalleryPrevious')!.disabled = wing.index === 0;
    this.container.querySelector<HTMLButtonElement>('#sbsGalleryNext')!.disabled = wing.index + 1 >= wing.count;
    const list = this.container.querySelector<HTMLElement>('#sbsGalleryScreenList')!;
    renderSpatialFocusDock(list, wing.cards, id => this.focusSpatialTab(id));
    if (this.galleryScene) { this.galleryScene.setCards(wing.cards, wing.index * GALLERY_WING_SIZE); return; }
    if (this.galleryLoading) return;
    this.galleryLoading = true;
    const generation = ++this.galleryGeneration;
    const fail = () => {
      if (generation !== this.galleryGeneration || this.destroyed) return;
      this.galleryEnabled = false; this.disposeSpatialGallery(); this.render(false);
      this.statusEl.textContent = '3D renderer unavailable. The lightweight room remains available.';
    };
    void import('./SpatialGalleryScene').then(({ SpatialGalleryScene }) => {
      if (this.destroyed || generation !== this.galleryGeneration || !this.spatialOverview || !this.galleryEnabled) return;
      this.galleryLoading = false;
      this.galleryScene = new SpatialGalleryScene(this.container.querySelector('#sbsGalleryCanvasHost')!, id => this.focusSpatialTab(id), fail);
      const current = galleryWing(this.visibleSpatialCards(), this.galleryIndex);
      this.galleryScene.setCards(current.cards, current.index * GALLERY_WING_SIZE);
    }).catch(fail);
  }

  private canSleepActiveScreen(): boolean {
    if (this.protectedTabId !== this.browser.getActiveTab().id) return true;
    this.statusEl.textContent = 'Screen kept awake. Save your work, then choose Allow sleep.';
    this.container.querySelector<HTMLButtonElement>('#sbsKeepAwake')?.focus();
    return false;
  }

  private focusSpatialTab(id: string): void {
    if (id !== this.browser.getActiveTab().id && !this.canSleepActiveScreen()) return;
    const tab = this.browser.getTabs().find(candidate => candidate.id === id);
    if (!tab || (this.studyMode && !this.isAllowedDuringStudyMode(tab.url))) return;
    this.spatialOverview = false;
    this.browser.activateTab(id);
    this.render(false);
  }

  private syncActiveFrameKey(): void {
    const tab = this.browser.getActiveTab();
    this.lastFrameKey = `${tab.id}|${tab.url}|${tab.proxyMode ? '1' : '0'}`;
  }

  private disposePrimaryViewport(): void {
    this.viewportGeneration++;
    this.lastFrameKey = '';
    this.iframeEl?.remove();
    this.iframeEl = null;
    this.nativeWebviewEl?.remove();
    this.nativeWebviewEl = null;
  }

  private createNativeGuest(id: string, url: string, className = ''): HTMLElement {
    const guest = document.createElement('webview');
    guest.id = id;
    guest.className = className;
    guest.setAttribute('partition', 'persist:snakecity-browser');
    guest.setAttribute('allowpopups', '');
    guest.setAttribute('webpreferences', 'contextIsolation=yes, sandbox=yes, nodeIntegration=no');
    guest.setAttribute('src', url);
    return guest;
  }

  private mountNativeViewport(tabId: string, url: string, generation: number): void {
    const guest = this.createNativeGuest('sbsNativeViewport', url, 'sbs-viewport');
    const current = () => !this.destroyed && generation === this.viewportGeneration &&
      this.nativeWebviewEl === guest && this.browser.getActiveTab().id === tabId;
    guest.addEventListener('did-start-loading', () => { if (current()) this.statusEl.textContent = 'Native Chromium page loading…'; });
    guest.addEventListener('did-stop-loading', () => { if (current()) this.statusEl.textContent = 'Native Chromium page ready'; });
    guest.addEventListener('page-title-updated', event => {
      if (!current()) return;
      const title = (event as Event & { title?: string }).title;
      if (title) this.browser.updateActiveTabMetadata(undefined, title);
      this.render(false);
    });
    let firstCommit = true;
    const onNavigate = (event: Event) => {
      if (!current()) return;
      const detail = event as Event & { url?: string; isMainFrame?: boolean };
      const next = detail.url;
      if (detail.isMainFrame === false || !next || !/^https?:\/\//i.test(next) || (this.studyMode && !this.isAllowedDuringStudyMode(next))) return;
      this.browser.commitActiveBrowserLocation(next, firstCommit);
      firstCommit = false;
      this.syncActiveFrameKey();
      this.render(false);
    };
    guest.addEventListener('did-navigate', onNavigate);
    guest.addEventListener('did-navigate-in-page', onNavigate);
    this.nativeWebviewEl = guest;
    this.container.querySelector('.sbs-viewport-wrap')!.append(guest);
  }

  private closeAssistant(): void {
    this.assistantGeneration++;
    this.container.querySelector('#sbsAssistantViewport')?.remove();
    this.container.querySelector('#sbsAssistantPanel')?.classList.add('hidden');
    this.container.querySelector('.sbs-viewport-wrap')?.classList.remove('has-assistant');
    this.container.querySelector('#sbsAssistantBtn')?.setAttribute('aria-expanded', 'false');
    this.toolsWorkspace?.refreshReaderLayout();
  }

  private syncNativeStudyMode(): void {
    if (!this.isNativeDesktop) return;
    this.nativePolicyReady = window.snakeCityDesktop!.setStudyMode(this.studyMode)
      .then(() => true)
      .catch(() => {
        if (!this.destroyed) this.statusEl.textContent = 'Could not apply Study Mode. Reopen the browser to retry.';
        return false;
      });
  }

  private openAssistant(url: string): void {
    const provider = Object.entries(ASSISTANT_URLS).find(([, candidate]) => candidate === url)?.[0];
    if (!provider) return;
    if (!this.isNativeDesktop) {
      window.open(url, '_blank', 'noopener,noreferrer');
      this.statusEl.textContent = 'If your browser blocked the assistant, allow pop-ups and try again. Sign in if required.';
      return;
    }
    if (this.spatialOverview) this.focusSpatialTab(this.browser.getActiveTab().id);
    const panel = this.container.querySelector<HTMLElement>('#sbsAssistantPanel');
    const select = this.container.querySelector<HTMLSelectElement>('#sbsAssistantProvider');
    if (!panel || !select) return;
    select.value = provider;
    panel.classList.remove('hidden');
    this.container.querySelector('.sbs-viewport-wrap')?.classList.add('has-assistant');
    this.container.querySelector('#sbsAssistantBtn')?.setAttribute('aria-expanded', 'true');
    this.toolsWorkspace?.refreshReaderLayout();
    const existing = panel.querySelector('#sbsAssistantViewport');
    if (existing?.getAttribute('src') === url) return;
    existing?.remove();
    const generation = ++this.assistantGeneration;
    void this.nativePolicyReady.then(ready => {
      if (!ready || this.destroyed || this.spatialOverview || generation !== this.assistantGeneration) return;
      panel.append(this.createNativeGuest('sbsAssistantViewport', url));
    }).catch(() => { if (generation === this.assistantGeneration) this.statusEl.textContent = 'Assistant could not be opened.'; });
  }

  private async ensureToolsWorkspace(toolsRoute: Parameters<BrowserToolsWorkspace['setActiveTool']>[0]): Promise<void> {
    if (this.toolsWorkspace) {
      this.toolsWorkspace.setActiveTool(toolsRoute, false);
      this.statusEl.textContent = `Study Center · ${this.browser.getActiveTab().title}`;
      return;
    }
    try {
      const { BrowserToolsWorkspace } = await import('./BrowserToolsWorkspace');
      if (this.destroyed) return;
      this.toolsWorkspace = new BrowserToolsWorkspace(this.toolsPanelEl, {
        onOpenAssistant: (url) => this.openAssistant(url),
        onStatus: (msg) => {
          this.statusEl.textContent = msg;
        },
        onToolRouteChange: (toolId) => {
          const targetRoute = getToolsRouteForId(toolId);
          if (this.browser.getActiveTab().url !== targetRoute) {
            this.browser.navigateActiveTab(targetRoute, false);
            this.render(false);
          }
        },
      });
      this.toolsWorkspace.setActiveTool(toolsRoute, false);
      this.statusEl.textContent = `Study Center · ${this.browser.getActiveTab().title}`;
    } catch {
      this.statusEl.textContent = 'Study Center could not be loaded. Reload and try again.';
    }
  }

  private async initOfflineCache(): Promise<void> {
    try {
      const cachedState = await this.offlineCache.readCachedPortalState();
      if (cachedState) {
        this.browser.hydrateFromOfflineStateSnapshot(cachedState);
        this.render(false);
      }
      await this.offlineCache.registerAndWarm(this.browser.exportOfflineStateSnapshot());
      if (!this.spatialEnabled && this.offlineCache.isOnline()) {
        const urls = extractBookmarkCacheableUrls(
          this.browser.getCustomBookmarks(),
          this.browser.getHistory().slice(0, 6),
          10,
        );
        if (urls.length > 0) {
          void this.offlineCache.precachePortalUrls(urls, this.browser.getSettings());
        }
      }
    } catch {
      // keep shell running cleanly if SW is unavailable
    }
  }

  private transitionToGameWorld(): void {
    if (!this.canSleepActiveScreen()) return;
    this.destroy();
    this.onEnterGameWorld();
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.disposePrimaryViewport();
    this.disposeSpatialGallery();
    this.closeAssistant();
    this.toolsWorkspace?.destroy();
    window.removeEventListener('message', this.messageHandler);
    window.removeEventListener('resize', this.onSpatialResize);
    this.container.remove();
  }
}
