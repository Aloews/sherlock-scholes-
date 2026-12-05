/**
 * Where the round's deadline actually is, once pauses are counted.
 *
 * The browser clock mirrors sherlock-core::RoundClock: accumulated and active
 * pauses share one hard two-minute allowance. If the explainer never
 * reconnects, every client resumes its countdown after the remaining
 * allowance expires; a stale paused_at must never freeze a game forever.
 */

export const MAX_ROUND_PAUSE_MS = 120_000;

export interface RoundClock {
  /** When the round's clock started, from the server. */
  startedAt: string | null;
  /** Round length in seconds. */
  seconds: number;
  /** Milliseconds already spent paused and folded in. */
  pausedMs: number;
  /** When the current pause began, or null when running. */
  pausedAt: string | null;
}

function accumulatedPauseMs(clock: RoundClock): number {
  return Math.min(MAX_ROUND_PAUSE_MS, Math.max(0, clock.pausedMs));
}

function activePauseMs(clock: RoundClock, now: number): number {
  if (!clock.pausedAt) return 0;
  const allowance = Math.max(0, MAX_ROUND_PAUSE_MS - accumulatedPauseMs(clock));
  if (allowance === 0) return 0;
  const pausedAt = new Date(clock.pausedAt).getTime();
  if (!Number.isFinite(pausedAt)) return 0;
  return Math.min(allowance, Math.max(0, now - pausedAt));
}

/** Milliseconds of the round that have actually been played by `now`. */
export function elapsedMs(clock: RoundClock, now: number): number {
  if (!clock.startedAt) return 0;
  const startedAt = new Date(clock.startedAt).getTime();
  if (!Number.isFinite(startedAt)) return 0;
  const since = now - startedAt;
  const elapsed = since - accumulatedPauseMs(clock) - activePauseMs(clock, now);
  return Math.max(0, elapsed);
}

/** Whole seconds left, floored at zero. */
export function remainingSeconds(clock: RoundClock, now: number): number {
  if (!clock.startedAt) return clock.seconds;
  return Math.max(0, clock.seconds - Math.floor(elapsedMs(clock, now) / 1000));
}

/** The wall-clock moment this round runs out, including only allowed pause time. */
export function deadlineAt(clock: RoundClock, now: number): number {
  if (!clock.startedAt) return now + clock.seconds * 1000;
  const startedAt = new Date(clock.startedAt).getTime();
  if (!Number.isFinite(startedAt)) return now + clock.seconds * 1000;
  return startedAt
    + clock.seconds * 1000
    + accumulatedPauseMs(clock)
    + activePauseMs(clock, now);
}

/** Whether the server-recorded pause is still consuming the shared allowance. */
export function isPaused(clock: RoundClock, now: number): boolean {
  if (!clock.pausedAt) return false;
  const allowance = MAX_ROUND_PAUSE_MS - accumulatedPauseMs(clock);
  if (allowance <= 0) return false;
  const pausedAt = new Date(clock.pausedAt).getTime();
  if (!Number.isFinite(pausedAt)) return false;
  return Math.max(0, now - pausedAt) < allowance;
}
