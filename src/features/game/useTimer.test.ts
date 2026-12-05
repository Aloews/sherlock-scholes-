// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useTimer } from './useTimer';
import type { Round } from '@/shared/types/database';

// The timer derives remaining time from the server started_at so every client
// agrees — no local countdown state to drift. We freeze time and drive fake
// timers to assert the derivations and the single onExpire.

const round = (over: Partial<Round> = {}): Round =>
  ({
    id: 'r1',
    status: 'active',
    started_at: new Date('2026-01-01T00:00:00Z').toISOString(),
    time_seconds: 60,
    ...over,
  }) as unknown as Round;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('useTimer', () => {
  it('starts at full time and counts down with elapsed wall-clock', () => {
    const { result } = renderHook(() => useTimer(round()));
    expect(result.current.remaining).toBe(60);
    act(() => {
      vi.advanceTimersByTime(10_000); // 10s elapsed
    });
    expect(result.current.remaining).toBe(50);
    expect(result.current.pct).toBeCloseTo(50 / 60, 5);
  });

  it('flags warning (≤10s) and danger (≤5s) windows', () => {
    const { result } = renderHook(() => useTimer(round()));
    act(() => vi.advanceTimersByTime(52_000)); // 8s left
    expect(result.current.isWarning).toBe(true);
    expect(result.current.isDanger).toBe(false);
    act(() => vi.advanceTimersByTime(4_000)); // 4s left
    expect(result.current.isDanger).toBe(true);
  });

  it('clamps at zero, sets isExpired, and calls onExpire exactly once', () => {
    const onExpire = vi.fn();
    const { result } = renderHook(() => useTimer(round(), { onExpire }));
    act(() => vi.advanceTimersByTime(65_000)); // past the end
    expect(result.current.remaining).toBe(0);
    expect(result.current.isExpired).toBe(true);
    expect(result.current.isWarning).toBe(false); // not warning once expired
    act(() => vi.advanceTimersByTime(5_000)); // keep ticking past zero
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it('resumes a stale pause after two minutes and expires without reconnect', () => {
    const onExpire = vi.fn();
    const held = round({
      paused_at: new Date('2026-01-01T00:00:10Z').toISOString(),
      paused_ms: 0,
    });
    const { result } = renderHook(() => useTimer(held, { onExpire }));

    act(() => vi.advanceTimersByTime(40_000));
    expect(result.current.paused).toBe(true);
    expect(result.current.remaining).toBe(50);
    expect(onExpire).not.toHaveBeenCalled();

    // 10s into the round + the full 120s shared pause allowance.
    act(() => vi.advanceTimersByTime(90_000));
    expect(result.current.paused).toBe(false);
    expect(result.current.remaining).toBe(50);
    expect(onExpire).not.toHaveBeenCalled();

    // The timer now runs from the capped deadline, although paused_at is stale.
    act(() => vi.advanceTimersByTime(50_000));
    expect(result.current.remaining).toBe(0);
    expect(result.current.isExpired).toBe(true);
    expect(onExpire).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(5_000));
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it('does not mark a zero-second round expired until a held pause allowance ends', () => {
    const onExpire = vi.fn();
    const heldAtDeadline = round({
      paused_at: new Date('2026-01-01T00:01:00Z').toISOString(),
      paused_ms: 0,
    });
    const { result } = renderHook(() => useTimer(heldAtDeadline, { onExpire }));

    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current.remaining).toBe(0);
    expect(result.current.paused).toBe(true);
    expect(result.current.isExpired).toBe(false);
    expect(onExpire).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(120_000));
    expect(result.current.paused).toBe(false);
    expect(result.current.isExpired).toBe(true);
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it('does not run for a non-active round (shows full time)', () => {
    const onExpire = vi.fn();
    const { result } = renderHook(() => useTimer(round({ status: 'pending' }), { onExpire }));
    act(() => vi.advanceTimersByTime(120_000));
    expect(result.current.remaining).toBe(60);
    expect(onExpire).not.toHaveBeenCalled();
  });

  it('is zero-safe for a null round', () => {
    const { result } = renderHook(() => useTimer(null));
    expect(result.current.remaining).toBe(0);
    expect(result.current.pct).toBe(0);
    expect(result.current.isExpired).toBe(true);
  });

  it('clears its interval on unmount (no leak)', () => {
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    const { unmount } = renderHook(() => useTimer(round()));
    unmount();
    expect(clearSpy).toHaveBeenCalled();
  });
});
