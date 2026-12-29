# Snake City Spatial Browser: stage 1

Open the Browser and select **Spatial Room**. Each tab is a perspective-rendered screen using its local title/address, not a running website or remote screenshot. There are zero live browsing contexts in the room overview; choosing a screen opens one interactive browser surface in the existing shell. The native desktop AI sidebar is an explicit second view and is destroyed when closed or when entering the room. Web/PWA uses the existing sandbox, not a new embedding bypass. The existing game world, reader, and friend rooms remain separate destinations.

Every page switch removes the preceding iframe or native guest instead of just hiding it. The shared native browser session preserves cookies where permitted; re-opening a tab reloads its current URL. It does not preserve arbitrary website DOM, unsaved forms, streaming playback, or in-memory app state. No background media automation or remote snapshot fetching. The overview supports all tab records rather than the previous first-eight display limit. It avoids adding another GPU renderer.

## Verification

- 292 automated tests passed, plus TypeScript and production Vite build.
- Headless real Chromium: 1/4/12/24 tabs, zero active iframe/webview elements in the overview, one selected page in focus, real local page restored after the old iframe was detached, 1- and 24-tab reloads preserved, and 390-pixel viewport scrolled without document overflow. Sample renderer JS heap was 2.12, 2.26, 2.59 and 2.08 MiB respectively; this is **not** whole-process RAM or a performance guarantee for arbitrary sites.
- Actual Electron 45.7.0 using the production shell and isolated native session: local page rendered its expected text, entry into the room destroyed the old native guest target, resume mounted a different target with the saved URL, PDF reader released the guest. External services and real hardware were not used.

To reproduce with a clean test profile, build the source, serve `dist` at localhost:4197 (browser) or :4198 (Electron), add a temporary `dist/spatial-fixture.html` containing `<h1>Native fixture</h1>`, and start Chromium/Electron with remote debugging port 9228/9229. Run `node scripts/verify-spatial-browser.mjs` or `node scripts/verify-spatial-native.mjs` respectively. Both only use local fixture navigation and can accept `SPATIAL_CDP_URL` and `SPATIAL_TEST_URL`. For Electron use the actual `desktop/main.cjs` with `SNAKECITY_URL=http://127.0.0.1:4198/?mode=browser`. Remove the fixture after testing.

Remaining release gates: whole-process RAM and latency across realistic browsing loads, physical Android/desktop testing, real third-party provider sign-in where permitted, and PDF/LAN flows. No production deployment or paid provider required.
