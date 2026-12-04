// Pure Supabase service — no hooks, no store mutations.

import { supabase } from '@/shared/lib/supabase';
import type {
  Room, RoomSettings, GameMode, Team, RoomPlayer, RoundCard,
} from '@/shared/types/database';
import { isCardTranslationLang } from '@/shared/lib/cardName';
import { getRawInitData } from '@/shared/lib/telegram';
import { pinnableFilter } from '@/features/room/roomDeck';
import type { DeckFilter } from '@/shared/types/deck';
import {
  createAliasRoom,
  joinAliasRoom,
  leaveAliasRoom,
  assignAliasRoomTeam,
  setAliasRoomDeckFilter,
  reconcileAliasFinishedRoom,
} from '@/features/room/roomLifecycle';
import { normalizeCode } from '@/features/lobby/invite';
import { startAliasGame } from '@/features/room/roundPlan';
import { activateAliasRound, decideAliasCard, endAliasRound } from '@/features/game/roundLifecycle';

function requireRoomCode(room: Room): Room {
  const code = normalizeCode(room.code);
  if (!code) throw new Error('INVALID_ROOM_CODE_RETURNED');
  return { ...room, code };
}

// ─── Room ───────────────────────────────────────────────────

export async function createRoom(
  settings: Partial<RoomSettings> = {},
  mode: GameMode = 'team',
): Promise<Room> {
  const finalSettings: RoomSettings = mode === '1v1'
    ? {
        round_seconds: 60,
        total_rounds: 3,
        categories: null,
        ...settings,
        cards_per_round: settings.deck?.card_ids?.length
          ? Math.min(100, settings.deck.card_ids.length)
          : 100,
      }
    : {
        round_seconds: 60,
        cards_per_round: 5,
        total_rounds: 3,
        categories: null,
        ...settings,
      };

  const room = await createAliasRoom(finalSettings, mode, getRawInitData());
  return requireRoomCode(room);
}

export async function joinRoom(code: string): Promise<Room> {
  const normalizedCode = normalizeCode(code);
  if (!normalizedCode) throw new Error('INVALID_ROOM_CODE');
  const room = await joinAliasRoom(normalizedCode, getRawInitData());
  return requireRoomCode(room);
}

export async function leaveRoom(roomId: string): Promise<void> {
  await leaveAliasRoom(roomId, getRawInitData());
}

export async function fetchRoom(roomId: string): Promise<Room> {
  const { data, error } = await supabase.from('rooms').select().eq('id', roomId).single();
  if (error || !data) throw new Error('Room not found');
  return data as Room;
}

/**
 * Store the host's deck choice on the room.
 *
 * Through an RPC rather than `rooms.update`, because the row is not protected:
 * `rooms_public_update` is `USING (true)`, so any client can write any room —
 * a guest could redeal the host's game, and someone with a room code could
 * rewrite a lobby they never joined. `set_room_deck_filter` derives the caller
 * from the signed initData and refuses anyone but the host, the same shape as
 * pause_round() and claim_room_voice_provider().
 *
 * Returns the settings the server actually stored, so the caller renders what
 * is on the row and not what it hoped to put there. Everyone else in the lobby
 * learns about it through the realtime UPDATE on `rooms` they already have.
 */
export async function setRoomDeckFilter(
  roomId: string,
  filter: DeckFilter,
): Promise<RoomSettings> {
  return setAliasRoomDeckFilter(roomId, pinnableFilter(filter), getRawInitData());
}

// ─── Teams ──────────────────────────────────────────────────

export async function fetchTeams(roomId: string): Promise<Team[]> {
  const { data } = await supabase.from('teams').select().eq('room_id', roomId).order('name');
  return (data ?? []) as Team[];
}

export async function assignTeam(roomPlayerId: string, teamId: string): Promise<void> {
  await assignAliasRoomTeam(roomPlayerId, teamId, getRawInitData());
}

export async function fetchRoomPlayers(roomId: string): Promise<RoomPlayer[]> {
  const { data } = await supabase
    .from('room_players')
    .select('*, player:players(*)')
    .eq('room_id', roomId)
    .order('joined_at');
  return (data ?? []) as RoomPlayer[];
}

// ─── Game Start ──────────────────────────────────────────────

export async function startGame(room: Room, _teams: Team[]): Promise<void> {
  // Room membership, roster validation, round planning, and creation happen
  // inside one authenticated Rust API transaction. The browser never writes
  // rounds directly.
  const firstRoundId = await startAliasGame(room.id, getRawInitData());
  await activateRound(firstRoundId, room);
}

// How long the round-summary overlay stays up between rounds. The runner
// sleeps this long before activating the next round; the watchdog in useGame
// uses it to know when a stalled activation is overdue.
export const SUMMARY_PAUSE_MS = 4000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// The Rust API checks room membership and performs the round claim,
// card dealing, and activation in one PostgreSQL transaction.
export async function activateRound(roundId: string, _room: Room): Promise<boolean> {
  const result = await activateAliasRound(roundId, getRawInitData());
  return result.outcome === 'activated';
}

/** Repair a lost finalization response without granting direct room DML to the browser. */
export async function reconcileFinishedRoom(roomId: string): Promise<void> {
  await reconcileAliasFinishedRoom(roomId, getRawInitData());
}

// ─── Cards ───────────────────────────────────────────────────

// card_translations exists only after docs/card_translations.sql ran; until
// then PostgREST rejects the embedded relation, so after the first such
// rejection the plain select is used for the rest of the session.
let cardsEmbedTranslations = true;

// Only what PlayerCard draws (PlayableCard). A 1v1 round holds 100 cards, and
// `cards(*)` shipped every column of each — facts, career_stats, legend_career,
// clubs_minutes, attributes — to BOTH players, on every round. Measured against
// production: 111 kB of card columns where the screen reads 13 kB, 61 kB of it
// JSONB that neither the game screen nor the end screen ever opens.
//
// Widening this back to `*` is how the slow load comes back. If a screen needs
// a heavy column, fetch it for the handful of cards that screen shows.
const PLAY_COLUMNS = 'id, name, name_en, category, category_ru, photo_url, tier';

/**
 * The cards of a round, in play order, carrying only what the screen draws.
 *
 * `lang` decides whether translations travel at all. cardDisplayName() reads
 * card_translations ONLY for the seven languages that keep card names there —
 * ru falls back to `name` and en to `name_en`, so for those two the embed is
 * pure waste, and for the rest only that one language is of any use.
 */
export async function fetchRoundCards(roundId: string, lang: string): Promise<RoundCard[]> {
  const base = lang.slice(0, 2);
  const wantsTranslations = cardsEmbedTranslations && isCardTranslationLang(base);

  if (wantsTranslations) {
    const { data, error } = await supabase
      .from('round_cards')
      // card_translations(*) would also carry `source` — provenance for the
      // enrichment scripts, never shown to a player.
      .select(`*, card:cards(${PLAY_COLUMNS}, card_translations(card_id, lang, name))`)
      .eq('round_id', roundId)
      .eq('card.card_translations.lang', base)
      .order('card_order');
    if (!error) return (data ?? []) as RoundCard[];
    cardsEmbedTranslations = false; // pre-migration DB — retry without
  }

  const { data } = await supabase
    .from('round_cards')
    .select(`*, card:cards(${PLAY_COLUMNS})`)
    .eq('round_id', roundId)
    .order('card_order');
  return (data ?? []) as RoundCard[];
}

export async function markCard(cardId: string, status: 'correct' | 'skipped'): Promise<void> {
  await decideAliasCard(cardId, status, getRawInitData());
}

// ─── End Round ───────────────────────────────────────────────

export type EndRoundOutcome = 'next_round' | 'game_end' | 'already_ended';

/**
 * End the round through the authenticated Rust API. Scoring and the state
 * transition are committed together; the client only owns the summary delay.
 */
export async function endRound(roundId: string, room: Room): Promise<EndRoundOutcome> {
  const { outcome, next_round_id: nextRoundId } = await endAliasRound(
    roundId,
    getRawInitData(),
  );
  if (outcome !== 'next_round' || !nextRoundId) return outcome;

  await sleep(SUMMARY_PAUSE_MS);
  await activateRound(nextRoundId, room);
  return 'next_round';
}

// ─── Scores ───────────────────────────────────────────────────

export async function fetchRoundScores(
  roomId: string,
): Promise<{ teamId: string; teamName: string; total: number }[]> {
  const { data } = await supabase.rpc('get_room_scores', { p_room_id: roomId });
  return (data ?? []).map((row: { team_id: string; team_name: string; total_points: number }) => ({
    teamId:   row.team_id,
    teamName: row.team_name,
    total:    Number(row.total_points),
  }));
}
