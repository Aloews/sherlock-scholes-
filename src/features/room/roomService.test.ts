import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// A room ending is four writes that must not be four requests: the whole point
// of end_round() is that the client stops sequencing them. These tests pin the
// client half of that contract — what it asks for, and what it must NOT do
// once the server has answered.

const rpc = vi.fn();
const from = vi.fn();
const lifecycle = vi.hoisted(() => ({
  startAliasGame: vi.fn(),
  activateAliasRound: vi.fn(),
  decideAliasCard: vi.fn(),
  endAliasRound: vi.fn(),
}));

const lobby = vi.hoisted(() => ({
  createAliasRoom: vi.fn(),
  joinAliasRoom: vi.fn(),
  leaveAliasRoom: vi.fn(),
  assignAliasRoomTeam: vi.fn(),
  setAliasRoomDeckFilter: vi.fn(),
  reconcileAliasFinishedRoom: vi.fn(),
}));

vi.mock('@/shared/lib/supabase', () => ({
  supabase: {
    rpc: (...args: unknown[]) => rpc(...args),
    from: (...args: unknown[]) => from(...args),
  },
}));
vi.mock('@/shared/lib/analytics', () => ({ trackEvent: vi.fn() }));
vi.mock('@/features/room/roundPlan', () => ({
  startAliasGame: (...args: unknown[]) => lifecycle.startAliasGame(...args),
}));
vi.mock('@/features/game/roundLifecycle', () => ({
  activateAliasRound: (...args: unknown[]) => lifecycle.activateAliasRound(...args),
  decideAliasCard: (...args: unknown[]) => lifecycle.decideAliasCard(...args),
  endAliasRound: (...args: unknown[]) => lifecycle.endAliasRound(...args),
}));
vi.mock('@/features/room/roomLifecycle', () => ({
  createAliasRoom: (...args: unknown[]) => lobby.createAliasRoom(...args),
  joinAliasRoom: (...args: unknown[]) => lobby.joinAliasRoom(...args),
  leaveAliasRoom: (...args: unknown[]) => lobby.leaveAliasRoom(...args),
  assignAliasRoomTeam: (...args: unknown[]) => lobby.assignAliasRoomTeam(...args),
  setAliasRoomDeckFilter: (...args: unknown[]) => lobby.setAliasRoomDeckFilter(...args),
  reconcileAliasFinishedRoom: (...args: unknown[]) => lobby.reconcileAliasFinishedRoom(...args),
}));
vi.mock('@/shared/lib/telegram', () => ({
  getRawInitData: () => 'signed-init-data',
}));

// Every PostgREST builder call returns the builder; awaiting it yields the
// canned result. Enough to observe which tables were touched with what.
function builder(result: unknown = { data: [{ id: 'room-1' }], error: null }) {
  const calls: { method: string; args: unknown[] }[] = [];
  const proxy: Record<string | symbol, unknown> = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') {
        return (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve);
      }
      if (prop === '__calls') return calls;
      return (...args: unknown[]) => { calls.push({ method: String(prop), args }); return proxy; };
    },
  }) as Record<string | symbol, unknown>;
  return proxy;
}

const room = {
  id: 'room-1',
  mode: 'team',
  settings: { cards_per_round: 5, categories: null },
} as unknown as import('@/shared/types/database').Room;

let roomService: typeof import('./roomService');

beforeEach(async () => {
  vi.resetModules();
  rpc.mockReset();
  from.mockReset();
  lifecycle.startAliasGame.mockReset();
  lifecycle.activateAliasRound.mockReset().mockResolvedValue({ outcome: 'activated', card_count: 5 });
  lifecycle.decideAliasCard.mockReset();
  lifecycle.endAliasRound.mockReset();
  for (const mock of Object.values(lobby)) mock.mockReset();
  from.mockImplementation(() => builder());
  vi.useFakeTimers();
  roomService = await import('./roomService');
});

afterEach(() => { vi.useRealTimers(); });

describe('endRound', () => {
  it('asks the Rust API, and asks it only once', async () => {
    lifecycle.endAliasRound.mockResolvedValue({ outcome: 'already_ended', next_round_id: null });

    const outcome = await roomService.endRound('round-1', room);

    expect(outcome).toBe('already_ended');
    expect(lifecycle.endAliasRound).toHaveBeenCalledTimes(1);
    expect(lifecycle.endAliasRound).toHaveBeenCalledWith('round-1', 'signed-init-data');
    expect(from).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('leaves scoring and statistics to the Rust transaction when the game ends', async () => {
    lifecycle.endAliasRound.mockResolvedValue({ outcome: 'game_end', next_round_id: null });

    const outcome = await roomService.endRound('round-1', room);

    expect(outcome).toBe('game_end');
    expect(from).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('activates the round returned by Rust, after the summary pause', async () => {
    lifecycle.endAliasRound.mockResolvedValue({ outcome: 'next_round', next_round_id: 'round-2' });

    const pending = roomService.endRound('round-1', room);

    await vi.advanceTimersByTimeAsync(roomService.SUMMARY_PAUSE_MS - 1);
    expect(lifecycle.activateAliasRound).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2);
    await pending;

    expect(lifecycle.activateAliasRound).toHaveBeenCalledWith('round-2', 'signed-init-data');
    expect(from).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('does not silently fall back to browser-side writes when the Rust API fails', async () => {
    lifecycle.endAliasRound.mockRejectedValue(new Error('RUST_API_UNAVAILABLE'));

    await expect(roomService.endRound('round-1', room)).rejects.toThrow('RUST_API_UNAVAILABLE');

    expect(from).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('startGame', () => {
  it('creates and activates the first round through the Rust API', async () => {
    lifecycle.startAliasGame.mockResolvedValue('round-1');

    await roomService.startGame(room, []);

    expect(lifecycle.startAliasGame).toHaveBeenCalledWith('room-1', 'signed-init-data');
    expect(lifecycle.activateAliasRound).toHaveBeenCalledWith('round-1', 'signed-init-data');
    expect(from).not.toHaveBeenCalled();
  });
});

describe('markCard', () => {
  it('records the explainer decision through the Rust API', async () => {
    await roomService.markCard('round-card-1', 'correct');

    expect(lifecycle.decideAliasCard).toHaveBeenCalledWith('round-card-1', 'correct', 'signed-init-data');
    expect(from).not.toHaveBeenCalled();
  });
});

// ─── The room's deck ────────────────────────────────────────────────
//
// The deal used to pass `{ categories }` and nothing else, so every dimension
// the picker offers — leagues, squads, a fame floor — stopped at the training
// screen. These pin the seam: what the room stores is what the round deals.

describe('activateRound', () => {
  it('delegates dealing of the persisted host deck to the Rust API', async () => {
    const roomWithDeck = {
      ...room,
      settings: { ...room.settings, deck: { categories: ['player'], leagues: ['La Liga'], fame_min: 90 } },
    } as unknown as import('@/shared/types/database').Room;

    await roomService.activateRound('round-1', roomWithDeck);

    // Deck selection stays in the server transaction: only the round identity
    // and signed Telegram initData cross the browser/server boundary.
    expect(lifecycle.activateAliasRound).toHaveBeenCalledWith('round-1', 'signed-init-data');
    expect(from).not.toHaveBeenCalled();
  });

  it('uses the same server path for rooms created before deck filters existed', async () => {
    await roomService.activateRound('round-1', room);
    expect(lifecycle.activateAliasRound).toHaveBeenCalledWith('round-1', 'signed-init-data');
  });
});

describe('authenticated Rust lobby writes', () => {
  it('reconciles a stalled final room through Rust, not browser-side SQL', async () => {
    await roomService.reconcileFinishedRoom('room-1');

    expect(lobby.reconcileAliasFinishedRoom).toHaveBeenCalledWith(
      'room-1',
      'signed-init-data',
    );
    expect(from).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('persists deck changes through the Telegram-authenticated Rust route', async () => {
    const settings = { categories: ['player'], deck: { categories: ['player'] } };
    lobby.setAliasRoomDeckFilter.mockResolvedValue(settings);

    await expect(
      roomService.setRoomDeckFilter('room-1', { categories: ['player'], lang: 'ru' }),
    ).resolves.toEqual(settings);

    expect(lobby.setAliasRoomDeckFilter).toHaveBeenCalledWith(
      'room-1',
      { categories: ['player'] },
      'signed-init-data',
    );
    expect(from).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('does not hide a rejected host deck update', async () => {
    lobby.setAliasRoomDeckFilter.mockRejectedValue(new Error('only the host'));
    await expect(roomService.setRoomDeckFilter('room-1', {})).rejects.toThrow('only the host');
    expect(from).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('routes membership departure and team assignment through the authenticated API', async () => {
    await roomService.leaveRoom('room-1');
    await roomService.assignTeam('membership-1', 'team-2');

    expect(lobby.leaveAliasRoom).toHaveBeenCalledWith('room-1', 'signed-init-data');
    expect(lobby.assignAliasRoomTeam).toHaveBeenCalledWith(
      'membership-1',
      'team-2',
      'signed-init-data',
    );
    expect(from).not.toHaveBeenCalled();
  });
});
