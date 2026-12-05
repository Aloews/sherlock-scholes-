import type { GameMode, Room, RoomSettings } from '@/shared/types/database';
import type { DeckFilter } from '@/shared/types/deck';

type AliasApiError = { error?: unknown };

async function postAliasRoom<T>(
  path: string,
  initData: string | null,
  body?: unknown,
): Promise<T> {
  if (!initData) throw new Error('TELEGRAM_AUTH_REQUIRED');
  const response = await fetch(path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-tg-init-data': initData,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => null) as AliasApiError | null;
    const code = typeof payload?.error === 'string' ? payload.error : 'ALIAS_ROOM_ACTION_FAILED';
    throw new Error(code);
  }

  return response.json() as Promise<T>;
}

function requireRoom(value: unknown): Room {
  if (!value || typeof value !== 'object') throw new Error('INVALID_ALIAS_ROOM_RESPONSE');
  const room = value as Record<string, unknown>;
  if (
    typeof room.id !== 'string'
    || typeof room.code !== 'string'
    || !/^[A-Z0-9]{6}$/.test(room.code.trim())
    || typeof room.host_id !== 'number'
    || !Number.isSafeInteger(room.host_id)
    || (room.mode !== 'team' && room.mode !== '1v1')
    || typeof room.status !== 'string'
    || !room.settings
    || typeof room.settings !== 'object'
    || Array.isArray(room.settings)
  ) {
    throw new Error('INVALID_ALIAS_ROOM_RESPONSE');
  }
  return value as Room;
}

/** Create a lobby with the Telegram identity verified by the Rust API. */
export async function createAliasRoom(
  settings: Partial<RoomSettings>,
  mode: GameMode,
  initData: string | null,
): Promise<Room> {
  const value = await postAliasRoom<unknown>(
    '/api/v1/alias/rooms',
    initData,
    { mode, settings },
  );
  return requireRoom(value);
}

/** Join by invitation code; the server derives player_id from verified initData. */
export async function joinAliasRoom(code: string, initData: string | null): Promise<Room> {
  const value = await postAliasRoom<unknown>(
    '/api/v1/alias/rooms/join',
    initData,
    { code },
  );
  return requireRoom(value);
}

/** Remove the authenticated Telegram identity from a lobby. */
export async function leaveAliasRoom(roomId: string, initData: string | null): Promise<void> {
  await postAliasRoom<boolean>(
    `/api/v1/alias/rooms/${encodeURIComponent(roomId)}/leave`,
    initData,
  );
}

/** Change only the caller's own lobby membership; the server validates the team. */
export async function assignAliasRoomTeam(
  roomPlayerId: string,
  teamId: string,
  initData: string | null,
): Promise<void> {
  await postAliasRoom<boolean>(
    `/api/v1/alias/room-players/${encodeURIComponent(roomPlayerId)}/team`,
    initData,
    { team_id: teamId },
  );
}

/** Persist the host's deck selection without exposing rooms UPDATE to the client. */
export async function setAliasRoomDeckFilter(
  roomId: string,
  filter: DeckFilter,
  initData: string | null,
): Promise<RoomSettings> {
  return postAliasRoom<RoomSettings>(
    `/api/v1/alias/rooms/${encodeURIComponent(roomId)}/deck-filter`,
    initData,
    { filter },
  );
}

/**
 * Close a playing room only when every round is complete. This is a recovery
 * path for a client that survived a lost finalization response; the Rust API
 * rechecks membership and round state inside one PostgreSQL transaction.
 */
export async function reconcileAliasFinishedRoom(
  roomId: string,
  initData: string | null,
): Promise<void> {
  const result = await postAliasRoom<unknown>(
    `/api/v1/alias/rooms/${encodeURIComponent(roomId)}/reconcile-finished`,
    initData,
  );
  if (result !== true) throw new Error('INVALID_ALIAS_ROOM_RECONCILE_RESPONSE');
}
