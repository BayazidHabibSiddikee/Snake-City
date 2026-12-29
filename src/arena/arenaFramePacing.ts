// Keep simulation and network updates independent from the graphics frame rate.
export const ARENA_SIM_STEP_MS = 40;
export const ARENA_INPUT_INTERVAL_MS = 100; // <=100 packets per 10s; server allows 180.
export const ARENA_INPUT_STALE_MS = 600;
export const ARENA_MAX_CATCHUP_MS = 240;

export function advanceArenaClock(remainderMs: number, elapsedMs: number) {
  const total = Math.min(ARENA_MAX_CATCHUP_MS, Math.max(0, remainderMs) + Math.max(0, elapsedMs));
  const steps = Math.floor((total + 1e-7) / ARENA_SIM_STEP_MS);
  return {steps, remainderMs: Math.max(0, total - steps * ARENA_SIM_STEP_MS)};
}

export function arenaInputDue(nowMs: number, lastSentMs: number): boolean {
  return nowMs - lastSentMs >= ARENA_INPUT_INTERVAL_MS;
}
