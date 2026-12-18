# SnakeCity Public Beta 0.2.0

This release is the first public-beta readiness milestone for the SnakeCity suite:

- Serpent Peaks solo game with offline-capable progression
- Battle Arena multiplayer rooms with server-authoritative combat and ranked ELO updates
- Study Center with PDF/document tools, AI handoff bridges, and focused Study Mode
- SnakeCity Browser workspace with privacy shield, media controls, local vault, extensions, and offline cache
- Node 24 production server, Docker image, Compose health check, and CI verification
- `/api/healthz` liveness endpoint for deployment monitoring
- Capacitor Android project with a reproducible debug APK build
- CI-verified unsigned Android release AAB build path for operator signing
- Manual GitHub Actions workflow for secret-backed signed Android AAB builds
- Electron desktop shell with Linux AppImage/tar.gz packaging scripts and
  tagged-release Windows/macOS packaging workflows
- Native Chromium webview path for desktop external pages, with sandboxed proxy fallback for PWA
- Bounded spreadsheet parsing with a 25 MB input and 100,000-row safety ceiling

## Required deployment configuration

Set `ARENA_ALLOWED_ORIGINS` to exact HTTPS origins and keep `ARENA_REQUIRE_ORIGIN=true`. Set `TRUST_PROXY_HOPS` only when the number of reverse proxies is known. Configure `GEMINI_API_KEY` server-side if AI taunts/compliments are enabled, and configure `VITE_SUPPORTER_CHECKOUT_URL` at build time only after a hosted payment provider has been reviewed.

After a tagged release finishes, verify that the public release has every
platform and extension download plus a complete checksum manifest:

```bash
npm run verify:release -- \
  --tag v0.2.0-beta.33 \
  --repo BayazidHabibSiddikee/Snake-City
```

The command uses the GitHub CLI, downloads only `SHA256SUMS.txt` into a
temporary directory, and fails if any Android, desktop, or extension asset is
missing or omitted from the checksum manifest.

## Known launch requirements

Use HTTPS/WSS, review `PRIVACY.md` and `TERMS.md` for the deploying legal entity, configure backups and moderation, and test the Android package on physical devices before broad distribution. A signed Android AAB still requires an operator keystore. Windows and macOS desktop artifacts are unsigned until the operator supplies platform certificates and notarization credentials. Spreadsheet conversion currently uses the upstream `xlsx` package; treat untrusted spreadsheet files as potentially unsafe and review the remaining `npm audit` advisory before enabling public uploads.
