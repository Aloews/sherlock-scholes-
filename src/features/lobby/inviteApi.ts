// Alias room invitations over the authenticated shared Rust API.
// The Rust middleware verifies Telegram initData; the SQL transaction then
// preserves the existing SECURITY DEFINER RPC contract under fd_runtime.

import { failed, ok, type LoadState } from '@/shared/lib/loadState';

/** An invitation waiting for the viewer. */
export interface PendingInvite {
  room_id: string;
  code: string;
  from_id: number;
  first_name: string;
  last_name: string | null;
  avatar_url: string | null;
  players: number;
  created_at: string;
}

/** A fan from one of the viewer's clubs who is currently online. */
export interface ClubFan {
  club_key: string;
  club: string;
  player_id: number;
  first_name: string;
  last_name: string | null;
  avatar_url: string | null;
}

type ApiErrorPayload = { error?: unknown };

async function postInviteApi<T>(
  path: string,
  initData: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(path, {
    method: 'POST',
    headers: {
      'x-tg-init-data': initData,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = payload && typeof payload === 'object'
      ? (payload as ApiErrorPayload).error
      : null;
    throw new Error(
      typeof error === 'string' ? error : `ALIAS_INVITE_HTTP_${response.status}`,
    );
  }
  return payload as T;
}

function errorCode(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : 'ALIAS_INVITE_REQUEST_FAILED';
}

/** No Telegram identity means there cannot be a private invite inbox. */
export async function fetchPendingInvites(
  initData: string,
): Promise<LoadState<PendingInvite[]>> {
  if (!initData) return ok([]);
  try {
    const invites = await postInviteApi<PendingInvite[]>(
      '/api/v1/alias/invites/pending',
      initData,
    );
    if (!Array.isArray(invites)) return failed('INVALID_PENDING_INVITES_RESPONSE');
    return ok(invites);
  } catch (error) {
    console.error('[invites] pending list failed:', error);
    return failed(errorCode(error));
  }
}

/** False is a valid business refusal (not a transport success). */
export async function inviteToRoom(
  initData: string,
  roomId: string,
  toId: number,
): Promise<boolean> {
  if (!initData || !roomId || !Number.isSafeInteger(toId) || toId <= 0) return false;
  try {
    return await postInviteApi<boolean>(
      `/api/v1/alias/rooms/${encodeURIComponent(roomId)}/invites`,
      initData,
      { to_id: toId },
    ) === true;
  } catch (error) {
    console.error('[invites] invite failed:', error);
    return false;
  }
}

export async function declineInvite(initData: string, roomId: string): Promise<boolean> {
  if (!initData || !roomId) return false;
  try {
    return await postInviteApi<boolean>(
      `/api/v1/alias/rooms/${encodeURIComponent(roomId)}/invites/decline`,
      initData,
    ) === true;
  } catch (error) {
    console.error('[invites] decline failed:', error);
    return false;
  }
}

/** Empty without Telegram or without online members of the viewer's clubs. */
export async function fetchClubFansToInvite(
  initData: string,
  roomId: string,
): Promise<LoadState<ClubFan[]>> {
  if (!initData) return ok([]);
  if (!roomId) return failed('INVALID_ROOM_ID');
  try {
    const fans = await postInviteApi<ClubFan[]>(
      `/api/v1/alias/rooms/${encodeURIComponent(roomId)}/club-fans`,
      initData,
      { limit: 20 },
    );
    if (!Array.isArray(fans)) return failed('INVALID_CLUB_FANS_RESPONSE');
    return ok(fans);
  } catch (error) {
    console.error('[invites] club fan list failed:', error);
    return failed(errorCode(error));
  }
}
