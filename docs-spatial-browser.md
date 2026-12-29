# Snake City Spatial Browser: stage 1

Open the Browser and select **Spatial Room**. Each tab is a perspective-rendered screen using its local title/address, not a running website or remote screenshot. There are zero live browsing contexts in the room overview; choosing a screen opens one interactive browser surface in the existing shell. The native desktop AI sidebar is an explicit second view and is destroyed when closed or when entering the room. Web/PWA uses the existing sandbox, not a new embedding bypass. The existing game world, reader, and friend rooms remain separate destinations.

Every page switch removes the preceding iframe or native guest instead of just hiding it. The shared native browser session preserves cookies where permitted; re-opening a tab reloads its current URL. It does not preserve arbitrary website DOM, unsaved forms, streaming playback, or in-memory app state. No background media automation or remote snapshot fetching. The overview supports all tab records rather than the previous first-eight display limit. It avoids adding another GPU renderer.

## Verification

- 292 automated tests passed, plus TypeScript and production Vite build.
- Headless real Chromium: 1/4/12/24 tabs, zero active iframe/webview elements in the overview, one selected page in focus, real local page restored after the old iframe was detached, 1- and 24-tab reloads preserved, and 390-pixel viewport scrolled without document overflow. Sample renderer JS heap was 2.12, 2.26, 2.59 and 2.08 MiB respectively; this is **not** whole-process RAM or a performance guarantee for arbitrary sites.
- Actual Electron 45.7.0 using the production shell and isolated native session: local page rendered its expected text, entry into the room destroyed the old native guest target, resume mounted a different target with the saved URL, PDF reader released the guest. External services and real hardware were not used.

To reproduce with a clean test profile, build the source, serve `dist` at localhost:4197 (browser) or :4198 (Electron), add a temporary `dist/spatial-fixture.html` containing `<h1>Native fixture</h1>`, and start Chromium/Electron with remote debugging port 9228/9229. Run `node scripts/verify-spatial-browser.mjs` or `node scripts/verify-spatial-native.mjs` respectively. Both only use local fixture navigation and can accept `SPATIAL_CDP_URL` and `SPATIAL_TEST_URL`. For Electron use the actual `desktop/main.cjs` with `SNAKECITY_URL=http://127.0.0.1:4198/?mode=browser`. Remove the fixture after testing.

Remaining release gates: whole-process RAM and latency across realistic browsing loads, physical Android/desktop testing, real third-party provider sign-in where permitted, and PDF/LAN flows. No production deployment or paid provider required.

## Stage 2 — the focus deck and actual process memory

The selected page remains interactive inside a bordered work surface. Desktop uses a scrollable side rail; phones use a bottom horizontal dock that keeps the selected screen visible. Selecting another screen replaces the old guest. The overview updates existing keyed shell elements rather than rebuilding them; off-screen cards use content visibility and only the hovered/focused screen transitions. Perspective is supplied by the room instead of creating one transformed layer for every tab.

A clean, headless Chromium process was profiled with `SystemInfo.getProcessInfo` and Linux `/proc/<pid>/smaps_rollup`. The table is the median of three samples per step from one sequential controlled run. All fixtures were local (700 study cards, canvas plot, 8 MiB typed data buffer); the 4 comparison tabs loaded ordinary independent copies of that fixture. No external pages or video playback were used.

| Workload | Browser processes | Total PSS (MiB) | Summed RSS (MiB) |
|---|---:|---:|---:|
| 1 sleeping record | 4 | 221.4 | 397.2 |
| 4 sleeping records | 4 | 222.4 | 398.4 |
| 12 sleeping records | 4 | 229.7 | 408.8 |
| 24 sleeping records | 4 | 241.5 | 423.6 |
| 24 records + one live rich fixture | 4 | 277.3 | 467.5 |
| Overview immediately before control tabs | 4 | 278.6 | 473.7 |
| Same overview + four ordinary live local tabs | 8 | 429.3 | 978.2 |
| Overview after closing control tabs | 4 | 276.8 | 472.5 |

Before keyed rendering/content-visibility/no per-card transform, a separate run measured 322.5 MiB for the 24-record overview. The final sample measured 241.5 MiB, about 25% less, with the caveat that allocator/cache state and machine load vary. In the immediate control comparison four additional live local browser tabs added 150.7 MiB PSS and four processes; closing them recovered nearly all the measured difference. PSS apportions shared pages; summed RSS counts shared pages more than once. These are Linux headless fixture observations, not physical device measurements or a claim that 24 tabs use the same RAM as all real websites. The page-mount observation (676 ms) is not full page load latency.

For the benchmark, copy `tests/fixtures/spatial-memory-fixture.html` into built `dist` only for the test. Start a clean local Chromium using the stage-1 CDP setup, then run `node scripts/verify-spatial-focus.mjs`. It validates native browser frame count, switched/detached context, selected dock visibility, and 390px mobile viewport bounds, then reports the process memory samples. Delete the temporary fixture from `dist` afterward. The fixture is a deliberately synthetic controlled document, not a bundled service.

## Stage 3 — opt-in real 3D gallery

The standard room remains the default lightweight zero-WebGL overview. Select **3D gallery** to dynamically load a local Three.js scene: a perspective-rendered room with matte flooring, screen stations, shelves, and viewpoint controls. Eight tabs per wing, with all records accessible across wings (24 records = 3 wings). Each texture is generated from its local title/address, never actual page pixels or a remote image. Screen picking is raycasting against the displayed 3D plane; the separate labeled screen buttons provide keyboard access and a mobile alternative. Navigation to the focused page destroys the scene, textures, geometry, renderer and WebGL context, and only then mounts the selected browser surface. No continuous animation loop: the gallery redraws on resize, wing or viewpoint changes. On an unsupported or lost WebGL context the metadata grid remains available.

The gallery module is a separate lazy bundle using the existing Three.js dependency. It is optional because a GPU-backed scene has an additional resource cost even with zero live browsing contexts. Realistic physical-device graphics/FPS and energy consumption are still unverified.

The regular parallel suite intermittently times out in the pre-existing eight-player WebSocket test (unrelated files unchanged); all 293 tests pass when run with `node --test --test-concurrency=1 firestore.rules.test.ts tests/*.test.mjs tests/*.test.ts`. Type-check and build pass. The intermittent game test is a production reliability issue, not a reason to claim the arena is ready.

Final real Chromium integration (`scripts/verify-spatial-gallery.mjs`) verified three wings of 8 screens, viewpoint controls, an actual projected pointer/raycast selecting the intended tab, one focused iframe after the gallery canvas was removed, return to 3D, 390px responsive layout, and restoration of all 24 metadata cards. A second run with WebGL explicitly disabled confirmed fallback to the metadata room. Static local rehearsal served the shell only; external website content was not tested. No frame-rate claim.

## Stage 4 — protect a student's current screen before sleep

Sleeping cards and dock entries explicitly say **reloads**. The focus deck offers an opt-in **Keep awake** switch for the selected HTTP(S) page. It prevents Snake City's own tab-switch, new tab, overview, reader, games/menu, back/forward, reload, URL entry, proxy change and active-tab close paths from unloading that guest until the user chooses **Allow sleep**. It does not add a hidden guest, collect or store third-party form values, override website navigation/authentication, or prevent operating system/app crashes. The lock is session-only. The current page can remain live while the user looks at the existing deck or explicitly opens the native study assistant. Deliberately sleeping a page still reloads it, so users should save their work first.

Real native Electron continuity rehearsal (`scripts/verify-spatial-continuity.mjs` with `tests/fixtures/spatial-continuity-fixture.html` served from built `dist`):
- In a local fixture, typed an ephemeral answer and a site-saved answer, navigated by `history.pushState` to a practice URL/hash, and scrolled.
- With Keep awake on, room navigation, new tab, reader, reload, and another dock screen all retained the exact guest ID, unsaved answer and scroll position.
- After allowing sleep, the overview had zero iframe/webview guests. Reopening restored the practice URL/hash and the site's explicit localStorage-saved answer. It did **not** restore unsaved answer or scroll position, as disclosed by the UI.
- Back/forward and rapid alternate-screen switching restored the correct current route with one guest, not a late load from the old one.

This local fixture exercises site-owned saving, not access to or preservation of real user content. Cross-site app session behavior, device-specific browser quirks, and real learning flows remain release gates. To reproduce, copy the fixture to `dist/spatial-continuity-fixture.html`, run native desktop with the same local CDP setup from Stage 1, then `node scripts/verify-spatial-continuity.mjs`; remove the fixture afterward.
