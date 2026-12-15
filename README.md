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

## Chromium browser mode

With the dev server running, launch system Chromium with the real Study Material
Bridge extension loaded:

`npm run chromium`

The Electron desktop shell is also available with `npm run desktop`. Electron
downloads its bundled Chromium runtime on first use; if that download is not
available in the environment, use `npm run chromium` with the installed system
Chromium instead.
