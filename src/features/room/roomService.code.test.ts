import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  pickCardIds: vi.fn(),
  createAliasRoom: vi.fn(),
  joinAliasRoom: vi.fn(),
  leaveAliasRoom: vi.fn(),
  assignAliasRoomTeam: vi.fn(),
  setAliasRoomDeckFilter: vi.fn(),
}));

vi.mock('@/shared/lib/supabase', () => ({
  supabase: { from: mocks.from },
}));
vi.mock('@/features/game/cardRandomizer', () => ({
  pickCardIds: mocks.pickCardIds,
}));
vi.mock('@/shared/lib/analytics', () => ({ trackEvent: vi.fn() }));
vi.mock('@/shared/lib/telegram', () => ({ getRawInitData: () => 'signed-init-data' }));
vi.mock('@/features/room/roomLifecycle', () => ({
  createAliasRoom: (...args: unknown[]) => mocks.createAliasRoom(...args),
  joinAliasRoom: (...args: unknown[]) => mocks.joinAliasRoom(...args),
  leaveAliasRoom: (...args: unknown[]) => mocks.leaveAliasRoom(...args),
  assignAliasRoomTeam: (...args: unknown[]) => mocks.assignAliasRoomTeam(...args),
  setAliasRoomDeckFilter: (...args: unknown[]) => mocks.setAliasRoomDeckFilter(...args),
}));

import { createRoom, joinRoom, leaveRoom, assignTeam, setRoomDeckFilter } from './roomService';
import type { DeckFilter } from '@/shared/types/deck';
import type { CardCategory, RoomSettings } from '@/shared/types/database';

const validRoom = {
  id: 'room-123',
  code: 'AB12CD',
  mode: 'team',
  status: 'waiting',
  host_id: 100,
  settings: { categories: null, cards_per_round: 5, total_rounds: 3, round_seconds: 60 },
};

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
});

describe('authenticated Rust lobby mutation contract', () => {
  it('refuses to join with a malformed code before making a server request', async () => {
    await expect(joinRoom('A')).rejects.toThrow('INVALID_ROOM_CODE');
    expect(mocks.joinAliasRoom).not.toHaveBeenCalled();
  });

  it('normalizes the full invitation code and sends only the code plus signed initData', async () => {
    mocks.joinAliasRoom.mockResolvedValue(validRoom);

    const room = await joinRoom('ab12cd');

    expect(room.code).toBe('AB12CD');
    expect(mocks.joinAliasRoom).toHaveBeenCalledWith('AB12CD', 'signed-init-data');
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('validates the room code returned by the Rust create endpoint', async () => {
    mocks.createAliasRoom.mockResolvedValue({ ...validRoom, code: 'A' });
    await expect(createRoom()).rejects.toThrow('INVALID_ROOM_CODE_RETURNED');
  });

  it('creates a team room through Rust without sending a client-supplied host ID', async () => {
    mocks.createAliasRoom.mockResolvedValue(validRoom);
    const settings: Partial<RoomSettings> = {
      categories: ['coach'] as CardCategory[],
      deck: { categories: ['coach'] as CardCategory[], card_ids: ['c1', 'c2'] },
    };

    const room = await createRoom(settings);

    expect(room.code).toBe('AB12CD');
    expect(mocks.createAliasRoom).toHaveBeenCalledWith(
      expect.objectContaining({ ...settings, cards_per_round: 5, total_rounds: 3, round_seconds: 60 }),
      'team',
      'signed-init-data',
    );
    expect(JSON.stringify(mocks.createAliasRoom.mock.calls)).not.toContain('host_id');
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('preserves selected AI card IDs and sizes a 1v1 round to that deck', async () => {
    mocks.createAliasRoom.mockResolvedValue({ ...validRoom, mode: '1v1' });
    const deck: DeckFilter = {
      categories: ['stadium'],
      card_ids: ['stadium-1', 'stadium-2', 'stadium-3'],
    };

    await createRoom({ total_rounds: 5, categories: ['stadium'], deck }, '1v1');

    expect(mocks.createAliasRoom).toHaveBeenCalledWith(
      expect.objectContaining({
        categories: ['stadium'],
        deck,
        total_rounds: 5,
        cards_per_round: 3,
      }),
      '1v1',
      'signed-init-data',
    );
  });

  it('caps a 1v1 deck at 100 cards', async () => {
    mocks.createAliasRoom.mockResolvedValue({ ...validRoom, mode: '1v1' });
    const deck: DeckFilter = {
      categories: ['player'],
      card_ids: Array.from({ length: 120 }, (_, index) => `player-${index}`),
    };

    await createRoom({ categories: ['player'], deck }, '1v1');

    expect(mocks.createAliasRoom).toHaveBeenCalledWith(
      expect.objectContaining({ cards_per_round: 100 }),
      '1v1',
      'signed-init-data',
    );
  });

  it('sends leave through Rust and performs no browser-side deletes', async () => {
    await leaveRoom('room-123');

    expect(mocks.leaveAliasRoom).toHaveBeenCalledWith('room-123', 'signed-init-data');
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('assigns only the caller-owned membership through Rust', async () => {
    await assignTeam('room-player-1', 'team-2');

    expect(mocks.assignAliasRoomTeam).toHaveBeenCalledWith(
      'room-player-1',
      'team-2',
      'signed-init-data',
    );
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('persists deck changes through the authenticated Rust route', async () => {
    const settings = { categories: ['player'], deck: { categories: ['player'] } };
    mocks.setAliasRoomDeckFilter.mockResolvedValue(settings);

    await expect(
      setRoomDeckFilter('room-123', { categories: ['player'], lang: 'ru' }),
    ).resolves.toEqual(settings);

    expect(mocks.setAliasRoomDeckFilter).toHaveBeenCalledWith(
      'room-123',
      { categories: ['player'] },
      'signed-init-data',
    );
    expect(mocks.from).not.toHaveBeenCalled();
  });
});
