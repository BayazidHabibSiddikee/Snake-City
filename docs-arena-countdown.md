# Arena timing and start reliability

## Reproduced production defect

The existing 25 Hz server timer advanced the 2.6-second countdown by a fixed 40 ms on every callback. Scheduling stalls or a busy event loop therefore stretched the countdown even when the nominal start time had passed. A controlled real two-client WebSocket regression stalled the local event loop for 2.8 seconds after the first countdown snapshot; on the unchanged server, no fighting snapshot arrived within another 1.5 seconds. This establishes one concrete cause of earlier intermittent timeout symptoms, not proof every previous failure had the same cause.

## Correction

- Each match receives a private `performance.now()` deadline at creation, keyed by the match object. The server calculates remaining countdown time from the monotonic clock, independent of wall-clock adjustment.
- Only countdown timing uses this elapsed clock. Server combat simulation remains fixed at 40 ms per update, and local practice retains its existing countdown clock. Neither a long stall nor a countdown transition performs combat catchup.
- Pre-fight input is discarded. Duplicate start or rematch requests cannot restart a countdown or live round. A finished match can still receive a fresh rematch and deadline.
- The test message receiver now retains unmatched messages and removes timed-out waiters, so message order is not silently lost during testing.

## Verification

`node --test tests/arena-multiplayer.test.ts` passed all 12 checks, including normal 8-player matchmaking, rejection of a ninth player, server-authoritative attack replication, a real 2.8-second countdown stall, no pre-start movement/cast, duplicate start rejection, rematch after a finished match, independent local countdown, and the current room games. The controlled regression failed on the unchanged source before the correction.

No remote service, live deployment, payment or physical-network test was involved. Rendering and spatial-browser behavior are unchanged. Real device/Wi-Fi play, load testing, free hosting constraints and public proxy abuse controls remain separate production checks.

Final verification: TypeScript check and Vite production build passed; two consecutive ordinary full-suite runs each passed all 295 tests, with the 8-player test taking 3.13 s and 3.38 s respectively. The controlled-stall regression also passed in both. Local production `/api/readyz`, `/api/healthz` and browser shell HTTP checks passed.
