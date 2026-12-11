// Команды: клиентская половина supabase/migrations/football_clubs.sql.
//
// ЧТО ЗДЕСЬ НЕ СЧИТАЕТСЯ. Ни очки, ни победы, ни разница мячей — всё это
// считает Postgres. Очки идут по той же шкале `голы*4 + пасы*3`, по которой
// платит фэнтези и по которой строится рейтинг футболистов: три места,
// считающие одно и то же, разойдутся, и разойдутся незаметно — все три числа
// будут выглядеть правдоподобно.
//
// ⚠️ ДВА РАЗНЫХ ИСТОЧНИКА ВРЕМЕНИ, И ИХ НЕЛЬЗЯ СМЕШИВАТЬ. Сыгранное приходит
// из `club_match` — свёртки статистики игроков, она знает прошлое с 2008 года.
// Предстоящее приходит из `fixtures` (the-odds-api), горизонт которого
// начинается 10.08.2026. Один список из них двоих был бы списком с дырой
// посередине, про которую нечего сказать.

import { supabase } from '@/shared/lib/supabase';
import { fromPostgrest, type LoadState } from '@/shared/lib/loadState';

/** Окно, за которое считается статистика команды. В ДНЯХ, а не «сезон». */
export const CLUB_WINDOWS = [90, 365] as const;
export type ClubWindow = (typeof CLUB_WINDOWS)[number];

export interface ClubProfile {
  club_key: string;
  name: string;
  name_en: string | null;
  card_id: string | null;
  country: string | null;
  league: string | null;
  crest_url: string | null;
  /** 'club' | 'national'. Сборные в списке команд не показываются. */
  kind: string;
  squad: number;
  matches: number;
  wins: number;
  draws: number;
  losses: number;
  goals_for: number;
  goals_against: number;
  first_match: string | null;
  last_match: string | null;
  fetched_at: string;
  /** Эло — сила команды по результатам. Сравнимо между лигами ровно настолько,
   *  насколько лиги играют друг с другом, — см. league_weight. */
  elo: number | null;
  /** Эло, приведённое к 0–100 — ТОЙ ЖЕ шкале, что уровень игрока. Ради этого
   *  всё и делалось: до сих пор у клуба числа не было вовсе. */
  level: number | null;
  /** Насколько можно верить УРОВНЮ ЛИГИ этого клуба: 1 — лига достаточно
   *  играет с другими, 0.63 — почти остров (саудовская: 13 межлиговых матчей
   *  из 222). Экран обязан это показывать, иначе середняк лиги-острова встаёт
   *  рядом с ПСЖ и выглядит нормально. */
  league_weight: number | null;
  /** Место в таблице своей лиги. null — лиги нет или таблица не строится. */
  league_place: number | null;
  /** Сколько всего клубов в той же таблице.
   *
   *  ⚠️ Показывается ВМЕСТЕ с местом и не по вкусу. Лиг в справочнике 62,
   *  значит первых мест ровно 62 — по одному на лигу, и владелец увидел это
   *  как «много первых мест». «1-е из 3» правду не прячет и не выдаёт её за
   *  титул. */
  league_size: number | null;
  /** Сумма рыночных стоимостей ОТКРЫТОГО состава, в евро. ИСТОЧНИК —
   *  TRANSFERMARKT, и он называется на экране рядом с числом.
   *
   *  ⚠️ Не хранится: считается из club_squad при чтении, иначе сумма под
   *  клубом и его же список игроков разошлись бы молча. null = никого из
   *  состава не оценили (ноль читался бы как «состав стоит ноль»). */
  market_value_eur: number | null;
  /** Скольких из состава удалось оценить.
   *
   *  ⚠️ Показывается ВМЕСТЕ с суммой и не по вкусу. «€412 млн» по трём
   *  игрокам из двадцати восьми — не стоимость клуба, а ровно та же ошибка,
   *  что «1-е место» без размера таблицы. */
  market_value_priced: number | null;
  /** Тренер клуба по Soccer Wiki. null — у клуба его там не указали.
   *
   *  ⚠️ ДОСТИЖЕНИЙ У ИСТОЧНИКА НЕТ ВОВСЕ: страница тренера это имя, дата
   *  рождения, страна и текущий клуб. Ни одного турнира. Показывать «нет
   *  трофеев» вместо «мы их не знаем» нельзя, поэтому их здесь и нет. */
  manager: string | null;
  manager_country: string | null;
  manager_born_on: string | null;
  manager_photo: string | null;
  /** С какого дня МЫ ВИДИМ этого тренера в клубе — НЕ дата назначения.
   *  Источник её не отдаёт, и выдать день первого сбора за день назначения
   *  значило бы соврать числом. */
  manager_seen_since: string | null;
}

export interface ClubSquadRow {
  card_id: string;
  name: string;
  name_en: string | null;
  photo_url: string | null;
  country: string | null;
  /** Не `position`: в RETURNS TABLE это зарезервированное слово. */
  player_position: string | null;
  shirt_number: number | null;
  /** Дата ПЕРВОГО свидетельства, а не трансфера — см. шапку club_squad. */
  joined_at: string | null;
  source: string;
  matches: number;
  /** null — минуты не знает ни один источник; ESPN их не отдаёт вовсе. */
  minutes: number | null;
  goals: number;
  assists: number;
  yellow: number;
  red: number;
  points: number;
}

export interface ClubMatchRow {
  match_date: string;
  tournament: string | null;
  home: boolean;
  opponent_key: string | null;
  opponent: string;
  goals_for: number | null;
  goals_against: number | null;
  /** 'w' | 'd' | 'l', либо null у матча без счёта. */
  outcome: string | null;
}

export interface ClubFixtureRow {
  fixture_id: string;
  commence_at: string;
  sport_key: string;
  home: boolean;
  opponent_key: string | null;
  opponent: string;
}

export interface ClubDirectoryRow {
  club_key: string;
  name: string;
  country: string | null;
  league: string | null;
  crest_url: string | null;
  squad: number;
  matches: number;
  /** Уровень клуба по сыгранным матчам (0..100). Есть у 507 клубов из 2 719 —
   *  сортировка держится на нём, а где его нет, на стоимости состава. */
  level: number | null;
  /** Сумма стоимости состава. Второй ключ порядка и причина, по которой клуб
   *  без единого сыгранного матча всё равно стоит на своём месте. */
  squad_value: number | null;
}

export async function fetchClubProfile(
  clubKey: string,
  lang: string,
  days: ClubWindow,
): Promise<LoadState<ClubProfile | null>> {
  const res = await supabase.rpc('club_profile', {
    p_club_key: clubKey, p_lang: lang, p_days: days,
  });
  const state = fromPostgrest<ClubProfile[]>(res, `club_profile(${clubKey})`);
  if (state.status !== 'ok') return state;
  return { status: 'ok', data: state.data[0] ?? null };
}

/**
 * Состав ЦЕЛИКОМ. Ограничения по числу строк нет и на клиенте: в заявке под
 * сорок человек, и обрезанный состав отвечает на вопрос «кто основной»,
 * которого никто не задавал.
 */
/** Строка ПОЛНОГО состава: все игроки клуба, со стоимостью.
 *
 *  ⚠️ Это НЕ ClubSquadRow. Тот — состав в терминах КОЛОДЫ: только те, у кого
 *  есть карточка, зато с матчами и минутами. Здесь состав в терминах МИРА:
 *  у «Реала» 27 игроков, а карточек из них меньше половины, и заводить
 *  недостающим голые карточки нельзя — колода уже портилась так. Поэтому
 *  таблицы две, и card_id тут может быть null.
 *
 *  ИСТОЧНИК СОСТАВА И СТОИМОСТИ — TRANSFERMARKT, и он назван на экране рядом
 *  с числом. Эмблема клуба к нему отношения не имеет: она с ESPN. */
export interface ClubRosterRow {
  tm_player_id: string;
  name: string;
  shirt_number: number | null;
  /** Не `position`: в RETURNS TABLE это зарезервированное слово. */
  player_position: string | null;
  born_on: string | null;
  nationality: string | null;
  /** Евро. null — у источника прочерк, а не «стоит ноль». */
  market_value_eur: number | null;
  /** null — этого игрока в колоде нет. Строка всё равно показывается. */
  card_id: string | null;
  photo_url: string | null;
  fame: number | null;
}

export async function fetchClubRoster(
  clubKey: string,
): Promise<LoadState<ClubRosterRow[]>> {
  const res = await supabase.rpc('club_roster_list', { p_club_key: clubKey });
  return fromPostgrest<ClubRosterRow[]>(res, `club_roster_list(${clubKey})`);
}

export async function fetchClubSquad(
  clubKey: string,
  lang: string,
  days: ClubWindow,
): Promise<LoadState<ClubSquadRow[]>> {
  const res = await supabase.rpc('club_squad_list', {
    p_club_key: clubKey, p_lang: lang, p_days: days,
  });
  return fromPostgrest<ClubSquadRow[]>(res, `club_squad_list(${clubKey})`);
}

export async function fetchClubMatches(
  clubKey: string,
  lang: string,
  limit = 20,
): Promise<LoadState<ClubMatchRow[]>> {
  const res = await supabase.rpc('club_recent_matches', {
    p_club_key: clubKey, p_lang: lang, p_limit: limit,
  });
  return fromPostgrest<ClubMatchRow[]>(res, `club_recent_matches(${clubKey})`);
}

export async function fetchClubFixtures(
  clubKey: string,
  lang: string,
  limit = 8,
): Promise<LoadState<ClubFixtureRow[]>> {
  const res = await supabase.rpc('club_upcoming_fixtures', {
    p_club_key: clubKey, p_lang: lang, p_limit: limit,
  });
  return fromPostgrest<ClubFixtureRow[]>(res, `club_upcoming_fixtures(${clubKey})`);
}

/** 'club' — клубы, 'national' — сборные. Списки РАЗНЫЕ, а не один с флагом:
 *  «за какой клуб болеть» и «за какую страну» — разные вопросы, и 175 сборных
 *  вперемешку поставили бы «Бахрейн» между «Барселоной» и «Баварией». */
export type ClubKind = 'club' | 'national';

export async function fetchClubDirectory(
  lang: string,
  query: string | null,
  limit = 60,
  kind: ClubKind = 'club',
): Promise<LoadState<ClubDirectoryRow[]>> {
  const res = await supabase.rpc('club_directory', {
    p_lang: lang, p_query: query, p_limit: limit, p_kind: kind,
  });
  return fromPostgrest<ClubDirectoryRow[]>(res, 'club_directory');
}

/** Новость о команде: заголовок, где встречается её имя. */
export interface ClubNewsRow {
  title: string;
  url: string;
  source: string | null;
  lang: string | null;
  published_at: string;
  /** Начало самой статьи из ленты — бесплатно и на языке заметки. */
  lead_text: string | null;
}

/**
 * Новости команды — то, ради чего в фан-клуб и вступают.
 *
 * Владелец: «добавь возможность добавляться в фан клуб команды и отслеживать
 * новости именно о ней».
 *
 * ⚠️ ЗАГОЛОВОК ОБЯЗАН СОДЕРЖАТЬ ВСЕ ОСНОВЫ ИМЕНИ, и правило это живёт в SQL.
 * «Манчестер Сити» и «Манчестер Юнайтед» делят первое слово: по любой основе
 * болельщик Сити читал бы новости Юнайтед на своём экране.
 */
export async function fetchClubNews(
  clubKey: string,
  limit = 12,
): Promise<LoadState<ClubNewsRow[]>> {
  const res = await supabase.rpc('club_news', { p_club_key: clubKey, p_limit: limit });
  return fromPostgrest<ClubNewsRow[]>(res, `club_news(${clubKey})`);
}

export interface CardClub {
  club_key: string;
  name: string;
  crest_url: string | null;
}

/** «За кого он играет» — для досье и строк рейтинга. */
export async function fetchClubOfCard(
  cardId: string,
  lang: string,
): Promise<LoadState<CardClub | null>> {
  const res = await supabase.rpc('club_of_card', { p_card_id: cardId, p_lang: lang });
  const state = fromPostgrest<CardClub[]>(res, `club_of_card(${cardId})`);
  if (state.status !== 'ok') return state;
  return { status: 'ok', data: state.data[0] ?? null };
}

/**
 * Клуб из строки карьеры — с ключом и карточкой коллекции.
 *
 * `card_id` может быть null, и это НЕ ошибка: клуба, о котором в справочнике
 * ничего нет, в коллекции тоже нет. Замер 06.09.2026: «Дармштадт 98» из живой
 * карточки не находится вовсе. Строка карьеры такого клуба показывается без
 * ссылки — не исчезает и не ведёт в никуда.
 */
export interface ClubByName {
  name: string;
  club_key: string | null;
  card_id: string | null;
  crest_url: string | null;
}

/**
 * Разрешить названия клубов карьеры пачкой — ОДИН запрос на карточку.
 *
 * Пачкой, а не по одному: у ветерана в карьере бывает десяток клубов, и
 * десяток запросов из досье — это десяток раундов по сети на открытие
 * карточки.
 */
export async function fetchClubsByNames(names: string[]): Promise<ClubByName[]> {
  if (names.length === 0) return [];
  const { data, error } = await supabase.rpc('clubs_by_names', { p_names: names });
  if (error) {
    console.error('[clubs] clubs_by_names failed:', error.message);
    return [];
  }
  return (data as ClubByName[]) ?? [];
}

export interface PlayerLevel {
  card_id: string;
  level: number;
  fame_part: number | null;
  form_part: number | null;
  matches: number;
  /** 'fame' | 'fame+form' | 'icon' — ЧЕМ построено число. Подпись обязательна:
   *  при 'fame' оно про просмотры википедии, а не про игру, и показать его без
   *  оговорки значило бы выдать известность за мастерство. */
  basis: string;
}

/** Уровень игрока. null — уровня нет: ни известности, ни матчей, ни признания.
 *  Ноль на этом месте читался бы как «слабый». */
export async function fetchPlayerLevel(
  cardId: string,
): Promise<LoadState<PlayerLevel | null>> {
  const res = await supabase
    .from('player_level')
    .select('card_id,level,fame_part,form_part,matches,basis')
    .eq('card_id', cardId)
    .maybeSingle();
  if (res.error) {
    console.error('[player_level]', res.error.code ?? '', res.error.message);
    return { status: 'error', code: res.error.code ?? 'unknown' };
  }
  return { status: 'ok', data: (res.data as PlayerLevel | null) ?? null };
}

// ---------------------------------------------------------------------------
// Турнирные таблицы и рейтинг команд.
//
// ⚠️ ЭТО ДВА РАЗНЫХ ОТВЕТА НА ДВА РАЗНЫХ ВОПРОСА, и путать их нельзя.
// Таблица говорит «как идут дела В ЭТОМ СЕЗОНЕ, в своей лиге» — очки, и
// ничего кроме очков. Рейтинг (Эло) говорит «насколько команда сильна вообще»
// и сравнивает через лиги: он учитывает, КОГО обыграли, а не сколько раз.
// Команда может быть первой в слабой лиге и иметь средний рейтинг — это не
// противоречие, это и есть разница между ними.
// ---------------------------------------------------------------------------

export interface LeagueRow {
  tournament: string;
  country: string | null;
  teams: number;
  matches: number;
  season_start: string;
}

export interface LeagueTableRow {
  /** Не `position`: в RETURNS TABLE это зарезервированное слово. */
  place: number;
  club_key: string;
  name: string;
  crest_url: string | null;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  goals_for: number;
  goals_against: number;
  goal_diff: number;
  points: number;
  /** До пяти исходов, свежий слева: 'W' | 'D' | 'L'. */
  form: string | null;
  /** Conference/group name for split competitions; null for a single table. */
  group_name: string | null;
}

/** Турниры, для которых таблица осмысленна: лига, а не кубок и не сборные. */
export async function fetchLeagues(
  lang: string,
  limit = 30,
): Promise<LoadState<LeagueRow[]>> {
  const res = await supabase.rpc('league_list', { p_lang: lang, p_limit: limit });
  return fromPostgrest<LeagueRow[]>(res, 'league_list');
}

export async function fetchLeagueTable(
  tournament: string,
  lang: string,
): Promise<LoadState<LeagueTableRow[]>> {
  const res = await supabase.rpc('verified_league_table', {
    p_tournament: tournament, p_lang: lang,
  });
  return fromPostgrest<LeagueTableRow[]>(res, `verified_league_table(${tournament})`);
}

// ---------------------------------------------------------------------------
// СТОИМОСТЬ КАК ОСНОВНОЕ МЕРИЛО ИГРОКА.
//
// Владелец: «скрой этот показатель [уровень] и основным сделай стоимость, она
// лучше отражает рейтинг игрока; нужно просто записывать изменение стоимости в
// карточке, так будет ясно повышается уровень игрока или нет».
//
// ⚠️ УРОВЕНЬ УБРАН С КАРТОЧКИ, НО НЕ ИЗ БАЗЫ. Его по-прежнему читают рейтинг
// футболистов и уровень состава в прогнозах — там он к месту. На карточке он
// упирался в сотню у слишком многих: перцентиль, округлённый до целого, на
// верхушке не различает, и «98–100» переставало что-либо значить.
//
// ⚠️ ИЗМЕНЕНИЕ ПОКА НЕ ПОКАЗАТЬ, И ЭТО НАДО ГОВОРИТЬ ПРЯМО. `card_metric_history`
// заведена 06.09.2026: на 25 509 карточек ровно 25 509 записей, то есть по
// одной. Второй точки нет НИ У ОДНОЙ, а значит и роста нет. Ночной снимок
// пишет изменения дальше сам; до второй точки карточка показывает стоимость и
// дату, а не выдуманную стрелку.
export interface CardValueTrend {
  value_eur: number | null;
  value_at: string | null;
  prev_eur: number | null;
  prev_at: string | null;
  /** Отношение «сейчас / 90 дней назад». null — второй точки ещё нет. */
  growth: number | null;
  points: Array<{ d: string; v: number }>;
}

/** Отказ и отсутствие — одинаковый null: карточка в обоих случаях молчит. */
export async function fetchCardValueTrend(cardId: string): Promise<CardValueTrend | null> {
  const res = await supabase.rpc('card_value_trend', { p_card_id: cardId, p_points: 8 });
  if (res.error) {
    console.error('[card_value_trend]', res.error.code ?? '', res.error.message);
    return null;
  }
  const row = Array.isArray(res.data) ? res.data[0] : res.data;
  return (row as CardValueTrend) ?? null;
}

/**
 * Ключ клуба по карточке-клубу коллекции.
 *
 * ЗАЧЕМ. В колоде 1262 карточки категории `club`, и открывались они ДОСЬЕ
 * ИГРОКА: пустая карьера, пустая статистика, ни состава, ни эмблемы, ни
 * тренера. Владелец: «вид команды в „коллекциях“ приведи к такому же виду, как
 * на экране „команды и статистика“». Тот же вид — это и есть экран команды,
 * и вести на него надо по ключу.
 *
 * ⚠️ NULL У 28 КАРТОЧЕК ИЗ 1262, И ЭТО НЕ ОШИБКА. Замер 09.09.2026: клуб в
 * справочнике нашёлся у 1234. У остальных вести некуда, и досье остаётся
 * прежним — пустоватым, но честным.
 */
export async function fetchClubKeyOfCard(cardId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('football_club')
    .select('club_key')
    .eq('card_id', cardId)
    .maybeSingle();
  if (error) {
    console.error('[football_club by card]', error.code ?? '', error.message);
    return null;
  }
  return (data as { club_key: string } | null)?.club_key ?? null;
}
