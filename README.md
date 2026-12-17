# Serpent Peaks (Snake-City)

A 3D WebGL mountain-climbing serpent-to-human cultivation game built with TypeScript, Three.js, D3, and procedural Web Audio.

## Run Locally

**Prerequisites:** Node.js (v22+)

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

`VITE_SUPPORTER_CHECKOUT_URL` accepts a hosted HTTPS checkout URL from Stripe,
Paddle, PayPal, or another provider. The app intentionally does not pretend that
payments are live until you configure that provider and its webhook/refund policy.

Before public launch, replace `PRIVACY.md` and `TERMS.md` with reviewed legal
documents and configure moderation, backups, domain/TLS, and a production room
server for multiplayer.

## Chromium browser mode

With the dev server running, launch system Chromium with the real Study Material
Bridge extension loaded:

`npm run chromium`

The Electron desktop shell is also available with `npm run desktop`. Electron
downloads its bundled Chromium runtime on first use; if that download is not
available in the environment, use `npm run chromium` with the installed system
Chromium instead.
