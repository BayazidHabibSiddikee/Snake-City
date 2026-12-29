# Calm games and study tools

The games hub now focuses on friends, private codes, and one selected game.
Ranked matchmaking, map and faction choices, game settings, connection
configuration, room chat and shared cards are still accessible without
competing with the main actions. The selected game remains local to each
player's UI; the server remains authoritative for room/game state.
3D rendering is delayed until a battle begins, so casual room games do
not depend on a WebGL context. Returning to the lobby hides the retained
canvas and stops drawing; exiting the arena disposes it.

Document reading now shows one file header and separate Ask AI and Export
disclosures. Practice uses local text extraction and rule-based study
material, not a claim of a trained OCR model or generative AI. Room study
sharing requires explicit connection and deck push instead of automatically
joining and uploading when the study screen opens.

## Verification
- `npm run lint`; `npm test` (308 passed); `npm run build`.
- Run the production Node server on localhost port 4197 and a clean Chromium
  remote debugging instance port 9228. `node scripts/verify-calm-games.mjs`
  uses two real independent browser tabs, one emulated 390px phone. It tests
  private create/join, actual server-backed Tic-Tac-Toe and RPS, chat draft and
  focus preservation, no WebGL canvas, and leave/re-enter recovery. First run
  with `--disable-gpu --disable-webgl`; second with
  `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader` and
  `SNAKE_EXPECT_WEBGL=1` to confirm lazy 3D practice and return to lobby.
- `node scripts/verify-calm-study.mjs` also opens an original Markdown file
  and confirms document AI/export disclosure and offline study sharing
  before any explicit connection.
- All browser checks used local fixtures; external network resolution was
  disabled. No device GPU performance, remote Wi-Fi, or authenticated cloud
  ranking claim. No deployment or paid service changes.
