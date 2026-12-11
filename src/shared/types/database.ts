// Mirror of Supabase schema v2 — generic card deck

// Type-only, and therefore erased: deck.ts imports CardCategory back from
// here, and a value import either way would be a real cycle.
import type { DeckFilter } from './deck';

export type CardCategory =
  | 'player'
  | 'club'
  | 'term'
  | 'referee'
  | 'coach'
  | 'stadium'
  | 'club_nickname'
  | 'commentator'
  | 'position'
  | 'woman'
  | 'derby'
  | 'trophy'
  | 'era';

export const ALL_CATEGORIES: CardCategory[] = [
  'player', 'club', 'term', 'referee', 'coach',
  'stadium', 'club_nickname', 'commentator', 'position', 'woman',
  'derby', 'trophy', 'era',
];

export const CATEGORY_LABEL_EN: Record<CardCategory, string> = {
  player:        'Players',
  club:          'Clubs',
  term:          'Terms',
  referee:       'Referees',
  coach:         'Coaches',
  stadium:       'Stadiums',
  club_nickname: 'Club Nicknames',
  commentator:   'Commentators',
  position:      'Positions',
  woman:         'Women in Football',
  derby:         'Derbies',
  trophy:        'Trophies',
  era:           'Eras',
};

export const CATEGORY_LABEL_RU: Record<CardCategory, string> = {
  player:        'Игроки',
  club:          'Клубы',
  term:          'Термины',
  referee:       'Судьи',
  coach:         'Тренеры',
  stadium:       'Стадионы',
  club_nickname: 'Прозвища',
  commentator:   'Комментаторы',
  position:      'Позиции',
  woman:         'Женщины',
  derby:         'Дерби',
  trophy:        'Трофеи',
  era:           'Эпохи',
};

// ─── Player continents ───────────────────────────────────────
// cards.continent values (players only; other categories keep NULL).
// 'other' is NOT a column value — it's the UI/RPC sentinel for
// continent IS NULL ("Прочие"). See supabase/migrations/continents_filter.sql.

export type Continent =
  | 'europe'
  | 'south_america'
  | 'africa'
  | 'asia'
  | 'north_america';

export type ContinentFilter = Continent | 'other';

export const ALL_CONTINENT_FILTERS: ContinentFilter[] = [
  'europe', 'south_america', 'africa', 'asia', 'north_america', 'other',
];

// ─── Difficulty (dormant) ────────────────────────────────────
// The UI switch was removed — the game always plays the whole deck
// (p_min_pageviews = null). Thresholds and the cards.pageviews column are
// kept as data for possible future use:
//   novice → only world-famous cards   (pageviews > 19000)
//   fan    → well-known, top-level pool (pageviews > 3000)
//   expert → the entire deck, no threshold (null)
// With a threshold set, cards with NULL pageviews are EXCLUDED by
// pick_random_cards (see supabase/migrations/difficulty_levels.sql).

export type Difficulty = 'novice' | 'fan' | 'expert';

export const PAGEVIEWS_THRESHOLD: Record<Difficulty, number | null> = {
  novice: 19000,
  fan:    3000,
  expert: null,
};

export const CATEGORY_EMOJI: Record<CardCategory, string> = {
  player:        '⚽',
  club:          '🏟️',
  term:          '📖',
  referee:       '🟨',
  coach:         '👔',
  stadium:       '🏟️',
  club_nickname: '🎭',
  commentator:   '🎙️',
  position:      '📍',
  woman:         '⚽',
  derby:         '⚔️',
  trophy:        '🏆',
  era:           '🕰️',
};

// ─── Entities ────────────────────────────────────────────────

export interface Player {
  id: number; // Telegram user ID (bigint)
  username: string | null;
  first_name: string;
  last_name: string | null;
  avatar_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface RoomSettings {
  round_seconds: number;
  cards_per_round: number;
  total_rounds: number;
  /**
   * The room's categories. Kept in step with `deck.categories` on every write
   * so a frontend that predates `deck` still deals the right kind of card —
   * any client in the room can be the one that activates a round.
   */
  categories: CardCategory[] | null; // null = all categories
  /**
   * The whole deck filter the host chose in the lobby, or absent on every room
   * created before rooms could carry one. Read it through
   * `roomDeckFilter()` (src/features/room/roomDeck.ts), never directly — that
   * function is what falls back to `categories` for those older rooms.
   */
  deck?: DeckFilter | null;
}

export type GameMode = 'team' | '1v1';

export interface Room {
  id: string;
  code: string;
  host_id: number;
  status: 'waiting' | 'playing' | 'finished';
  mode: GameMode;
  settings: RoomSettings;
  current_round_id: string | null;
  created_at: string;
  started_at: string | null;
  ended_at: string | null;
  /**
   * The voice service everyone in this room must use, or null before anybody
   * has asked for a token. A channel exists inside one vendor only, so two
   * players on two services hear silence while both are told they are
   * connected — see supabase/migrations/room_voice_provider.sql.
   *
   * Only the server writes it. It arrives here through the ordinary realtime
   * UPDATE on `rooms`, which is what lets the rest of the room follow when one
   * player's failure moves it.
   *
   * Spelled out here rather than imported from `features/voice`: this is a
   * column, and `shared` does not depend on a feature. The voice code's own
   * `VoiceProviderId` is the same three names, checked against the same
   * constraint in the migration.
   */
  voice_provider: 'livekit' | 'daily' | 'agora' | null;
}

export interface Team {
  id: string;
  room_id: string;
  name: string;
  color: string;
  created_at: string;
}

export interface RoomPlayer {
  id: string;
  room_id: string;
  player_id: number;
  team_id: string | null;
  is_ready: boolean;
  joined_at: string;
  player?: Player;
}

// Card-name translation (card_translations table, docs/card_translations.sql).
// Fallback chain when displaying: translation -> name_en -> name.
export interface CardTranslation {
  card_id: string;
  lang: string;           // 'es' | 'pt' | 'fr' | 'zh' | 'ja' | 'ko' | 'ar'
  name: string;
  source?: string | null; // 'sitelink' | 'label' | 'name_en'
}

// One club + summed minutes from the collected seasons (cards.clubs_minutes,
// docs/cards_fill_clubs_minutes.sql). NOT a full career — only our seasons.
export interface ClubMinutes {
  club: string;
  minutes: number;
}

// Career snapshot for legends from Wikidata (cards.legend_career,
// docs/cards_legend_career_column.sql). clubs carry years, not minutes.
export interface LegendClub {
  club: string;           // Russian club name (Wikidata ru label)
  years: string;          // "1984–1991" | "1984–"
  club_en?: string | null; // Latin name for non-ru interfaces (cards_career_localize.py)
}
export interface LegendCareer {
  clubs: LegendClub[];
  position?: string | null;
  titles?: string[] | null; // short prestige titles, e.g. ["Золотой мяч ×3", "ЧМ 1998"]
}

// Wikipedia-infobox career for known veterans whose minutes are unreliable
// (cards.career_stats, docs/cards_career_build.py). Clubs carry apps+goals
// (Wiki has no minutes) — shown INSTEAD of misleading partial minutes.
export interface CareerStat {
  club: string;            // as written in the enwiki infobox (Latin)
  years: string;
  apps: number | null;
  goals: number | null;
  club_ru?: string | null; // Russian name for the ru interface (cards_career_localize.py)
}

// Structural Wikidata facts (cards.facts JSONB). Shown as a bright-fact line in
// the summary history and used to derive the special-category tags. Every key
// is optional — absent when Wikidata doesn't know it.
export interface CardFacts {
  position?: string | null;
  height_cm?: number | null;
  birth_year?: number | null;
  clubs_count?: number | null;
  national_team?: string | null;  // short genitive ("Аргентины") -> "за сборную X"
  national_caps?: number | null;
  tournaments?: string[] | null;  // ["ЧМ-2018", "Евро-2016", …]
  titles?: string[] | null;       // legacy curated title strings
  honours?: { title: string; count: number; kind: 'team' | 'personal' }[] | null;
  honours_source?: string | null;
  honours_synced_at?: string | null;
}

// Six FIFA-style 0–100 sub-ratings for the dossier's "Характеристики" bars
// (cards.attributes JSONB, docs/cards_attributes_column.sql). Every key is
// optional — no backfill script exists yet, so no card carries any of them.
export interface CardAttributes {
  pace?: number | null;
  shooting?: number | null;
  passing?: number | null;
  dribbling?: number | null;
  defense?: number | null;
  physical?: number | null;
}

// Player TRAIT tags (cards.tags TEXT[]) — what a player IS, never how
// well-known they are. Legacy fame labels are not traits: automated refresh
// clears the old 'star' tag, while 'legend' is derived only from Fame >= 99
// plus a verified player-role winning honour. The picker's trait chips are
// DECK_TRAITS in src/shared/types/deck.ts.
// ⚠️ ЧЕТЫРЕ ЛИНИИ — ЭТО РАЗБИВКА ВСЕЙ КОЛОДЫ, А НЕ ЕЩЁ ДВЕ МЕТКИ. До
// 08.09.2026 метку несли 2579 игроков из 25 508: остальные 23 021 были для
// подборщика одинаковыми. Позиция при этом лежала у 25 311 из них — в
// `position_ru` из заявки Transfermarkt. Линии заполняются оттуда
// (`fill_player_line_tags`), и охват стал 99,4%.
export type SpecialTag =
  | 'goalkeeper' | 'defender' | 'midfielder' | 'forward'
  | 'ballon_dor' | 'world_cup' | 'wc2026' | 'giant' | 'dwarf';
export const SPECIAL_TAGS: SpecialTag[] = [
  'goalkeeper', 'defender', 'midfielder', 'forward',
  'ballon_dor', 'world_cup', 'wc2026', 'giant', 'dwarf',
];

// ─── Rarity tiers (cards.tier) ───────────────────────────────────
// Evidence-based card frame: Fame >=95 => Epic, Fame >=99 plus verified
// player-role winning honours => Legendary; dated current market value can
// independently promote to Epic/Rare or qualify an age-verified Prospect.
// Missing Fame coverage is Unranked, not Common. Stale valuations are ignored;
// 'icon' is manually curated and is never overwritten.
export type Tier = 'icon' | 'legendary' | 'epic' | 'prospect' | 'rare' | 'common' | 'unranked';
export const TIERS: Tier[] = ['icon', 'legendary', 'epic', 'prospect', 'rare', 'common', 'unranked'];
export const TIER_COLOR: Record<Tier, string> = {
  icon:      '#F4EEE6', // near-white
  legendary: '#FFD24A', // gold
  epic:      '#B47AFF', // purple
  prospect:  '#35D0B0', // teal — elite young talent
  rare:      '#4A9EFF', // blue
  common:    '#7A8499', // muted grey
  unranked:  '#87909F', // neutral: source coverage incomplete, not a rarity judgment
};
export const TIER_LABEL_RU: Record<Tier, string> = {
  icon:      'Икона',
  legendary: 'Легендарная',
  epic:      'Эпическая',
  prospect:  'Перспективная',
  rare:      'Редкая',
  common:    'Обычная',
  unranked:  'Не оценена',
};
export const TIER_LABEL_EN: Record<Tier, string> = {
  icon:      'Icon',
  legendary: 'Legendary',
  epic:      'Epic',
  prospect:  'Prospect',
  rare:      'Rare',
  common:    'Common',
  unranked:  'Unranked',
};

// Generic card — covers all 10 categories from sherlock_cards.csv
export interface Card {
  id: string;
  name: string;
  name_en: string | null; // English display name; null for old cards — fall back to `name`
  category: CardCategory;
  category_ru: string | null;
  difficulty: 'easy' | 'medium' | 'hard';
  forbidden_words: string[];
  pageviews: number | null; // ru-wiki views ONLY (every category has them, non-players included).
                            // Not an ordering key on its own: see pageviews_i18n and
                            // collection_views() in collection_page_by_lang.sql.
  photo_url: string | null; // Commons photo (players); null = no photo
  /** Ключ в `content_source`: чей это снимок. Выводится из хоста ссылки
   *  миграцией content_rights.sql — руками не заполняется. Нужен подписи под
   *  фото: лицензии Викисклада требуют назвать автора, и без источника
   *  экран не знает, требуется подпись или нет. */
  photo_source?: string | null;
  /** Ключ в `content_source` для текста описания. `wikipedia` = взято из
   *  Википедии (CC BY-SA, источник обязан быть назван); null = происхождение
   *  не установлено, и приписывать его источнику нельзя. */
  descriptions_source?: string | null;
  continent?: Continent | null; // players only; absent until continents_filter.sql runs
  country?: string | null;      // ISO code for the flag (GB-ENG etc.); absent until cards_country_column.sql runs
  position_ru?: string | null;  // Вратарь/Защитник/Полузащитник/Нападающий; absent until cards_position_column.sql runs
  top_club?: string | null;     // club of the max-minutes season (players); absent until cards_fill_top_club.sql runs
  top_minutes?: number | null;  // minutes of that season
  clubs_minutes?: ClubMinutes[] | null; // top clubs by summed minutes; absent until cards_fill_clubs_minutes.sql runs
  legend_career?: LegendCareer | null;  // legends (no API minutes): clubs with years; absent until cards_legend_career_column.sql runs
  career_stats?: CareerStat[] | null;   // veterans: clubs with apps+goals from Wikipedia; absent until cards_career_build.py runs
  facts?: CardFacts | null;             // structural Wikidata facts; absent until the facts/tags migration
  tags?: string[] | null;               // player traits (SpecialTag) + the Pro 'legend' marker
  fame?: number | null;                 // 0..100 recognizability percentile; null = no pageviews data
  /** Дата рождения. Владелец: «у игроков, которые не завершили карьеру, в
   *  карточке пиши дату рождения». Лежит в заявках клубов (club_roster.born_on)
   *  и в паспорте Transfermarkt; null = ни один источник её не дал. */
  born_on?: string | null;
  /** Известность ДОМА: перцентиль по языкам страны игрока (country_wiki_lang).
   *  Заведена потому, что pageviews_i18n собирался ДЕВЯТЬЮ локалями интерфейса,
   *  и половина активных игроков (1452 из 2918, замер 04.09.2026) не имела ни
   *  одного просмотра на языке своей страны — турок, поляк, серб, иранец.
   *  null = страны нет, языка нет в собранных, или просмотров ноль. */
  fame_home?: number | null;
  /** Известность В МИРЕ: перцентиль по СУММЕ просмотров по всем языковым
   *  разделам. Пара к fame_home: высокая дома при низкой в мире — герой своей
   *  страны; наоборот — легионер, известный везде, кроме родины. */
  fame_world?: number | null;
  /** Рыночная стоимость в ЕВРО. ИСТОЧНИК — TRANSFERMARKT, и он называется
   *  рядом с числом на экране: маскировать происхождение нельзя. */
  market_value_eur?: number | null;
  /** Дата оценки, как её печатает источник. Без неё число читается как
   *  «сейчас», а Transfermarkt переоценивает раз в несколько месяцев. */
  market_value_at?: string | null;
  /** QID Викиданных — по нему карточку обогащают. Резолв ПО ИМЕНИ промахивается
   *  молча: «Гарри Невилл» в ру-вики называется «Невилл, Гари». */
  wikidata_qid?: string | null;
  /** Идентификатор на transfermarkt.com из Викиданных (P2446). */
  transfermarkt_id?: string | null;
  tier?: Tier | null;                   // cosmetic frame, derived from fame + current verified valuation
  pageviews_status?: 'pending' | 'partial' | 'scoped' | 'unresolved' | 'complete' | 'no_data' | null;
  pageviews_checked_at?: string | null;        // most recent world/home/partial attempt
  pageviews_world_checked_at?: string | null;   // last completed all-language snapshot
  descriptions?: Record<string, string> | null; // short per-language blurbs for non-player cards (terms, positions…); absent until the descriptions column ships
  ovr?: number | null;                  // overall rating 0–100 (FIFA-style); absent until cards_attributes_column.sql runs and is backfilled
  attributes?: CardAttributes | null;   // six 0–100 sub-ratings; same as above
  delete_candidate?: boolean | null;    // moderator flag (skip-heavy / problematic); absent until card_reports.sql runs
  card_translations?: CardTranslation[] | null; // embedded via select('*, card_translations(*)') or merged in code
  active: boolean;
  created_at: string;
}

export interface Round {
  id: string;
  room_id: string;
  team_id: string;
  explainer_id: number | null;
  round_number: number;
  status: 'pending' | 'active' | 'completed';
  started_at: string | null;
  ended_at: string | null;
  time_seconds: number;
  /**
   * When the clock was put on hold, or null while it runs.
   *
   * Held on the ROUND rather than on a device because nothing counts the timer
   * down — every client derives the remaining seconds from `started_at`, and
   * the round is ended by whoever reaches the deadline first. A pause one
   * client knew about would stop that client's display while everyone else's
   * ran out. See supabase/migrations/pause_round_on_voice_drop.sql.
   */
  paused_at: string | null;
  /** Milliseconds already spent paused, excluding a pause in progress. */
  paused_ms: number;
}

// The card columns the in-game screen actually renders — the same set
// PlayerCard declares. A competitive round joins ONLY these (see
// fetchRoundCards): pulling whole rows meant shipping facts, career_stats,
// legend_career and clubs_minutes to both players for every card of the
// round, and nothing on the game or end screen reads them.
export type PlayableCard = Pick<
  Card,
  'id' | 'name' | 'name_en' | 'category' | 'category_ru' | 'photo_url' | 'tier' | 'card_translations'
>;

export interface RoundCard {
  id: string;
  round_id: string;
  card_id: string;          // was football_player_id
  status: 'pending' | 'correct' | 'skipped';
  card_order: number;
  decided_at: string | null;
  card?: PlayableCard;      // joined via fetchRoundCards — display columns only
}

export interface Score {
  id: string;
  room_id: string;
  team_id: string;
  round_id: string;
  points: number;
  created_at: string;
}

export interface TeamScore {
  team_id: string;
  team_name: string;
  total_points: number;
  color: string;
}

export interface PlayerStats {
  player_id: number;
  games_played: number;
  games_won: number;
  cards_guessed: number;
  total_score: number;
  xp: number;
  current_streak: number;
  longest_streak: number;
  last_played_date: string | null;
  updated_at: string;
}

// What a weekly quest counts. Matches the CHECK on weekly_tasks.metric and
// the counters increment_player_stats() already receives — a task cannot ask
// for something the game does not measure.
export type QuestMetric = 'cards_guessed' | 'games_played' | 'games_won';

// One row of get_weekly_quests() (supabase/migrations/weekly_quests.sql).
// The label is not here and never will be: the app has nine languages, so the
// client renders t(`quests.metric.${metric}`, { count: target }) instead of
// translating database content.
export interface WeeklyQuest {
  code: string;
  metric: QuestMetric;
  target: number;
  reward_xp: number;
  progress: number;
  claimed_at: string | null;
  week_start: string;  // ISO date, the Monday 00:00 UTC the week starts at
}
