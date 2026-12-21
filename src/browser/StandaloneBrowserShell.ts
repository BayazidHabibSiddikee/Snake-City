import { PortalChromiumManager } from '../browser';
import { ASSISTANT_URLS } from './assistantHandoff';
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
  private readonly browser = new PortalChromiumManager();
  private readonly offlineCache = new PortalOfflineCacheController();
  private readonly onEnterGameWorld: () => void;
  private readonly onReturnToMainMenu?: () => void;
  private readonly container: HTMLDivElement;
  private readonly tabStripEl: HTMLDivElement;
  private readonly omniboxEl: HTMLInputElement;
  private readonly bookmarkBtnEl: HTMLButtonElement;
  private readonly toolsBtnEl: HTMLButtonElement;
  private readonly proxyBtnEl: HTMLButtonElement;
  private readonly iframeEl: HTMLIFrameElement;
  private readonly nativeWebviewEl: HTMLElement | null;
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
  private nativeViewportReady: Promise<void> = Promise.resolve();

  constructor(
    root: HTMLElement,
    onEnterGameWorld: () => void,
    onReturnToMainMenu?: () => void,
    initialRoute = 'chrome://newtab',
    initialStudyMode = false,
    private readonly onOpenGames?: () => void,
  ) {
    this.studyMode = initialStudyMode;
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
        <div class="sbs-study-destinations hidden" id="sbsStudyDestinations" role="group" aria-label="Study workspace tabs">
          <span>STUDY ·</span>
          <button type="button" class="sbs-btn" data-study-route="chrome://pdf-reader">Reader</button>
          <button type="button" class="sbs-btn" data-study-route="https://chatgpt.com/">ChatGPT</button>
          <button type="button" class="sbs-btn" data-study-route="https://gemini.google.com/app">Gemini</button>
          <button type="button" class="sbs-btn" data-study-route="https://copilot.microsoft.com/">Copilot</button>
          ${this.isNativeDesktop
            ? '<button type="button" class="sbs-btn" data-study-route="https://www.khanacademy.org/" title="Open educational lessons and videos on Khan Academy">Khan Academy</button>'
            : '<span class="sbs-study-unavailable" title="The isolated web reader blocks third-party cookies required by Khan Academy">Learning videos available in desktop Chromium</span>'}
        </div>
        <div class="sbs-top-actions">
          <button type="button" class="sbs-btn" id="sbsNewTabBtn" title="New Tab">+ Tab</button>
          <button type="button" class="sbs-btn" id="sbsReaderBtn" title="Open the PDF reader">PDF reader</button>
          ${this.onOpenGames ? '<button type="button" class="sbs-btn" id="sbsGamesBtn" title="Open local multiplayer games">Games</button>' : ''}
          <button type="button" class="sbs-btn" id="sbsStudyModeBtn" title="Block general browsing while studying">Study: OFF</button>
          <button type="button" class="sbs-btn" id="sbsAssistantBtn" aria-expanded="false" title="Open an AI assistant beside this page">AI sidebar</button>
          <button type="button" class="sbs-btn" id="sbsExtensionsBtn" title="Manage browser extensions">Extensions</button>
          <button type="button" class="sbs-btn" id="sbsVaultBtn" title="Open encrypted local password vault">Vault</button>
          ${onReturnToMainMenu ? '<button type="button" class="sbs-btn" id="sbsMainMenuBtn">Main Menu</button>' : ''}
          <button type="button" class="sbs-btn primary" id="sbsEnterWorldBtn">Enter Snake City</button>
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
            placeholder="Search the web or enter URL (https://..., chrome://newtab, chrome://tools)"
            autocomplete="off"
          />
        </form>
        <button type="button" class="sbs-nav-btn" id="sbsBookmarkBtn" title="Bookmark page">☆</button>
        <button type="button" class="sbs-nav-btn" id="sbsToolsBtn" title="Image, ZIP, PDF &amp; Document Tools (chrome://tools)">Tools</button>
        <button type="button" class="sbs-nav-btn" id="sbsMediaBtn" title="Control video and audio in the active page">Media</button>
        <button type="button" class="sbs-nav-btn" id="sbsProxyBtn" title="Toggle privacy shield and ad blocking">Shield: ON</button>
      </div>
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
        <div id="sbsToolsPanel" class="sbs-tools-panel hidden"></div>
        <iframe
          id="sbsViewport"
          class="sbs-viewport"
          title="Portal Browser Viewport"
          sandbox="allow-scripts allow-forms allow-popups"
          referrerpolicy="no-referrer"
        ></iframe>
        ${this.isNativeDesktop ? '<webview id="sbsNativeViewport" src="about:blank" partition="persist:snakecity-browser" class="sbs-viewport hidden" allowpopups webpreferences="contextIsolation=yes, sandbox=yes, nodeIntegration=no"></webview>' : ''}
        ${this.isNativeDesktop ? `<aside class="sbs-assistant-panel hidden" id="sbsAssistantPanel" aria-label="AI assistant">
          <div class="sbs-assistant-header"><label for="sbsAssistantProvider">AI assistant</label>
            <select id="sbsAssistantProvider" aria-label="Choose AI assistant"><option>ChatGPT</option><option>Gemini</option><option>Copilot</option></select>
            <button type="button" class="sbs-btn" id="sbsAssistantClose" aria-label="Close AI sidebar">Close</button></div>
          <p class="sbs-assistant-note">Use your own account. Provider limits may apply. Material is shared only when you choose to insert and send it.</p>
          <webview id="sbsAssistantViewport" src="about:blank" partition="persist:snakecity-browser" allowpopups webpreferences="contextIsolation=yes, sandbox=yes, nodeIntegration=no"></webview>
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
    this.iframeEl = this.container.querySelector('#sbsViewport')!;
    this.nativeWebviewEl = this.container.querySelector('#sbsNativeViewport');
    if (this.nativeWebviewEl) {
      this.nativeViewportReady = new Promise((resolve) => {
        this.nativeWebviewEl!.addEventListener('dom-ready', () => resolve(), { once: true });
      });
    }
    this.toolsPanelEl = this.container.querySelector('#sbsToolsPanel')!;
    this.statusEl = this.container.querySelector('#sbsStatusText')!;

    this.bindEvents();

    this.messageHandler = (e: MessageEvent) => {
      if (this.destroyed) return;
      if (e.source !== this.iframeEl.contentWindow) return;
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
        this.statusEl.textContent = 'Downloading media through the safe proxy…';
        this.browser.createTab(`/api/browser/media-download?url=${encodeURIComponent(data.mediaUrl)}`);
        this.render(true);
      } else if (data.type === 'SERPENT_PORTAL_TAB_LOADED') {
        this.browser.updateActiveTabMetadata(data.url, data.title);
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

    this.nativeWebviewEl?.addEventListener('did-start-loading', () => {
      this.statusEl.textContent = 'Native Chromium page loading…';
    });
    this.nativeWebviewEl?.addEventListener('did-stop-loading', () => {
      this.statusEl.textContent = 'Native Chromium page ready';
    });
    this.nativeWebviewEl?.addEventListener('page-title-updated', (event) => {
      const title = (event as Event & { title?: string }).title;
      if (title) this.browser.updateActiveTabMetadata(undefined, title);
      this.render(false);
    });
    this.nativeWebviewEl?.addEventListener('did-navigate', (event) => {
      const url = (event as Event & { url?: string }).url;
      if (!url || url === 'about:blank') return;
      this.browser.updateActiveTabMetadata(url);
      this.render(false);
    });

    this.render(true);
    if (this.studyMode) {
      this.container.querySelector<HTMLButtonElement>('[data-study-route="chrome://pdf-reader"]')?.focus();
    }
    void this.initOfflineCache();
  }

  private bindEvents(): void {
    this.container.querySelector('#sbsReaderBtn')?.addEventListener('click', () => {
      this.browser.openOrFocusUrl('chrome://pdf-reader', 'PDF Reader');
      this.render(true);
    });
    this.container.querySelector('#sbsGamesBtn')?.addEventListener('click', () => this.onOpenGames?.());
    this.container.querySelector('#sbsAssistantBtn')?.addEventListener('click', () => {
      const selected = this.container.querySelector<HTMLSelectElement>('#sbsAssistantProvider')?.value ?? 'ChatGPT';
      this.openAssistant(ASSISTANT_URLS[selected] ?? ASSISTANT_URLS.ChatGPT);
    });
    this.container.querySelector('#sbsAssistantClose')?.addEventListener('click', () => {
      this.container.querySelector('#sbsAssistantPanel')?.classList.add('hidden');
      this.container.querySelector('.sbs-viewport-wrap')?.classList.remove('has-assistant');
      this.container.querySelector('#sbsAssistantBtn')?.setAttribute('aria-expanded', 'false');
      this.toolsWorkspace?.refreshReaderLayout();
    });
    this.container.querySelector<HTMLSelectElement>('#sbsAssistantProvider')?.addEventListener('change', (event) => {
      const provider = (event.currentTarget as HTMLSelectElement).value;
      if (ASSISTANT_URLS[provider]) this.openAssistant(ASSISTANT_URLS[provider]);
    });
    this.container.querySelector('#sbsNewTabBtn')?.addEventListener('click', () => {
      if (this.studyMode) return;
      this.browser.createTab('chrome://newtab');
      this.render(true);
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-study-route]').forEach((button) => {
      button.addEventListener('click', () => {
        if (!this.studyMode) return;
        const route = button.dataset.studyRoute;
        if (!route || !this.isAllowedDuringStudyMode(route)) return;
        const title = button.textContent?.trim() || 'Study workspace';
        this.browser.openOrFocusUrl(route, title);
        this.render(true);
      });
    });

    this.container.querySelector('#sbsStudyModeBtn')?.addEventListener('click', () => {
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
      if (!this.onReturnToMainMenu) return;
      this.destroy();
      this.onReturnToMainMenu();
    });

    this.container.querySelector('#sbsBackBtn')?.addEventListener('click', () => {
      this.browser.goBack();
      this.render(true);
    });

    this.container.querySelector('#sbsFwdBtn')?.addEventListener('click', () => {
      this.browser.goForward();
      this.render(true);
    });

    this.container.querySelector('#sbsReloadBtn')?.addEventListener('click', () => {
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
          this.iframeEl.contentWindow?.postMessage({ type: 'SERPENT_MEDIA_CONTROL', action, bridgeToken: this.browser.getBridgeToken() }, '*');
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
    if (this.studyMode && !this.isAllowedDuringStudyMode(raw)) {
      this.statusEl.textContent = 'Study Mode blocked this navigation. Open a document or use an approved study assistant.';
      return;
    }
    this.statusEl.textContent = this.studyMode ? 'Study Mode · Opening approved study source…' : 'Opening portal…';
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
      .slice(0, 8)
      .map((t) => {
        const isActive = t.id === active.id;
        const safeTitle = t.title.replace(/[<>&"']/g, '').slice(0, 22);
        return `
          <div class="sbs-tab ${isActive ? 'active' : ''}" data-tab-id="${t.id}">
            <span class="sbs-tab-title">${safeTitle || 'Portal Tab'}</span>
            ${tabs.length > 1 ? `<button type="button" class="sbs-tab-close" data-close-id="${t.id}" aria-label="Close tab">×</button>` : ''}
          </div>
        `;
      })
      .join('');

    this.tabStripEl.querySelectorAll<HTMLElement>('.sbs-tab').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.dataset.tabId;
        if (id) {
          this.browser.activateTab(id);
          this.render(true);
        }
      });
    });

    this.tabStripEl.querySelectorAll<HTMLButtonElement>('.sbs-tab-close').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.closeId;
        if (id) {
          this.browser.closeTab(id);
          this.render(true);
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

    if (toolsRoute !== null) {
      this.toolsPanelEl.classList.remove('hidden');
      this.iframeEl.classList.add('hidden');
      this.nativeWebviewEl?.classList.add('hidden');
      this.statusEl.textContent = `Loading Study Center · ${active.title}`;
      void this.ensureToolsWorkspace(toolsRoute);
      return;
    }

    this.toolsPanelEl.classList.add('hidden');
    const isInternal = active.url.startsWith('chrome://');
    this.iframeEl.classList.toggle('hidden', this.isNativeDesktop && !isInternal);
    this.nativeWebviewEl?.classList.toggle('hidden', !this.isNativeDesktop || isInternal);

    const frameTarget = this.browser.getIframeSrcForTab(active);
    const frameKey = `${active.id}|${active.url}|${active.proxyMode ? '1' : '0'}`;
    if (forceFrameReload || this.lastFrameKey !== frameKey) {
      this.lastFrameKey = frameKey;
      if (this.isNativeDesktop && !isInternal && frameTarget.src) {
        const loadURL = (this.nativeWebviewEl as (HTMLElement & { loadURL?: (url: string) => Promise<void> }) | null)?.loadURL;
        if (loadURL && this.nativeWebviewEl) {
          void Promise.all([this.nativePolicyReady, this.nativeViewportReady]).then(([ready]) => {
            if (!ready || this.destroyed || this.lastFrameKey !== frameKey) return;
            return loadURL.call(this.nativeWebviewEl, active.url);
          }).catch(() => {
            this.statusEl.textContent = 'Native Chromium could not load this page.';
          });
        }
      } else if (frameTarget.srcdoc !== undefined) {
        this.iframeEl.removeAttribute('src');
        this.iframeEl.srcdoc = frameTarget.srcdoc;
      } else if (frameTarget.src) {
        this.iframeEl.removeAttribute('srcdoc');
        this.iframeEl.src = frameTarget.src;
      }
    }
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
    const panel = this.container.querySelector<HTMLElement>('#sbsAssistantPanel');
    const view = this.container.querySelector<HTMLElement>('#sbsAssistantViewport');
    const select = this.container.querySelector<HTMLSelectElement>('#sbsAssistantProvider');
    if (!panel || !view || !select) return;
    select.value = provider;
    panel.classList.remove('hidden');
    this.container.querySelector('.sbs-viewport-wrap')?.classList.add('has-assistant');
    this.container.querySelector('#sbsAssistantBtn')?.setAttribute('aria-expanded', 'true');
    this.toolsWorkspace?.refreshReaderLayout();
    // The guest uses the same restricted Chromium session and navigation policy as the browser.
    if (view.getAttribute('src') !== url) view.setAttribute('src', url);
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
      if (this.offlineCache.isOnline()) {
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
    this.destroy();
    this.onEnterGameWorld();
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.toolsWorkspace?.destroy();
    window.removeEventListener('message', this.messageHandler);
    this.container.remove();
  }
}
