# Serpent Peaks (Snake-City)

A 3D WebGL mountain-climbing serpent-to-human cultivation game built with TypeScript, Three.js, D3, and procedural Web Audio.

## Run Locally

**Prerequisites:** Node.js (v24.12+)

1. Install dependencies:
   `npm install`
2. Start the dev server:
   `npm run dev`
3. Type-check, test, and build:
   `npm run lint && npm test && npm run build`

## Production release

The repository includes a production Docker image, `docker-compose.yml`, and GitHub
Actions verification workflow. Run `docker compose up --build` to serve the built
app on `http://localhost:3000`. Copy `.env.example` to `.env` first if you need
the Gemini server integration or a supporter checkout link.

The browser's **Study Mode** limits top-level navigation to local study tools,
ChatGPT, Gemini, Copilot, and Khan Academy. General YouTube pages and Shorts stay
blocked. In desktop Chromium, embedded YouTube player frames are allowed only
when requested by a Khan Academy page. The web/PWA reader uses a stricter opaque
sandbox that blocks third-party cookies, so it does not offer Khan Academy videos;
the browser shows this limitation instead of opening a broken page. SnakeCity
links to Khan Academy directly and does not redistribute its materials.

`VITE_SUPPORTER_CHECKOUT_URL` accepts a hosted HTTPS checkout URL from Stripe,
Paddle, PayPal, or another provider. For a server-owned Stripe Checkout flow, set
`STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `STRIPE_SUCCESS_URL`,
`STRIPE_CANCEL_URL`, and `STRIPE_WEBHOOK_SECRET` in the server environment, then
set `VITE_SERVER_CHECKOUT_ENABLED=true` at build time. Set the success URL to
include Stripe's `{CHECKOUT_SESSION_ID}` placeholder, for example
`https://your-domain.example/?checkout=success&session_id={CHECKOUT_SESSION_ID}`.
The server verifies webhook signatures, rate-limits checkout calls, and verifies
the paid session on return at `/api/billing/verify-session`; it deliberately does
not expose customer email or pretend to provide account entitlements. Refunds,
taxes, supporter-account records, and any paid feature gating still require an
operator policy and identity integration before public monetization.

The production liveness endpoint is `/api/healthz`; use it for a reverse proxy,
container orchestrator, or uptime monitor. It returns JSON and does not expose
secrets or require authentication.

See [`MONETIZATION.md`](MONETIZATION.md) for the supporter checkout launch path,
Stripe webhook endpoint, and production payment safety checklist.

Run `npm run docker:smoke` to build the production image, start it on a temporary
port, and verify `/api/healthz`, `/api/readyz`, the Shield extension download,
and the application shell before deployment.

For a public HTTPS deployment with automatic certificate renewal, use the
separate Caddy profile documented in [`deploy/README.md`](deploy/README.md).
It keeps the app container private on the Docker network and forwards both
normal browser requests and arena WebSockets through Caddy.
Run `npm run deploy:smoke` to validate the public Compose profile and Caddy
configuration without starting a public server.

Before public launch, complete the operator name, jurisdiction, and support
contact in `PRIVACY.md` and `TERMS.md`, and have those documents reviewed for the
operator's jurisdiction. Configure moderation, backups, domain/TLS, and a
production room server for multiplayer.

For a reverse-proxy deployment, set `TRUST_PROXY_HOPS` only to the number of
trusted proxy hops in front of Node; forwarded client-IP headers are ignored by
default. Set `ARENA_ALLOWED_ORIGINS` to the exact HTTPS origins that may open
multiplayer WebSockets and keep `ARENA_REQUIRE_ORIGIN=true` in production.

The server-side browser and media relays are **disabled by default in
production**; the public Caddy profile enforces this. The desktop Chromium
browser, supported direct embeds and local study tools remain available.
For a personal server on a firewall-protected Wi-Fi/LAN, run
`BROWSER_RELAY_MODE=private npm start` and use its literal private IP or
localhost. Do not port-forward this mode or put it behind a public tunnel,
reverse proxy, or shared gateway. Development defaults to loopback-only
relay access. Private relay requests must come directly from a private/loopback
peer; public hostnames, forwarding headers and cross-site browser requests are
rejected. Both routes share eight concurrent requests, two per client, and a
120-request/minute aggregate cap, in addition to their own per-client rate
limits. The page relay rejects oversized responses and pages that forbid frame
embedding, and preserves upstream content security policies. The media route
accepts direct audio/video files only. These are per-process guardrails, not a
metered public proxy service. Run `node scripts/verify-browser-relay.mjs` after
building to check the real HTTP routes against synthetic upstream responses.


When a nonempty allowlist is configured, only those exact origins are accepted.
Room chat is rate-limited and can redact deployment-specific terms with the
comma-separated `ARENA_BLOCKED_TERMS` setting.

Default **per-process** multiplayer capacity is 64 connected clients, 12 game
rooms, 32 active study channels (4 subscriptions per client), 8 concurrent file
transfers, and 64 MiB per file. Configure these with the `ARENA_MAX_*` values in
`.env.example`; file size may be raised to 1 GiB on a measured private LAN.
Over-capacity connections receive HTTP 503 and existing rooms continue.
Ranked matchmaking waits for a room slot. Heartbeats remove stale sockets;
inbound and outbound queues are bounded. File senders wait for server admission
and completion, not a claim that all recipients downloaded the file. Room file
sharing is peer-relayed, not persistent cloud storage or a malware scanner.
These settings are safeguards, not a certified hosting capacity. Run
`node --test tests/arena-capacity.test.ts` for isolated localhost checks and
a four-room, sixteen-client match test.

Ranked Arena verifies Firebase ID tokens on the server and stores ELO results in
the `arenaRankings` collection through Firebase Admin. Configure
`FIREBASE_PROJECT_ID` and a server credential (`FIREBASE_SERVICE_ACCOUNT_JSON`
or `GOOGLE_APPLICATION_CREDENTIALS`) in the deployment environment. Never ship
the service-account key to the client. Firestore clients can read the ladder and
edit their display name or preferred faction; only the arena server can create
or change ranked results. Ranked sign-in and persistence are unavailable until
the server credential is configured.

### Wi-Fi and hotspot rooms

The arena can use the same server over a local Wi-Fi network or phone hotspot.
Run the production server on a machine reachable by the other devices, bind it
to `0.0.0.0`, and allow the connecting app origin in `ARENA_ALLOWED_ORIGINS`
(Android Capacitor builds commonly use `http://localhost` or
`capacitor://localhost`). In the Arena lobby, enter the host's address such as
`http://192.168.1.20:3000` and press **Connect**. The address is stored locally
on that device. This is LAN transport, not peer-to-peer discovery: the host
machine must stay online, and the network must allow client isolation to be
disabled for the devices that should play together.

## Study sidebar and room games

Use **PDF reader** in the browser toolbar to start reading, and **Games** to reach the friend-room lobby. In the desktop browser, use **AI sidebar** to open ChatGPT, Gemini, or Copilot beside a website or the PDF reader. These are third-party services: use your own account and check each provider's current free-access limits. They can require sign-in or restrict particular features. In the PDF reader, choose the current page or a bounded document text extract, then click an assistant; extracted pages are labeled and long documents are marked as truncated. The bridge asks you to insert it and the assistant does not receive a prompt until you send it. The original PDF is not uploaded by this handoff. For scanned pages without extractable text, use an assistant's own file upload if it supports one. In the web/PWA build, assistants open separately because third-party sites may block embedded views or sign-in.

To play room games over Wi-Fi or a hotspot, run the SnakeCity server on a device reachable by everyone, then enter its local address in Arena's server field on each device. Create a room and share its room code; other players join that room. New rooms are private by default; the host can choose to list a room publicly on that server. There is no automatic LAN discovery, so the host must stay online and the network must allow devices to communicate. In a room, **Games with friends** includes two-player Tic-Tac-Toe and Rock Paper Scissors alongside Arena. The first two players to choose participate in a Rock Paper Scissors round; choices remain hidden until both have chosen, and the host starts the next round.

## Chromium browser mode

With the dev server running, launch system Chromium with the real Study Material
Bridge extension loaded:

`npm run chromium`

The Electron desktop shell is also available with `npm run desktop`. Electron
downloads its bundled Chromium runtime on first use; if that download is not
available in the environment, use `npm run chromium` with the installed system
Chromium instead.

Build a Linux desktop smoke package with `npm run desktop:dir`, or create
publishable AppImage and tar.gz artifacts with `npm run desktop:linux`. Tagged
GitHub releases also build Linux AppImage, Windows installer/portable, and
macOS DMG/ZIP artifacts automatically. Windows code signing and macOS
signing/notarization remain release-operator steps until their certificates are
provided. To enable signed desktop releases, configure `WINDOWS_CSC_LINK` and
`WINDOWS_CSC_KEY_PASSWORD` for Windows, or `MACOS_CSC_LINK`,
`MACOS_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and
`APPLE_TEAM_ID` for macOS, as repository secrets. Without those secrets the
workflow deliberately produces unsigned beta artifacts. The desktop package bundles the production web build and the optional
Study Material Bridge extension. On desktop, external pages use Electron's native Chromium
`webview` with extension loading; the PWA/browser fallback keeps the sandboxed
iframe and hardened proxy path.

The desktop browser's **Extensions** panel can load an unpacked Manifest V2 or V3
extension folder, or import a ZIP/CRX2/CRX3 package, through the native Chromium session.
Imported packages are checked for a valid manifest, path traversal, symlinks,
file-count, archive-size, and expansion-size limits before they are loaded.
Installed extensions are remembered in the desktop user's profile and loaded on
later launches. Only load extensions from sources you trust; the app does not
claim to vet third-party extension publishers. Before loading an external
extension, SnakeCity shows its declared site access and required/optional API
permissions and asks for confirmation. CRX signatures are not independently
verified for local packages, so only import files from sources you trust.
Native desktop builds also accept a Chrome Web Store **detail URL**; the
downloader only follows HTTPS redirects through Google's extension download
hosts, checks that the loaded extension ID matches the listing, and applies the
same CRX and manifest safety checks. Chrome Web Store account/purchase flows are
not supported.

## Android debug build

The Capacitor Android project is checked in with its Gradle wrapper. Build the
debug APK with `npm run android:debug`; the output is written to
`android/app/build/outputs/apk/debug/app-debug.apk`. A signed release AAB still
requires your Android keystore and Play Console configuration.

Validate the release variant with `npm run android:bundle`; it produces an
unsigned bundle at `android/app/build/outputs/bundle/release/app-release.aab`.
Sign that bundle with the operator-owned keystore before distributing it.

For repeatable signing in GitHub Actions, run the manual **SnakeCity Android
release** workflow after adding `ANDROID_KEYSTORE_BASE64`,
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD` as
repository secrets. The workflow uploads the signed AAB as an artifact and never
commits the keystore. To attach it to an existing GitHub release, provide that
release tag in the workflow's optional `release_tag` input; the workflow also
uploads `SHA256SUMS-android-signed.txt` beside the AAB.
