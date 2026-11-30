// ============================================================================
// football-digest — заголовки дня и видео дня.
//
// Ходит по открытым RSS/Atom-лентам и по новостному API ESPN, складывает
// результат в news_items и goal_clips. Краткие сути, заголовки роликов и
// сводку по темам создаёт отдельный локальный Ollama worker после записи.
//
// ⚠️ СПИСКА ИСТОЧНИКОВ ЗДЕСЬ БОЛЬШЕ НЕТ. Он живёт в таблице `digest_source`
// (supabase/migrations/digest_sources.sql), и это единственное, что в этой
// функции менялось часто. Пока список был здесь, добавление одной ленты стоило
// полного переноса исходника в прод — а перенос делает агент, перепечатывая
// файл, и однажды уже превратил `ё` в `ᑑ`. Теперь добавить ленту — это INSERT,
// снять — `enabled = false`, и деплой для этого не нужен.
//
// ЧТО ЭТА ФУНКЦИЯ НЕ ДЕЛАЕТ. Она не ранжирует. Громкость заголовка считается
// при чтении, в digest_news() — сюжет становится громким постепенно, и число,
// записанное в момент выхода первой заметки, к обеду было бы ложью. Здесь
// только «сходить и положить», и это делает функцию тупой и безопасной для
// повтора: обе таблицы имеют уникальный ключ, а запись идёт с on_conflict.
//
// ПОЧЕМУ XML РАЗБИРАЕТСЯ РЕГУЛЯРКАМИ. Ленты — это ~20 разных генераторов, и
// половина из них отдаёт невалидный XML (незакрытые теги, голые амперсанды).
// Строгий парсер на таком роняет весь источник целиком; регулярка по <item> и
// <entry> достаёт то, что достаётся, и молча пропускает остальное. Для задачи
// «показать заголовки» это верный размен, и он выбран сознательно.
//
// Расписание: supabase/migrations/schedule_football_digest.sql (pg_cron + pg_net).
// ============================================================================


const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });

/**
 * Ключ официального YouTube Data API v3 — бесплатный, квота 10 000 единиц в
 * сутки.
 *
 * ЗАЧЕМ ОН, ЕСЛИ И ТАК РАБОТАЛО. Atom-фид закрыт в robots.txt YouTube
 * (`Disallow: /feeds/videos.xml`), то есть ежечасный серверный обход по нему —
 * это обход запрета. Официальный API — разрешённый путь к тем же данным, и он
 * дёшев: список загрузок канала стоит 1 единицу, статистика полусотни роликов
 * ещё 1. Девять каналов каждые двадцать минут — около 1300 единиц в сутки,
 * седьмая часть квоты.
 *
 * Без ключа поведение не меняется НИСКОЛЬКО: работают только те каналы, у
 * которых `needs_key = false`, прежним Atom-путём и прежний раз в час.
 */
const YT_KEY = Deno.env.get("YOUTUBE_API_KEY") ?? "";

/**
 * Ключ ВК. Где его взять — в шапке supabase/migrations/vk_video_sources.sql.
 *
 * ⚠️ БЕЗ КЛЮЧА ВК НЕ ОПРАШИВАЕТСЯ ВОВСЕ, И ЭТО ВИДНО В ОТЧЁТЕ ОТДЕЛЬНОЙ
 * СТРОКОЙ. Открытого пути к этим группам нет: страница `vkvideo.ru/@имя`
 * отвечает 302 на автологин, а `api.vk.com` без токена — `error_code 15,
 * token required`. Тихо вернуть пустоту значило бы поставить «источник
 * молчит» там, где на самом деле «ключа не дали».
 */
const VK_TOKEN = Deno.env.get("VK_SERVICE_TOKEN") ?? "";
const VK_API_VERSION = "5.199";

/**
 * ⚠️ СРОК У КАЖДОГО ОБРАЩЕНИЯ НАРУЖУ, И ОН СТАВИТСЯ ОДИН РАЗ НА ВЕСЬ МОДУЛЬ.
 *
 * Запрос без срока НЕ ПАДАЕТ — он висит. Висящий сборщик неотличим от
 * работающего, и ровно этим ночной обход шёл 3 ч 36 мин при бюджете 80 минут;
 * разбор — в CLAUDE.md, «Прогон по расписанию обязан уметь краснеть».
 *
 * ⚠️ ЗАТЕНЕНИЕ `fetch`, А НЕ ПРАВКА КАЖДОГО ВЫЗОВА. Мест вызова в Edge-функциях
 * этого проекта тридцать три; поправить их по одному значит оставить без срока
 * тридцать четвёртый, дописанный завтра. Здесь же новый вызов получает срок
 * просто потому, что написан в этом файле.
 *
 * Свой `signal` у вызова ПОБЕЖДАЕТ: `init.signal ?? …` — то есть место, которому
 * нужен другой срок или отмена по своей причине, ничего не теряет.
 *
 * Шестьдесят секунд, а не двадцать: внутри есть вызов модели, и у него
 * бывает законная минута. Срок тут — потолок против зависания, а не
 * норматив скорости.
 */
const FETCH_MS = 60_000;
const bareFetch = globalThis.fetch;
const fetch = (input: string | URL | Request, init: RequestInit = {}): Promise<Response> =>
  bareFetch(input, { ...init, signal: init.signal ?? AbortSignal.timeout(FETCH_MS) });

interface Source {
  kind: "feed" | "channel" | "espn_news" | "rutube" | "vk";
  name: string;
  ref: string;
  lang: string | null;
  needs_key: boolean;
  /** 0 — опрашивать каждый прогон, 1..6 — раз в час. См. pollGroupNow. */
  poll_group: number;
}

/**
 * Список источников из базы.
 *
 * ⚠️ ПУСТОЙ СПИСОК — ЭТО ОТКАЗ, А НЕ «СЕГОДНЯ ТИХО», и отличить одно от
 * другого по отчёту иначе невозможно. Все поимённые списки молчания строятся
 * ПО ЭТОМУ ЖЕ СПИСКУ: если источников ноль, то и `feeds_silent`, и
 * `channels_silent`, и `espn_silent` окажутся пустыми — то есть отчёт о
 * прогоне, не сходившем никуда, выглядит ровно как отчёт об идеальном прогоне.
 * Поэтому пустота здесь обрывает прогон с ошибкой, а не идёт дальше.
 */
/**
 * Какая группа клубов опрашивается в этот прогон: 1..6.
 *
 * Считается ОТ ЧАСОВ И МИНУТ, а не от счётчика в базе: прогон должен быть
 * воспроизводим и не зависеть от того, сколько раз его запускали руками.
 * Шесть групп на шесть прогонов в час дают каждому клубу ровно один опрос в
 * час, и группа меняется на каждом десятиминутном шаге.
 *
 * ⚠️ Привязано к расписанию каждые 10 минут (schedule_football_digest.sql).
 * Сменится период — сменится и смысл: на двадцатиминутном шаге группа станет
 * повторяться через одну, и половина клубов замолчит. Расписание и делитель
 * ниже менять только вместе.
 *
 * (Про cron-выражения в этом комментарии написано словами намеренно: звёздочка
 * со слешем закрывает блочный комментарий и ломает файл.)
 */
function pollGroupNow(): number {
  return Math.floor(new Date().getUTCMinutes() / 10) % 6 + 1;
}

async function loadSources(): Promise<Source[] | null> {
  const r = await fetch(
    `${SUPABASE_URL}/rest/v1/digest_source` +
      `?select=kind,name,ref,lang,needs_key,poll_group&enabled=is.true&order=kind,id`,
    {
      headers: {
        apikey: SERVICE_ROLE,
        Authorization: `Bearer ${SERVICE_ROLE}`,
      },
    },
  ).catch((err) => {
    console.error(`[digest] sources threw: ${err}`);
    return null;
  });
  if (!r || !r.ok) {
    console.error(`[digest] sources: ${r ? r.status : "no response"}`);
    return null;
  }
  const rows = (await r.json().catch(() => null)) as Source[] | null;
  if (!rows || rows.length === 0) {
    console.error("[digest] sources: empty");
    return null;
  }
  return rows;
}

/** Одна лента не должна валить прогон: неудача источника — это минус источник. */
async function fetchText(url: string): Promise<string | null> {
  try {
    const r = await fetch(url, {
      headers: { "User-Agent": "sherlock-scholes/1.0 (+https://github.com/Aloews/sherlock-scholes-)" },
      redirect: "follow",
    });
    if (!r.ok) {
      console.warn(`[digest] ${r.status} ${url}`);
      return null;
    }
    return decodeBody(
      new Uint8Array(await r.arrayBuffer()),
      r.headers.get("content-type"),
    );
  } catch (err) {
    console.warn(`[digest] ${url} threw: ${err}`);
    return null;
  }
}

/**
 * Байты в текст ПО ОБЪЯВЛЕННОЙ КОДИРОВКЕ.
 *
 * ⚠️ `Response.text()` НЕ СМОТРИТ НА CHARSET. По спецификации Fetch он всегда
 * декодирует как UTF-8, и заголовок `charset=ISO-8859-1` не значит ничего.
 * Record отдаёт именно ISO-8859-1 — и объявляет это дважды, в Content-Type и в
 * XML-декларации, — поэтому «milhões» доезжал до базы как «milh?es». Симптом
 * читался как «кривая лента», хотя лента как раз честная: врал разбор.
 *
 * Кодировка берётся из заголовка, а если его нет — из самой декларации XML,
 * которую можно прочесть по ASCII в любой однобайтовой кодировке.
 */
function decodeBody(bytes: Uint8Array, contentType: string | null): string {
  const fromHeader = /charset=["']?([\w-]+)/i.exec(contentType ?? "")?.[1];
  // Первые двести байт декларации читаются как ASCII при любой из кодировок,
  // которые тут вообще встречаются.
  const head = new TextDecoder("ascii").decode(bytes.slice(0, 200));
  const fromXml = /encoding=["']([\w-]+)["']/i.exec(head)?.[1];
  const label = (fromHeader ?? fromXml ?? "utf-8").toLowerCase();
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    // Незнакомая метка — не повод потерять ленту целиком.
    console.warn(`[digest] unknown charset ${label}`);
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/**
 * Буквенные зоны, которых движок НЕ ЗНАЕТ.
 *
 * ⚠️ Список ровно такой, потому что он измерен, а не выведен из логики. RFC
 * 2822 перечисляет американские сокращения, и движок разбирает `EST`, `EDT`,
 * `CST`, `PST` и прочие сам; `GMT`, `UTC`, `UT` и `Z` он тоже знает. А `BST`,
 * `CET`, `CEST` и остальные европейские возвращают Invalid Date — при том что
 * выглядят так же законно.
 *
 * Именно на этом молча умирал Sky Sports: HTTP 200, двадцать свежих заметок,
 * «Sun, 16 Aug 2026 19:27:00 BST» — и ноль строк в базе.
 *
 * `IST` здесь НЕТ намеренно: это одновременно Индия (+05:30) и ирландское
 * летнее время (+01:00). Угадать нельзя, а угаданная на пять часов дата
 * встанет наверх ленты — пусть лучше заметка будет пропущена.
 */
const NAMED_ZONES: Record<string, string> = {
  BST: "+0100",
  WET: "+0000",
  WEST: "+0100",
  CET: "+0100",
  CEST: "+0200",
  EET: "+0200",
  EEST: "+0300",
  MSK: "+0300",
  BRT: "-0300",
  JST: "+0900",
  AEST: "+1000",
  AEDT: "+1100",
};

/**
 * Дата из ленты — или null, если прочитать не удалось.
 *
 * ⚠️ NULL, А НЕ «СЕЙЧАС». Строка с выдуманным временем встанет наверх ленты и
 * останется там навсегда: экран сортирует по времени выхода, а не по времени
 * записи. Пропустить заметку — потеря одной заметки; выдумать ей время —
 * порча ленты до тех пор, пока строку не удалят руками.
 */
function parseDate(raw: string): Date | null {
  const direct = new Date(raw);
  if (!Number.isNaN(direct.getTime())) return direct;

  // Замена только на конце и только целого слова: «BST» внутри названия
  // месяца или города поменять было бы нечего, но искать его где попало —
  // значит однажды поменять.
  const patched = raw.trim().replace(/\s+([A-Z]{2,4})$/, (whole, zone: string) => {
    const offset = NAMED_ZONES[zone];
    return offset ? ` ${offset}` : whole;
  });
  if (patched === raw.trim()) return null;

  const retry = new Date(patched);
  return Number.isNaN(retry.getTime()) ? null : retry;
}

function tag(block: string, name: string): string | null {
  // CDATA и обычный текст в одном выражении: ленты мешают их произвольно, а
  // отдельная ветка на каждый случай — это два места, где можно разойтись.
  const m = new RegExp(`<${name}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${name}>`, "i").exec(block);
  return m ? m[1].trim() : null;
}

/** Сущности, которые реально встречаются в заголовках. Больше не нужно. */
function unescape(text: string): string {
  return text
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    // Амперсанд последним: иначе «&amp;lt;» превратится в «<».
    .replace(/&amp;/g, "&");
}

/**
 * Обёртка CDATA, ЗАЭКРАНИРОВАННАЯ САМОЙ ЛЕНТОЙ.
 *
 * ⚠️ Это не про настоящий CDATA — тот снимает `tag()`. Record кладёт в ленту
 * `<title>&lt;![CDATA[ … ]]&gt;</title>`, то есть экранирует собственные
 * скобки. Разбор достаёт текст честно, `unescape` возвращает `&lt;` в `<`, и
 * обёртка становится видимой частью заголовка: читатель видит
 * «<![CDATA[ Ferran Torres troca…». Снимать её надо ПОСЛЕ раскодирования
 * сущностей, иначе снимать нечего.
 */
const ESCAPED_CDATA = /^<!\[CDATA\[([\s\S]*?)\]\]>$/;

function stripTags(text: string): string {
  const plain = unescape(text.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
  return (ESCAPED_CDATA.exec(plain)?.[1] ?? plain).trim();
}

interface NewsRow {
  lang: string;
  source: string;
  title: string;
  url: string;
  published_at: string;
  image_url: string | null;
  /**
   * Краткое описание из ленты, ЕСЛИ ОНО ЕСТЬ. Не колонка — используется только
   * внутри этого прогона, чтобы решить, для какой заметки суть вообще есть из
   * чего писать. См. шапку digest_llm_content.sql: без описания суть значила
   * бы пересказ заголовка заголовком или выдумку.
   */
  description: string | null;
}

function parseRss(xml: string, lang: string, source: string): NewsRow[] {
  const out: NewsRow[] = [];
  for (const m of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)) {
    const block = m[0];
    const title = tag(block, "title");
    const link = tag(block, "link");
    const date = tag(block, "pubDate") ?? tag(block, "dc:date");
    if (!title || !link) continue;

    const when = date ? parseDate(date) : new Date();
    if (!when) continue;

    const image =
      /<enclosure[^>]+url="([^"]+)"/i.exec(block)?.[1] ??
      /<media:(?:content|thumbnail)[^>]+url="([^"]+)"/i.exec(block)?.[1] ??
      null;
    const description = tag(block, "description") ?? tag(block, "content:encoded");

    out.push({
      lang,
      source,
      title: stripTags(title),
      url: unescape(link),
      published_at: when.toISOString(),
      image_url: image ? unescape(image) : null,
      description: description ? stripTags(description) : null,
    });
  }
  return out;
}

interface EspnArticle {
  headline?: string;
  published?: string;
  links?: { web?: { href?: string } };
  images?: { url?: string }[];
}

/**
 * Новости ESPN — JSON, а не RSS, и потому отдельно.
 *
 * Свежесть: замер дал статью, вышедшую за семь минут до запроса, — RSS изданий
 * столько не держит. Ключа не требует, а клиент к этому же API уже написан для
 * статистики (football_scraper/scraper/espn.py).
 *
 * ⚠️ В ответе ESPN лежат КОЭФФИЦИЕНТЫ (`odds`, `pickcenter`) — на уровне
 * матча, не новости. Здесь читаются только `articles`, и ничего производного
 * от коэффициентов на экран попасть не может: они в этом проекте внутренние.
 */
async function fetchEspnNews(source: Source): Promise<NewsRow[]> {
  const text = await fetchText(
    `https://site.api.espn.com/apis/site/v2/sports/soccer/${source.ref}/news`,
  );
  if (!text) return [];
  let articles: EspnArticle[];
  try {
    articles = (JSON.parse(text) as { articles?: EspnArticle[] }).articles ?? [];
  } catch {
    console.warn(`[digest] espn ${source.ref}: not JSON`);
    return [];
  }
  const out: NewsRow[] = [];
  for (const a of articles) {
    const url = a.links?.web?.href;
    const title = a.headline;
    if (!url || !title || !a.published) continue;
    const when = parseDate(a.published);
    if (!when) continue;
    out.push({
      lang: source.lang ?? "en",
      source: source.name,
      title: stripTags(title),
      url,
      published_at: when.toISOString(),
      image_url: a.images?.[0]?.url ?? null,
      // ESPN отдаёт только headline, без текста статьи — суть здесь писать не
      // из чего, и это честно NULL, а не пересказ заголовка заголовком.
      description: null,
    });
  }
  return out;
}

interface ClipRow {
  video_id: string;
  title: string;
  channel: string;
  published_at: string;
  thumb_url: string | null;
  /** Просмотры и оценки на момент забора. Растут — поэтому обновляются. */
  views: number;
  likes: number;
  /**
   * Полный адрес ролика — ТОЛЬКО для не-YouTube.
   *
   * У YouTube здесь null, и это не лень: ссылка собирается из `video_id`
   * функцией `clip_watch_url` в базе. Написать её ещё и сюда значило бы
   * хранить одно и то же дважды и получить два места, где она может
   * разойтись.
   */
  watch_url: string | null;
}

function parseAtom(xml: string, channel: string): ClipRow[] {
  const out: ClipRow[] = [];
  for (const m of xml.matchAll(/<entry[\s>][\s\S]*?<\/entry>/gi)) {
    const block = m[0];
    const id = tag(block, "yt:videoId");
    const title = tag(block, "title");
    const published = tag(block, "published");
    if (!id || !title || !published) continue;
    const when = parseDate(published);
    if (!when) continue;

    out.push({
      video_id: id,
      title: stripTags(title),
      channel,
      published_at: when.toISOString(),
      thumb_url: /<media:thumbnail[^>]+url="([^"]+)"/i.exec(block)?.[1] ?? null,
      // ЭТО И ЕСТЬ «ЛУЧШИЕ». Фид YouTube отдаёт media:statistics и starRating —
      // настоящий сигнал популярности, бесплатно и без ключа. Пока он не был
      // прочитан, «лучшие голы» пришлось бы выдумывать; с ним это замер.
      views: Number(/<media:statistics[^>]+views="(\d+)"/i.exec(block)?.[1] ?? 0),
      likes: Number(/<media:starRating[^>]+count="(\d+)"/i.exec(block)?.[1] ?? 0),
      watch_url: null,
    });
  }
  return out;
}

interface PlaylistItem {
  snippet?: {
    title?: string;
    publishedAt?: string;
    resourceId?: { videoId?: string };
    thumbnails?: Record<string, { url?: string } | undefined>;
  };
}

interface VideoStats {
  id: string;
  statistics?: { viewCount?: string; likeCount?: string };
}

/**
 * Ролики канала через официальный API.
 *
 * Плейлист загрузок канала — это его же идентификатор с `UC` → `UU`; так не
 * нужен лишний вызов channels.list, чтобы узнать то, что и так известно.
 *
 * ДВА ЗАПРОСА, А НЕ ОДИН, И ВТОРОЙ ОБЯЗАТЕЛЕН. `playlistItems` отдаёт, что
 * вышло, но не отдаёт просмотров — а «самые горячие» без просмотров пришлось
 * бы выдумывать. Просмотры даёт `videos.list?part=statistics`, и он берёт до
 * полусотни идентификаторов за раз, то есть стоит ещё одну единицу на канал.
 */
async function fetchClipsViaApi(channel: string, channelId: string): Promise<ClipRow[]> {
  const uploads = "UU" + channelId.slice(2);
  const listed = await fetchText(
    `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet` +
      `&playlistId=${uploads}&maxResults=20&key=${YT_KEY}`,
  );
  if (!listed) return [];

  let items: PlaylistItem[];
  try {
    items = (JSON.parse(listed) as { items?: PlaylistItem[] }).items ?? [];
  } catch {
    console.warn(`[digest] ${channel}: playlistItems is not JSON`);
    return [];
  }

  const rows = items
    .map((item): ClipRow | null => {
      const id = item.snippet?.resourceId?.videoId;
      const published = item.snippet?.publishedAt;
      if (!id || !published) return null;
      const when = parseDate(published);
      if (!when) return null;
      const thumbs = item.snippet?.thumbnails ?? {};
      return {
        video_id: id,
        title: stripTags(item.snippet?.title ?? ""),
        channel,
        published_at: when.toISOString(),
        thumb_url:
          thumbs.high?.url ?? thumbs.medium?.url ?? thumbs.default?.url ?? null,
        views: 0,
        likes: 0,
        watch_url: null,
      };
    })
    .filter((row): row is ClipRow => row !== null);

  if (rows.length === 0) return [];

  const statsText = await fetchText(
    `https://www.googleapis.com/youtube/v3/videos?part=statistics` +
      `&id=${rows.map((r) => r.video_id).join(",")}&key=${YT_KEY}`,
  );
  if (statsText) {
    try {
      const stats = (JSON.parse(statsText) as { items?: VideoStats[] }).items ?? [];
      const byId = new Map(stats.map((s) => [s.id, s.statistics]));
      for (const row of rows) {
        const s = byId.get(row.video_id);
        row.views = Number(s?.viewCount ?? 0);
        row.likes = Number(s?.likeCount ?? 0);
      }
    } catch {
      // Ролик без статистики лучше, чем никакого: он попадёт в ленту по
      // времени, просто не поборется за «самое горячее».
      console.warn(`[digest] ${channel}: statistics is not JSON`);
    }
  }
  return rows;
}

interface RutubeVideo {
  id?: string;
  title?: string;
  thumbnail_url?: string | null;
  hits?: number;
  /** Эфир, а не запись: у него своя таблица, см. live_streams. */
  is_livestream?: boolean;
  is_on_air?: boolean;
  /** Время публикации и время заведения карточки. ОБА без смещения, см. ниже. */
  publication_ts?: string;
  created_ts?: string;
}

/**
 * Ролики канала Rutube.
 *
 * ЗАЧЕМ ОТДЕЛЬНЫМ ПУТЁМ. Обзоры туров РПЛ на YouTube не выкладываются вовсе, а
 * лига ведёт свой канал на Rutube и кладёт туда обзор каждого матча в день
 * матча. Ключа не нужно: отдаётся открытый JSON.
 *
 * ⚠️ АДРЕС БЕЗ ЕДИНОГО ПАРАМЕТРА, И ЭТО НЕ СТИЛЬ. robots.txt Rutube в секции
 * `User-agent: *` запрещает `/*limit=*` и `*page=*` — то есть постранично
 * ходить туда нельзя, хотя API это умеет. Голый адрес отдаёт двадцать роликов;
 * при опросе каждые десять минут этого хватает с запасом, и добирать вторую
 * страницу НЕ НАДО. Сам путь `/api/video/person/` не запрещён: запрет на
 * `/api/` целиком стоит только в секции Yandex.
 *
 * ⚠️ ВРЕМЯ — МОСКОВСКОЕ, А СМЕЩЕНИЕ НЕ НАПИСАНО. `publication_ts` приходит как
 * «2026-09-08T10:49:45», без буквы Z и без «+03:00», и `new Date()` прочитает
 * такую строку как UTC — то есть ролик станет на три часа моложе, чем есть.
 * Замер, который это показал: у того же ролика на его странице лежит
 * JSON-LD `"datePublished": "2026-09-08T10:49:45+03:00"` — те же цифры и явное
 * московское смещение. Поэтому оно дописывается здесь.
 *
 * ⚠️ ССЫЛКА СТРОИТСЯ ИЗ ИДЕНТИФИКАТОРА, А НЕ БЕРЁТСЯ ИЗ ОТВЕТА. В ответе есть
 * готовое поле `video_url`, и взять его было бы короче. Но эта строка уезжает
 * в `watch_url`, а оттуда — прямо в `openLink` на телефоне читателя: чужой
 * ответ, открытый в его браузере. Идентификатор проверяется на 32 шестнадцать-
 * ричных знака и подставляется в НАШ шаблон, поэтому увести читателя на
 * посторонний адрес нечем.
 */
async function fetchRutubeClips(channel: string, personId: string): Promise<ClipRow[]> {
  const body = await fetchText(`https://rutube.ru/api/video/person/${encodeURIComponent(personId)}/`);
  if (!body) return [];

  let items: RutubeVideo[];
  try {
    items = (JSON.parse(body) as { results?: RutubeVideo[] }).results ?? [];
  } catch {
    console.warn(`[digest] ${channel}: rutube is not JSON`);
    return [];
  }

  return items
    .map((v): ClipRow | null => {
      const id = v.id ?? "";
      if (!/^[0-9a-f]{32}$/.test(id)) return null;
      if (v.is_livestream || v.is_on_air) return null;
      const stamp = v.publication_ts ?? v.created_ts;
      const title = stripTags(v.title ?? "");
      if (!stamp || !title) return null;
      const when = parseDate(`${stamp}+03:00`);
      if (!when) return null;
      return {
        video_id: id,
        title,
        channel,
        published_at: when.toISOString(),
        thumb_url: v.thumbnail_url ?? null,
        // Просмотры Rutube отдаёт, оценки — нет. Ноль честнее выдуманного:
        // «самое горячее» ранжируется просмотрами, и ролик в нём участвует.
        views: Number(v.hits ?? 0),
        likes: 0,
        watch_url: `https://rutube.ru/video/${id}/`,
      };
    })
    .filter((row): row is ClipRow => row !== null);
}

interface VkVideo {
  id?: number;
  owner_id?: number;
  title?: string;
  date?: number;
  views?: number;
  likes?: { count?: number } | number;
  image?: { url?: string; width?: number }[];
  type?: string;
  live?: number;
  live_status?: string;
}

/** Ответ api.vk.com: либо `response`, либо `error`. */
async function vkCall(
  method: string, params: Record<string, string>,
): Promise<{ ok: true; data: unknown } | { ok: false; code: number; msg: string }> {
  const q = new URLSearchParams({
    ...params, access_token: VK_TOKEN, v: VK_API_VERSION,
  });
  const body = await fetchText(`https://api.vk.com/method/${method}?${q}`);
  if (!body) return { ok: false, code: -1, msg: "нет ответа" };
  let parsed: { response?: unknown; error?: { error_code?: number; error_msg?: string } };
  try {
    parsed = JSON.parse(body);
  } catch {
    return { ok: false, code: -2, msg: "не JSON" };
  }
  if (parsed.error) {
    return {
      ok: false,
      code: Number(parsed.error.error_code ?? 0),
      msg: String(parsed.error.error_msg ?? "").slice(0, 120),
    };
  }
  return { ok: true, data: parsed.response };
}

/**
 * Ролики сообщества ВК.
 *
 * ЗАЧЕМ. Владелец прислал две группы с матчами и трансляциями:
 * `vkvideo.ru/@pl_forever` и `vkvideo.ru/@sportcast.online`. Русских обзоров
 * у нас один источник — канал РПЛ на Rutube, и он уже подводил: первая
 * страница его выдачи замерла на 11.09.2026, пока лига играла 12 матчей.
 * Второй русский источник снимает эту единственную точку отказа.
 *
 * ⚠️ ТОЛЬКО API, HTML НЕ ВАРИАНТ. Замер 20.09.2026: `vkvideo.ru/@pl_forever`
 * отвечает 302 на `login.vk.ru/?act=autologin`, то есть содержимого без
 * входа там нет вовсе. А `robots.txt` ВК прямо РАЗРЕШАЕТ `/video-*` — то
 * есть ссылка на ролик законна, закрыт именно обход страницы сообщества.
 *
 * ⚠️ ССЫЛКА СТРОИТСЯ ИЗ ЧИСЕЛ, А НЕ БЕРЁТСЯ ИЗ ОТВЕТА. То же правило, что у
 * Rutube: `player` и прочие готовые адреса из чужого JSON уехали бы прямо в
 * `openLink` на телефоне читателя. `owner_id` и `id` проверяются как целые
 * числа и подставляются в НАШ шаблон, поэтому увести читателя на посторонний
 * адрес нечем.
 *
 * ⚠️ ВРЕМЯ — UNIX-СЕКУНДЫ В UTC, И ЭТО ПРОЩЕ, ЧЕМ У RUTUBE. Там приходила
 * строка без смещения, которую `new Date()` читал как UTC, и ролик молодел
 * на три часа. Здесь смещения нет по определению — число секунд от эпохи.
 *
 * Трансляции пропускаются: `live_status` в эфире — это не обзор, а идущий
 * поток, и записать его как ролик значило бы показать в подборке ссылку,
 * которая к вечеру ведёт в никуда. Ровно по этой причине из проекта уже
 * убран раздел «идёт сейчас».
 */
async function fetchVkClips(channel: string, screenName: string): Promise<ClipRow[]> {
  if (!VK_TOKEN) return [];

  // Экранное имя -> owner_id. У сообщества он отрицательный.
  const resolved = await vkCall("utils.resolveScreenName", { screen_name: screenName });
  if (!resolved.ok) {
    console.warn(`[digest] ${channel}: vk resolveScreenName ${resolved.code} ${resolved.msg}`);
    return [];
  }
  const info = resolved.data as { type?: string; object_id?: number } | null;
  const objectId = Number(info?.object_id ?? 0);
  if (!Number.isInteger(objectId) || objectId <= 0) {
    console.warn(`[digest] ${channel}: vk screen name «${screenName}» не разрешилось`);
    return [];
  }
  const ownerId = info?.type === "group" ? -objectId : objectId;

  const got = await vkCall("video.get", {
    owner_id: String(ownerId), count: "30", extended: "0",
  });
  if (!got.ok) {
    // ⚠️ КОД 15 НАЗЫВАЕТСЯ ОТДЕЛЬНО. Это «нужен токен пользователя»: у
    // сервисного ключа `video.get` может быть закрыт, и тогда лечится не
    // повтором, а другим типом ключа. Спутать это с «группа пуста» —
    // значит искать поломку не там.
    console.warn(`[digest] ${channel}: vk video.get ${got.code} ${got.msg}`);
    return [];
  }
  const items = ((got.data as { items?: VkVideo[] } | null)?.items) ?? [];

  return items
    .map((v): ClipRow | null => {
      const id = Number(v.id ?? 0);
      const owner = Number(v.owner_id ?? ownerId);
      if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(owner)) return null;
      if (v.live === 1 || (v.live_status && v.live_status !== "finished")) return null;
      const title = stripTags(v.title ?? "");
      const when = Number(v.date ?? 0);
      if (!title || !Number.isFinite(when) || when <= 0) return null;
      const thumbs = (v.image ?? []).filter((im) => typeof im?.url === "string");
      const biggest = thumbs.sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0];
      return {
        video_id: `vk${owner}_${id}`,
        title,
        channel,
        published_at: new Date(when * 1000).toISOString(),
        thumb_url: biggest?.url ?? null,
        views: Number(v.views ?? 0),
        likes: typeof v.likes === "object" ? Number(v.likes?.count ?? 0) : Number(v.likes ?? 0),
        watch_url: `https://vkvideo.ru/video${owner}_${id}`,
      };
    })
    .filter((row): row is ClipRow => row !== null);
}

/**
 * Запись пачкой, с игнором дубликатов.
 *
 * `on_conflict` ОБЯЗАТЕЛЕН, и его отсутствие стоило первого прогона: без него
 * PostgREST целится в первичный ключ, а он здесь bigserial и не передаётся,
 * так что конфликта по нему не бывает никогда. Настоящий конфликт — по url
 * (и по video_id), и он приходил как 409 на всю пачку: 285 прочитанных
 * заголовков, ноль записанных, и оба числа в отчёте выглядели правдоподобно.
 *
 * ⚠️ ПОЧИНКА РАЗБОРА НЕ ЧИНИТ УЖЕ ЗАПИСАННОЕ. `ignore-duplicates` существующую
 * строку не переписывает никогда, поэтому исправленный парсер действует только
 * на то, что придёт впервые. Однажды это стоило суток показа мусора: разбор
 * CDATA починили, раскатали, а 411 испорченных заголовков остались лежать и
 * показываться. Чинить записанное надо отдельным запросом.
 *
 * Возвращает СТРОКИ, а не только счётчик — по ним решаем, для чего есть смысл
 * звать модель. `ignore-duplicates` при этом отдаёт назад только те строки,
 * что реально вставились впервые: для news_items это и есть готовый список
 * кандидатов на суть, без отдельного запроса.
 */
async function insert<T>(
  table: string,
  key: string,
  rows: T[],
  /**
   * merge — переписать существующую строку, ignore — оставить как есть.
   *
   * РАЗНОЕ ДЛЯ ДВУХ ТАБЛИЦ, И ЭТО НЕ НЕДОСМОТР. Заголовок, однажды взятый из
   * ленты, меняться не должен: издание перепишет его через час, и читатель,
   * уже открывший новость, увидит в ленте другой текст. А у ролика меняется
   * ровно то, ради чего он здесь — просмотры; строка, замороженная в момент
   * первого забора, к воскресенью врёт о том, что было лучшим.
   */
  merge = false,
): Promise<T[]> {
  if (rows.length === 0) return [];
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${table}?on_conflict=${key}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: SERVICE_ROLE,
      Authorization: `Bearer ${SERVICE_ROLE}`,
      Prefer: `resolution=${merge ? "merge" : "ignore"}-duplicates,return=representation`,
    },
    body: JSON.stringify(rows),
  });
  if (!r.ok) {
    console.error(`[digest] insert ${table}: ${r.status} ${(await r.text()).slice(0, 300)}`);
    return [];
  }
  return (await r.json().catch(() => [])) as T[];
}

/** Старше суток нам не нужно — экран всё равно смотрит на 24 часа. */
function fresh<T extends { published_at: string }>(rows: T[]): T[] {
  const floor = Date.now() - 24 * 60 * 60 * 1000;
  return rows.filter((row) => Date.parse(row.published_at) > floor);
}

/**
 * Убрать повторы внутри пачки.
 *
 * Ленты повторяют одну и ту же ссылку — в разных рубриках, при обновлении
 * заметки, просто по ошибке генератора. `on_conflict` выше переживает и это,
 * но платить за передачу трёхсот строк, чтобы база выбросила треть, незачем.
 */
function unique<T>(rows: T[], key: (row: T) => string): T[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const k = key(row);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Кто из источников не принёс ничего — поимённо, а не числом. */
function silent(sources: Source[], got: unknown[][]): string[] {
  return sources.filter((_, i) => got[i].length === 0).map((s) => s.name);
}

/**
 * ⚠️ МОДЕЛЬ ВЫКЛЮЧЕНА ПО УМОЛЧАНИЮ, И ЭТО ГЛАВНОЕ ПРАВИЛО ЭТОЙ ФУНКЦИИ.
 *
 * Владелец: «я добавил токены, автоматически больше их не трать. только по
 * вызову кнопки краткая суть и автоматически раз в неделю».
 *
 * Конвейер ходит по лентам каждые десять минут — 144 раза в сутки, — и до
 * этой правки КАЖДЫЙ прогон заказывал модели пересказ каждой новой заметки и
 * заголовок каждого нового ролика. Замер, из-за которого всё и всплыло: 863
 * заметки с сутью за сутки, 2436 за неделю; в панели шлюза это выглядело как
 * «90% токенов за десять минут», и владелец решил, что украли ключ. Ключ не
 * крали — тратил конвейер.
 *
 * ⚠️ И ЛЕНТА ОТ ЭТОГО НЕ ПУСТЕЕТ. Под заголовком показывается `lead_text`, а
 * это `coalesce(summary_short, news_lead(description))` — то есть при
 * выключенной модели читатель видит НАЧАЛО САМОЙ СТАТЬИ из RSS, бесплатно и
 * на языке заметки. Пересказ был удобством, а не условием работы.
 *
 * Включается только явно, телом запроса `{"llm": true}` — так его зовёт
 * недельная сборка. Крон раз в десять минут тела не шлёт и модель не трогает.
 */
async function run(): Promise<Response> {
  const report: Record<string, unknown> = {};

  const sources = await loadSources();
  if (!sources) {
    // См. loadSources: молча продолжить нельзя — отчёт о прогоне, не сходившем
    // никуда, неотличим от отчёта об идеальном прогоне.
    return json({ error: "no_sources" }, 503);
  }

  const feeds = sources.filter((s) => s.kind === "feed");
  const espnLeagues = sources.filter((s) => s.kind === "espn_news");
  // Каналы, требующие ключа, без ключа не опрашиваются вовсе: расширять
  // закрытый в robots.txt Atom-путь нельзя.
  //
  // ⚠️ И РОТАЦИЯ ПО poll_group — ОНА ДЕРЖИТ КВОТУ. Клубных каналов 47, лиг 9,
  // на канал уходит ДВЕ единицы (playlistItems + videos.list), прогон идёт
  // 144 раза в сутки. Опрашивать всех каждый прогон — 16 128 единиц, при
  // суточной квоте 10 000. Поэтому лиги (группа 0) идут всегда, а клубы
  // разложены по шести группам, и за прогон берётся ровно одна: каждый клуб
  // опрашивается раз в час, расход держится на 4 896 единицах (49%).
  //
  // Расчёт целиком — в шапке supabase/migrations/digest_club_channels.sql.
  const group = pollGroupNow();
  const rutubeChannels = sources.filter((s) => s.kind === "rutube");
  // Без ключа ВК не опрашивается вовсе — см. VK_TOKEN. Отбор здесь, а не
  // внутри сборщика: иначе «молчат обе группы» в отчёте значило бы и «ключа
  // нет», и «группы пусты», а это разные поводы.
  const vkChannels = sources.filter((s) => s.kind === "vk" && VK_TOKEN !== "");
  const channels = sources.filter((s) =>
    s.kind === "channel" &&
    (YT_KEY !== "" || !s.needs_key) &&
    // ⚠️ `?? 0` НЕ КОСМЕТИКА. Функция и миграция выкатываются порознь, и если
    // функция уедет первой, столбца ещё нет — `poll_group` придёт undefined.
    // Без запасного нуля `undefined === 0` ложно, `undefined === group` тоже,
    // и тогда НИ ОДИН канал не опрашивается: дайджест замолкает целиком и
    // молча, а по отчёту это выглядит как «каналы ничего не дали».
    ((s.poll_group ?? 0) === 0 || s.poll_group === group)
  );

  // Все ленты параллельно: их около полутора десятков, и последовательный
  // обход упирается в таймаут функции на первой же медленной.
  const news = await Promise.all(
    feeds.map(async (feed) => {
      const xml = await fetchText(feed.ref);
      return xml ? parseRss(xml, feed.lang ?? "en", feed.name) : [];
    }),
  );
  // ⚠️ ЧАСТОТА РАСТЁТ ТОЛЬКО ТАМ, ГДЕ ЭТО РАЗРЕШЕНО. Расписание участилось до
  // каждых двадцати минут ради новостей и ради лиг, которые играют, когда
  // Европа спит. Но Atom-фид YouTube закрыт в robots.txt, и опрашивать его
  // втрое чаще значило бы втрое увеличить обход запрета. Поэтому без ключа
  // ролики берутся по-прежнему раз в час — на том же двадцатом минуте, что и
  // раньше, — а с ключом идут через официальный API каждый прогон.
  const hourlySlot = new Date().getUTCMinutes() < 20;
  const wantClips = YT_KEY !== "" || hourlySlot;

  const clips = await Promise.all(
    channels.map(async (ch) => {
      if (!wantClips) return [];
      if (YT_KEY) return await fetchClipsViaApi(ch.name, ch.ref);
      const xml = await fetchText(`https://www.youtube.com/feeds/videos.xml?channel_id=${ch.ref}`);
      return xml ? parseAtom(xml, ch.name) : [];
    }),
  );

  // ESPN идёт рядом с лентами, а не вместо: он про английский, а громкость
  // считается внутри языка. Отдельным списком, потому что это JSON, а не RSS.
  const espn = await Promise.all(espnLeagues.map(fetchEspnNews));

  // ⚠️ RUTUBE ИДЁТ КАЖДЫЙ ПРОГОН, А НЕ ПО `wantClips`. Тот гейт держит два
  // ограничения YouTube — запрет Atom-фида в robots.txt и суточную квоту
  // ключа, — и ни одно из них к Rutube не относится: там открытый JSON и
  // разрешённый путь. Подчинить Rutube чужому ограничению значило бы
  // получать обзор тура на час позже без единой причины.
  const rutubeClips = await Promise.all(
    rutubeChannels.map((ch) => fetchRutubeClips(ch.name, ch.ref)),
  );
  // ВК — рядом с Rutube и по той же причине: свой ключ, своя квота, к
  // ограничениям YouTube отношения не имеет.
  const vkClips = await Promise.all(
    vkChannels.map((ch) => fetchVkClips(ch.name, ch.ref)),
  );

  const newsRows = unique(fresh([...news.flat(), ...espn.flat()]), (row) => row.url);
  // РОЛИКИ БЕРУТСЯ ЦЕЛИКОМ, БЕЗ ОКНА В СУТКИ. Экран выходных смотрит на два
  // дня, которые к понедельнику уже позади, а фид отдаёт всего пятнадцать
  // записей на канал — выбрасывать из них всё старше суток значило бы не иметь
  // выходных вовсе. Срок жизни держит prune_digest: десять дней.
  const clipRows = unique(
    [...clips.flat(), ...rutubeClips.flat(), ...vkClips.flat()], (row) => row.video_id);

  report.news_seen = newsRows.length;
  // ⚠️ `description` ТЕПЕРЬ КОЛОНКА, И ЕЁ НАДО ПИСАТЬ. Раньше текст заметки
  // снимался прямо здесь и выбрасывался: он нужен был только чтобы решить,
  // кому заказывать пересказ. В итоге при ненастроенной модели (а она не
  // настроена: NEWS_LLM_MODEL пуст, суть есть у 0 заметок из 881) на экран не
  // доезжало НИЧЕГО, кроме заголовка — хотя первые две строки самой статьи
  // RSS отдаёт даром и на всех языках сразу. См.
  // supabase/migrations/news_items_description_and_lead_text.sql.
  const insertedNews = await insert("news_items", "url", newsRows);
  report.news_new = insertedNews.length;
  report.clips_seen = clipRows.length;
  const upsertedClips = await insert("goal_clips", "video_id", clipRows, true);
  report.clips_new = upsertedClips.length;

  // AI enrichment is performed asynchronously by the local Ollama worker.
  // This collector only persists source material and never calls a hosted model.
  report.local_ai_enrichment = "queued_for_local_worker";

  // Сколько источников вообще было взято — иначе «молчащих нет» может значить
  // и «все ответили», и «спрашивать было некого».
  report.sources = {
    feeds: feeds.length, channels: channels.length, espn: espnLeagues.length,
    rutube: rutubeChannels.length, vk: vkChannels.length,
  };
  // ПОИМЁННО, а не числом. «Молчит 2 источника» не даёт ничего сделать; лента
  // переезжает и умирает молча, и единственный способ это заметить — увидеть,
  // КТО именно перестал отвечать. Отличает «сегодня тихо» от «полгода назад
  // сменился адрес».
  report.feeds_silent = silent(feeds, news);
  // ESPN поимённо по лигам: молчит вся шестёрка — это отказ API, молчит одна —
  // у той лиги просто нет новостей, и это разные поводы.
  report.espn_silent = espnLeagues.filter((_, i) => espn[i].length === 0).map((s) => s.ref);
  // Каким путём шли ролики — иначе по отчёту не отличить «ключа нет» от
  // «ключ есть, но квота кончилась».
  report.clips_source = YT_KEY ? "api" : "atom";
  // ⚠️ Пропущенный прогон — НЕ молчание. Без ключа ролики берутся раз в час, и
  // в остальные два прогона все каналы вернули бы пустоту: поимённый список
  // «молчат все девять» звучал бы как отказ источника и обесценил бы
  // единственный сигнал, ради которого он заведён.
  report.channels_silent = wantClips ? silent(channels, clips) : [];
  report.clips_skipped = !wantClips;
  // Поимённо и БЕЗ оговорки про пропущенный прогон: Rutube опрашивается
  // каждый раз, поэтому пустота у него — всегда молчание источника, а не
  // «сейчас не его десять минут».
  report.rutube_silent = silent(rutubeChannels, rutubeClips);
  // ⚠️ «КЛЮЧА НЕТ» И «ГРУППЫ МОЛЧАТ» — РАЗНЫЕ СТРОКИ. Один общий ноль на оба
  // случая уже стоил этому проекту пяти суток слепоты в сборе ESPN.
  report.vk_configured = VK_TOKEN !== "";
  report.vk_silent = silent(vkChannels, vkClips);

  await fetch(`${SUPABASE_URL}/rest/v1/rpc/prune_digest`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: SERVICE_ROLE,
      Authorization: `Bearer ${SERVICE_ROLE}`,
    },
    body: "{}",
  }).catch((err) => console.warn(`[digest] prune failed: ${err}`));

  console.log("[digest]", JSON.stringify(report));
  return json(report);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  try {
    // Feed collection never runs model inference. The scheduled local Ollama
    // worker enriches new rows after they are persisted.
    return await run();
  } catch (err) {
    console.error("[digest] failed", err);
    return json({ error: String(err) }, 500);
  }
});
