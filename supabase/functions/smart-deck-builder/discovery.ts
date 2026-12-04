import { countryStorageValues } from "./intent.ts";

export type DiscoveryIntent = {
  age: number | null;
  women: boolean;
  country: { label: string; qid: string; code: string; storageCodes: string[] } | null;
  clubQuery: string | null;
  historicalClubMembership: boolean;
  position: "goalkeeper" | "defender" | "midfielder" | "forward" | null;
  era: { start: number; end: number } | null;
  goalThreshold: { value: number; inclusive: boolean } | null;
  competitionId: string | null;
  teammateName: string | null;
};
export type DiscoveredPlayer = {
  qid: string; name: string; nameEn: string | null; bornOn: string | null;
  country: string | null; positionRu: string | null; photoUrl: string | null;
  women: boolean; sourceUrl: string;
};
const COUNTRIES: Array<{ pattern: RegExp; label: string; qid: string; code: string }> = [
  { pattern: /росси|russia|russian/i, label: "Россия", qid: "Q159", code: "RU" },
  { pattern: /испан|spain|spanish/i, label: "Испания", qid: "Q29", code: "ES" },
  { pattern: /англи|england|english/i, label: "Англия", qid: "Q21", code: "GB" },
  { pattern: /франц|france|french/i, label: "Франция", qid: "Q142", code: "FR" },
  { pattern: /бразил|brazil/i, label: "Бразилия", qid: "Q155", code: "BR" },
  { pattern: /аргентин|argentina/i, label: "Аргентина", qid: "Q414", code: "AR" },
  { pattern: /герман|germany|german/i, label: "Германия", qid: "Q183", code: "DE" },
  { pattern: /американ|usa|united states|\bunited states of america\b/i, label: "США", qid: "Q30", code: "US" },
  { pattern: /португал|portugal|portuguese/i, label: "Португалия", qid: "Q45", code: "PT" },
  { pattern: /нидерланд|голланд|netherlands|dutch/i, label: "Нидерланды", qid: "Q55", code: "NL" },
  { pattern: /бельги|belgium|belgian/i, label: "Бельгия", qid: "Q31", code: "BE" },
  { pattern: /хорват|croatia|croatian/i, label: "Хорватия", qid: "Q224", code: "HR" },
  { pattern: /уругва|uruguay|uruguayan/i, label: "Уругвай", qid: "Q77", code: "UY" },
  { pattern: /мексик|mexico|mexican/i, label: "Мексика", qid: "Q96", code: "MX" },
  { pattern: /япон|japan|japanese/i, label: "Япония", qid: "Q17", code: "JP" },
  { pattern: /южн(?:ая|ой) коре|south korea|south korean/i, label: "Южная Корея", qid: "Q884", code: "KR" },
  { pattern: /нигери|nigeria|nigerian/i, label: "Нигерия", qid: "Q1033", code: "NG" },
  { pattern: /швед|sweden|swedish/i, label: "Швеция", qid: "Q34", code: "SE" },
  { pattern: /норвег|norway|norwegian/i, label: "Норвегия", qid: "Q20", code: "NO" },
  { pattern: /датчан|дания|denmark|danish/i, label: "Дания", qid: "Q35", code: "DK" },
  { pattern: /польш|poland|polish/i, label: "Польша", qid: "Q36", code: "PL" },
  { pattern: /украин|ukraine|ukrainian/i, label: "Украина", qid: "Q212", code: "UA" },
  { pattern: /марокк|morocco|moroccan/i, label: "Марокко", qid: "Q1028", code: "MA" },
  { pattern: /египет|egypt|egyptian/i, label: "Египет", qid: "Q79", code: "EG" },
  { pattern: /сенегал|senegalese/i, label: "Сенегал", qid: "Q1041", code: "SN" },
  { pattern: /кот-д.?иву|ivory coast|ivorian|côte d.?ivoire/i, label: "Кот-д’Ивуар", qid: "Q1008", code: "CI" },
  { pattern: /ган[ае]|ghana|ghanaian/i, label: "Гана", qid: "Q117", code: "GH" },
  { pattern: /камерун|cameroon|cameroonian/i, label: "Камерун", qid: "Q1009", code: "CM" },
  { pattern: /колумби|colombia|colombian/i, label: "Колумбия", qid: "Q739", code: "CO" },
  { pattern: /чили|chile|chilean/i, label: "Чили", qid: "Q298", code: "CL" },
  { pattern: /турци|турция|turkey|turkish/i, label: "Турция", qid: "Q43", code: "TR" },
  { pattern: /швейцар|switzerland|swiss/i, label: "Швейцария", qid: "Q39", code: "CH" },
  { pattern: /австри|austria|austrian/i, label: "Австрия", qid: "Q40", code: "AT" },
];
const CLUB_ALIASES: Array<{ pattern: RegExp; query: string }> = [
  { pattern: /рубин(а|у|ом)?|rubin kazan/i, query: "FC Rubin Kazan" },
  { pattern: /спартак(а|у|ом)?(?: москв)?|spartak moscow/i, query: "FC Spartak Moscow" },
  { pattern: /зенит(а|у|ом)?|zenit st petersburg/i, query: "FC Zenit Saint Petersburg" },
  { pattern: /цска|cska moscow/i, query: "PFC CSKA Moscow" },
  { pattern: /краснодар(а|у|ом)?|fc krasnodar/i, query: "FC Krasnodar" },
  { pattern: /реал мадрид|реала|real madrid/i, query: "Real Madrid CF" },
  { pattern: /барселон[аыуе]?|барс[аы]?|barcelona|barça/i, query: "FC Barcelona" },
  { pattern: /челси|chelsea/i, query: "Chelsea FC" },
  { pattern: /арсенал[а]?|arsenal/i, query: "Arsenal FC" },
  { pattern: /ливерпул[яь]?|liverpool/i, query: "Liverpool FC" },
  { pattern: /манчестер сити|manchester city/i, query: "Manchester City FC" },
  { pattern: /манчестер юнайтед|manchester united/i, query: "Manchester United FC" },
  { pattern: /бавари[яюи]?|bayern munich/i, query: "FC Bayern Munich" },
  { pattern: /псж|пари сен-жермен|paris saint.germain/i, query: "Paris Saint-Germain FC" },
  { pattern: /ювентус[а]?|juventus/i, query: "Juventus FC" },
  { pattern: /милан[а]?|ac milan/i, query: "AC Milan" },
  { pattern: /интер[а]?|inter milan/i, query: "Inter Milan" },
  { pattern: /атлетико мадрид|атлетико|atlético madrid|atletico madrid/i, query: "Atlético Madrid" },
  { pattern: /тоттенх[эе]м|tottenham/i, query: "Tottenham Hotspur" },
  { pattern: /борусси[яи] дортмунд|дортмунд|borussia dortmund/i, query: "Borussia Dortmund" },
  { pattern: /brighton|брайтон/i, query: "Brighton & Hove Albion FC" },
  { pattern: /аякс|ajax/i, query: "AFC Ajax" },
  { pattern: /наполи|napoli/i, query: "SSC Napoli" },
  { pattern: /рома|as roma/i, query: "AS Roma" },
  { pattern: /порту(?:гал)?|fc porto/i, query: "FC Porto" },
  { pattern: /бенфика|benfica/i, query: "SL Benfica" },
  { pattern: /севилья|sevilla/i, query: "Sevilla FC" },
  { pattern: /валенсия|valencia cf/i, query: "Valencia CF" },
  { pattern: /лион|olympique lyonnais|lyon/i, query: "Olympique Lyonnais" },
  { pattern: /марсель|olympique de marseille|marseille/i, query: "Olympique de Marseille" },
];
const PLAYER_REQUEST = /футболист|игрок|вратар|голкипер|защитник|полузащитник|нападающ|форвард|footballer|players?\b|forwards?\b|strikers?\b|goalkeepers?\b|midfielders?\b|defenders?\b|легенд[а-яё]*|legends?\b/i;
const HISTORICAL_CLUB_REQUEST = /легенд[а-яё]*|легендарн[а-яё]*|бывш[а-яё]*|former|ex[- ]players?|all[- ]time|greatest|history of/i;
const WOMEN_REQUEST = /футболистк|женщин[а-яё]*\s+футбол|женск[а-яё]*\s+футбол|women\x27?s football|female (?:footballers?|players?)|women (?:footballers?|players?)/i;

export function parseDiscoveryIntent(prompt: string): DiscoveryIntent | null {
  if (!PLAYER_REQUEST.test(prompt)) return null;
  const ageMatch = prompt.match(/\b(1[0-9]|[1-9])\s*[- ]?(?:летн[а-яё]*|лет|years?\s*old|yo)(?=\s|$|[.,!?])/i);
  const age = ageMatch ? Number(ageMatch[1]) : null;
  const countryPrompt = prompt.replace(/\benglish premier league\b/ig, " ").replace(/премьер-лиг[а-яё]*\s+англи[а-яё]*/ig, " ");
  const countryMatch = COUNTRIES.find((entry) => entry.pattern.test(countryPrompt)) ?? null;
  const country = countryMatch
    ? { ...countryMatch, storageCodes: countryStorageValues([countryMatch.code]) }
    : null;
  const club = CLUB_ALIASES.find((entry) => entry.pattern.test(prompt));
  let clubQuery = club?.query ?? null;
  const position = /вратар|голкипер|goalkeeper|keeper/i.test(prompt) ? "goalkeeper"
    : /защитник|защитники|defender/i.test(prompt) ? "defender"
    : /полузащитник|опорник|midfielder/i.test(prompt) ? "midfielder"
    : /нападающ|форвард|striker|forward/i.test(prompt) ? "forward" : null;
  const decade = prompt.match(/(?:^|[^\p{L}\p{N}])(19|20)(\d)0\s*[-–—]?\s*(?:s|х|е)(?=$|[^\p{L}\p{N}])/iu);
  const explicitRange = prompt.match(/\b((?:19|20)\d{2})\s*[-–—]\s*((?:19|20)?\d{2})\b/u);
  const seasonNotation = prompt.match(/\b((?:19|20)\d{2})\s*\/\s*\d{2}\b/u);
  const birthYearContext = /родил[а-яё]*|born(?:\s+in)?|birth\s+year/i.test(prompt);
  const singleYear = !birthYearContext ? prompt.match(/(?<!\d)((?:19|20)\d{2})(?!\d)/u) : null;
  let era: { start: number; end: number } | null = null;
  if (decade) {
    const start = Number(decade[1] + decade[2] + "0");
    era = { start, end: start + 9 };
  } else if (explicitRange) {
    const start = Number(explicitRange[1]);
    const rawEnd = explicitRange[2];
    const end = rawEnd.length === 2 ? Math.floor(start / 100) * 100 + Number(rawEnd) : Number(rawEnd);
    if (end >= start && end <= start + 19) era = { start, end };
  } else if (seasonNotation) {
    era = { start: Number(seasonNotation[1]), end: Number(seasonNotation[1]) };
  } else if (singleYear) {
    const year = Number(singleYear[1]);
    if (year >= 1888 && year <= new Date().getUTCFullYear() + 1) era = { start: year, end: year };
  }
  const goalMatch = prompt.match(/\b(?:more than|over|greater than|at least)\s+(\d{1,4})\s+goals?\b|(?:более(?:\s+чем)?|свыше|больше(?:\s+чем)?|не менее)\s*(\d{1,4})\s*гол(?:а|ов|ами)?/i);
  const goalValue = goalMatch ? Number(goalMatch[1] ?? goalMatch[2]) : null;
  const goalThreshold = goalValue !== null && Number.isFinite(goalValue)
    ? { value: goalValue, inclusive: /(?:at least|не менее|>=)/i.test(prompt) }
    : null;
  const competitionId = /\b(?:epl|english premier league)\b|апл|премьер-лиг[а-яё]* англи/i.test(prompt) ? "GB1" : null;
  const teammateName = /(?:выступавш[а-яё]*\s+вместе\s+с|игравш[а-яё]*\s+вместе\s+с|вместе\s+с|played\s+with|played\s+alongside|teammates?\s+with)\s+(?:криштиану\s+)?(?:роналду|ronaldo|назарио)/i.test(prompt)
    ? (/(?:роналдо\s+)?назарио|nazario|brazilian\s+ronaldo/i.test(prompt) ? "Ronaldo Nazário" : "Cristiano Ronaldo")
    : null;
  if (!clubQuery && !goalThreshold && !teammateName && !competitionId) {
    const match = prompt.match(/(?:игроки|игроков|футболисты|футболистки|footballers|players)\s+(?:клуба\s+|of\s+)?[«"']?([\p{L}\p{N} .'-]{2,60})/iu);
    const candidate = match?.[1]?.replace(/\b(?:в возрасте|возрастом|лет|years?|aged|under|over)\b.*$/i, "")
      .replace(/\b20\d{2}(?:[-/–]\d{2,4})?\b.*$/i, "").trim();
    if (candidate && candidate.length >= 2 && !COUNTRIES.some((entry) => entry.pattern.test(candidate))) clubQuery = candidate;
  }
  return {
    age,
    women: WOMEN_REQUEST.test(prompt),
    country,
    clubQuery,
    historicalClubMembership: HISTORICAL_CLUB_REQUEST.test(prompt),
    position,
    era,
    goalThreshold,
    competitionId,
    teammateName,
  };
}
export function exactAgeBirthRange(age: number, now = new Date()): { after: string; before: string } | null {
  if (!Number.isInteger(age) || age < 1 || age > 99) return null;
  const end = new Date(Date.UTC(now.getUTCFullYear() - age, now.getUTCMonth(), now.getUTCDate()));
  const start = new Date(Date.UTC(now.getUTCFullYear() - age - 1, now.getUTCMonth(), now.getUTCDate()));
  return { after: start.toISOString().slice(0, 10), before: end.toISOString().slice(0, 10) };
}
export function buildPlayerDiscoveryQuery(intent: DiscoveryIntent, clubQid: string | null, now = new Date(), teammateQid: string | null = null): string {
  const clauses = [
    "?item wdt:P106/wdt:P279* wd:Q937857.",
    "OPTIONAL { ?item wdt:P413 ?position. OPTIONAL { ?position rdfs:label ?positionRu. FILTER(LANG(?positionRu) = \"ru\") } OPTIONAL { ?position rdfs:label ?positionEn. FILTER(LANG(?positionEn) = \"en\") } }",
    "OPTIONAL { ?item wdt:P18 ?image. }",
    "OPTIONAL { ?item wdt:P27 ?citizenship. ?citizenship rdfs:label ?countryLabel. FILTER(LANG(?countryLabel) = \"ru\") }",
    "OPTIONAL { ?item rdfs:label ?nameRu. FILTER(LANG(?nameRu) = \"ru\") }",
    "OPTIONAL { ?item rdfs:label ?nameEn. FILTER(LANG(?nameEn) = \"en\") }",
  ];
  if (intent.age !== null) {
    clauses.push("?item p:P569 ?dobStatement. ?dobStatement ps:P569 ?dob; wikibase:timePrecision ?dobPrecision. FILTER(?dobPrecision >= 11).");
  } else {
    clauses.push("OPTIONAL { ?item p:P569 ?dobStatement. ?dobStatement ps:P569 ?dob; wikibase:timePrecision ?dobPrecision. FILTER(?dobPrecision >= 11). }");
  }
  if (teammateQid) {
    clauses.push(`wd:${teammateQid} p:P54 ?teammateClubStatement.
      ?teammateClubStatement ps:P54 ?sharedClub; pq:P580 ?teammateClubStart.
      ?item p:P54 ?candidateClubStatement.
      ?candidateClubStatement ps:P54 ?sharedClub; pq:P580 ?candidateClubStart.
      OPTIONAL { ?teammateClubStatement pq:P582 ?teammateClubEnd. }
      OPTIONAL { ?candidateClubStatement pq:P582 ?candidateClubEnd. }
      FILTER(?item != wd:${teammateQid}
        && (!BOUND(?teammateClubEnd) || ?teammateClubEnd >= ?candidateClubStart)
        && (!BOUND(?candidateClubEnd) || ?candidateClubEnd >= ?teammateClubStart))`);
  }
  if (intent.country) clauses.push(`?item wdt:P27 wd:${intent.country.qid}.`);
  if (intent.women) clauses.push("?item wdt:P21 wd:Q6581072.");
  if (clubQid && intent.era) {
    const nextYear = intent.era.end + 1;
    clauses.push(`?item p:P54 ?clubStatement. ?clubStatement ps:P54 wd:${clubQid}.
      OPTIONAL { ?clubStatement pq:P580 ?clubStart. }
      OPTIONAL { ?clubStatement pq:P582 ?clubEnd. }
      FILTER((!BOUND(?clubStart) || ?clubStart < "${nextYear}-01-01T00:00:00Z"^^xsd:dateTime)
        && (!BOUND(?clubEnd) || ?clubEnd >= "${intent.era.start}-01-01T00:00:00Z"^^xsd:dateTime))`);
  } else if (clubQid && intent.historicalClubMembership) {
    // "Club legends" means former as well as current players. The previous
    // default branch excluded every ended P54 tenure, so a historical prompt
    // could only discover the current squad (or no players at all).
    clauses.push(`?item p:P54 ?clubStatement. ?clubStatement ps:P54 wd:${clubQid}.`);
  } else if (clubQid) {
    // Plain "players of <club>" requests keep their current-roster semantics.
    clauses.push(`?item p:P54 ?clubStatement. ?clubStatement ps:P54 wd:${clubQid}. FILTER NOT EXISTS { ?clubStatement pq:P582 ?clubEnd. }`);
  }
  if (intent.position) {
    const patterns = { goalkeeper: "вратар|голкипер", defender: "защит|defend|defence|defense|centre.?back|center.?back|full.?back|left.?back|right.?back|wing.?back", midfielder: "полузащит|опорник|midfield", forward: "нападающ|форвард|striker|forward" };
    clauses.push(`FILTER((BOUND(?positionRu) && REGEX(LCASE(STR(?positionRu)), "${patterns[intent.position]}")) || (BOUND(?positionEn) && REGEX(LCASE(STR(?positionEn)), "${patterns[intent.position]}")))`);
  }
  if (intent.age !== null) {
    const range = exactAgeBirthRange(intent.age, now);
    if (range) clauses.push(`FILTER(?dob > "${range.after}T00:00:00Z"^^xsd:dateTime && ?dob < "${range.before}T23:59:59Z"^^xsd:dateTime)`);
  }
  return `SELECT DISTINCT ?item ?nameRu ?nameEn ?dob ?countryLabel ?positionRu ?image WHERE {
  ${clauses.join("\n  ")}
} LIMIT 100`;
}
function toDate(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const date = value.slice(0, 10);
  return Number.isNaN(Date.parse(date)) ? null : date;
}
export function parseWikidataResults(payload: unknown, intent: DiscoveryIntent, now = new Date()): DiscoveredPlayer[] {
  const bindings = (payload as { results?: { bindings?: Array<Record<string, { value?: string }>> } })?.results?.bindings;
  if (!Array.isArray(bindings)) return [];
  const out = new Map<string, DiscoveredPlayer>();
  for (const row of bindings) {
    const qid = (row.item?.value ?? "").match(/\/entity\/(Q[1-9][0-9]*)$/)?.[1];
    const name = row.nameRu?.value?.trim() || row.nameEn?.value?.trim();
    const bornOn = toDate(row.dob?.value);
    if (!qid || !name || name.length > 160) continue;
    if (intent.age !== null) {
      if (!bornOn) continue;
      const date = new Date(`${bornOn}T00:00:00Z`);
      let actualAge = now.getUTCFullYear() - date.getUTCFullYear();
      if (now.getUTCMonth() < date.getUTCMonth() ||
          (now.getUTCMonth() === date.getUTCMonth() && now.getUTCDate() < date.getUTCDate())) actualAge--;
      if (actualAge !== intent.age) continue;
    }
    const image = row.image?.value;
    const photoUrl = image?.startsWith("http://") || image?.startsWith("https://")
      ? `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(image.split("/").pop() ?? "")}`
      : null;
    out.set(qid, {
      qid, name, nameEn: row.nameEn?.value?.trim() || null, bornOn,
      country: row.countryLabel?.value?.trim() || intent.country?.label || null,
      positionRu: row.positionRu?.value?.trim() || null, photoUrl,
      women: intent.women, sourceUrl: `https://www.wikidata.org/wiki/${qid}`,
    });
  }
  return [...out.values()].slice(0, 50);
}
function normalizeClubName(value: string): string[] {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/)
    .filter((token) => ![
      "fc", "cf", "afc", "sc", "pfc", "club", "football", "soccer",
      "association", "the", "de", "del", "la", "el", "futbol",
    ].includes(token));
}
export function matchesClubEntity(
  query: string,
  entry: { id?: string; label?: string; description?: string },
): boolean {
  if (!/^Q[1-9][0-9]*$/.test(entry.id ?? "") ||
      !/football club|association football club|women.s football club/i.test(entry.description ?? "")) {
    return false;
  }
  const queryTokens = normalizeClubName(query);
  const labelTokens = normalizeClubName(entry.label ?? "");
  return queryTokens.length > 0 &&
    labelTokens.length === queryTokens.length &&
    labelTokens.every((token) => queryTokens.includes(token));
}
function normalizeEntityName(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}
async function resolvePlayerQid(query: string): Promise<string | null> {
  const url = new URL("https://www.wikidata.org/w/api.php");
  url.search = new URLSearchParams({ action: "wbsearchentities", search: query, language: "en", uselang: "en", type: "item", limit: "8", format: "json" }).toString();
  const payload = await fetchWikidataJson(
    url,
    { headers: { "User-Agent": "SherlockScholes/1.0 (football player discovery; contact via GitHub)" } },
    10_000,
    "wikidata_player_search_http",
  ) as { search?: Array<{ id?: string; label?: string; description?: string }> };
  const person = (payload.search ?? []).find((entry) =>
    /^Q[1-9][0-9]*$/.test(entry.id ?? "") &&
    normalizeEntityName(entry.label ?? "") === normalizeEntityName(query) &&
    /footballer|football player|association football/i.test(entry.description ?? "")
  );
  return person?.id ?? null;
}
async function resolveClubQid(query: string): Promise<string | null> {
  const url = new URL("https://www.wikidata.org/w/api.php");
  url.search = new URLSearchParams({ action: "wbsearchentities", search: query, language: "en", uselang: "en", type: "item", limit: "8", format: "json" }).toString();
  const payload = await fetchWikidataJson(
    url,
    { headers: { "User-Agent": "SherlockScholes/1.0 (football player discovery; contact via GitHub)" } },
    10_000,
    "wikidata_search_http",
  ) as { search?: Array<{ id?: string; label?: string; description?: string }> };
  const club = (payload.search ?? []).find((entry) => matchesClubEntity(query, entry));
  return club?.id ?? null;
}
export function aggregateGoalThresholdRows(
  rows: Array<{ card_id?: unknown; goals?: unknown }>,
  threshold: number,
  inclusive: boolean,
): Array<{ cardId: string; goals: number }> {
  const totals = new Map<string, number>();
  for (const row of rows) {
    if (typeof row.card_id !== "string" || !row.card_id) continue;
    const goals = Number(row.goals ?? 0);
    if (!Number.isFinite(goals) || goals < 0) continue;
    totals.set(row.card_id, (totals.get(row.card_id) ?? 0) + goals);
  }
  return [...totals.entries()]
    .map(([cardId, goals]) => ({ cardId, goals }))
    .filter((row) => inclusive ? row.goals >= threshold : row.goals > threshold)
    .sort((a, b) => b.goals - a.goals);
}
export function aggregateCompetitionRows(
  rows: Array<{ card_id?: unknown; goals?: unknown; apps?: unknown }>,
  threshold: { value: number; inclusive: boolean } | null,
): Array<{ cardId: string; goals: number; apps: number }> {
  const totals = new Map<string, { goals: number; apps: number }>();
  for (const row of rows) {
    if (typeof row.card_id !== "string" || !row.card_id) continue;
    const goals = Number(row.goals ?? 0);
    const apps = Number(row.apps ?? 0);
    if (!Number.isFinite(goals) || goals < 0 || !Number.isFinite(apps) || apps <= 0) continue;
    const total = totals.get(row.card_id) ?? { goals: 0, apps: 0 };
    total.goals += goals;
    total.apps += apps;
    totals.set(row.card_id, total);
  }
  return [...totals.entries()]
    .map(([cardId, total]) => ({ cardId, ...total }))
    .filter((row) => !threshold || (threshold.inclusive ? row.goals >= threshold.value : row.goals > threshold.value))
    .sort((a, b) => threshold ? b.goals - a.goals : b.apps - a.apps || b.goals - a.goals);
}
async function loadCompetitionStatRows(supabase: any, competitionId: string) {
  const rows: Array<{ card_id?: unknown; goals?: unknown; apps?: unknown }> = [];
  const pageSize = 1000;
  for (let offset = 0; offset < 10000; offset += pageSize) {
    const { data, error } = await supabase.from("player_season_stat").select("card_id,goals,apps")
      .eq("competition_id", competitionId).gt("apps", 0)
      .order("tm_player_id", { ascending: true }).order("season_id", { ascending: true })
      .order("club_id", { ascending: true }).range(offset, offset + pageSize - 1);
    if (error) throw new Error("player_stats_discovery_failed");
    if (!Array.isArray(data)) return null;
    rows.push(...data);
    if (data.length < pageSize) return rows;
  }
  return null;
}
async function discoverByCompetitionStats(supabase: any, intent: DiscoveryIntent) {
  const empty = { discovered: 0, created: 0, matched: 0, cardIds: [] as string[], constrained: true };
  if (intent.competitionId !== "GB1" || intent.teammateName ||
      intent.age !== null || intent.women || intent.country || intent.clubQuery || intent.position || intent.era) return empty;
  const data = await loadCompetitionStatRows(supabase, intent.competitionId);
  if (!data) return empty;
  const ranked = aggregateCompetitionRows(data, intent.goalThreshold);
  if (!ranked.length) return empty;
  const candidates = ranked.slice(0, 100);
  const { data: cards, error: cardsError } = await supabase.from("cards").select("id")
    .eq("active", true).eq("category", "player").in("id", candidates.map((row) => row.cardId));
  if (cardsError) throw new Error("player_stats_card_lookup_failed");
  const activeIds = new Set((cards ?? []).map((card: { id: string }) => card.id));
  const cardIds = candidates.filter((row) => activeIds.has(row.cardId)).map((row) => row.cardId);
  return { discovered: cardIds.length, created: 0, matched: cardIds.length, cardIds, constrained: true };
}
export async function fetchWikidataJson(
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs: number,
  errorPrefix: string,
  fetcher: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = fetch,
): Promise<unknown> {
  let lastError: unknown = new Error("wikidata_unavailable");

  // Entity Search and SPARQL both occasionally exceed their normal response
  // window. Retry exactly once with a 10s longer, still bounded timeout.
  for (let attempt = 0; attempt < 2; attempt++) {
    let response: Response;
    try {
      response = await fetcher(input, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs + attempt * 10_000),
      });
    } catch (error) {
      lastError = error;
      if (attempt === 1) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
      continue;
    }

    if (!response.ok) {
      const error = new Error(`${errorPrefix}_${response.status}`);
      if (attempt === 0 && (response.status === 429 || response.status >= 500)) {
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }
      throw error;
    }

    return await response.json();
  }

  throw lastError instanceof Error ? lastError : new Error("wikidata_unavailable");
}
export type SeasonPerformanceRow = {
  card_id: string;
  name: string;
  name_en: string | null;
  photo_url: string | null;
  country: string | null;
  position_ru: string | null;
  goals: number;
  assists: number;
  apps: number;
  minutes: number;
};

export type FootballPlayerDiscovery = {
  discovered: number;
  created: number;
  matched: number;
  cardIds: string[];
  constrained: boolean;
  seasonRanking?: SeasonPerformanceRow[];
};

async function discoverBySeasonPerformance(
  supabase: any,
  intent: DiscoveryIntent,
): Promise<FootballPlayerDiscovery> {
  const { data, error } = await supabase.rpc("rank_player_season_performance", {
    p_from_season: intent.era!.start,
    p_to_season: intent.era!.end,
    p_countries: intent.country?.storageCodes ?? null,
    p_position: intent.position,
    p_competition_id: intent.competitionId,
    p_women: intent.women,
    p_limit: 100,
  });
  if (error) throw new Error("player_season_performance_unavailable");
  const rows = Array.isArray(data) ? data as SeasonPerformanceRow[] : [];
  const verified = rows.filter((row) =>
    typeof row.card_id === "string" && row.card_id.length > 0 &&
    typeof row.name === "string" && row.name.length > 0 &&
    Number.isFinite(Number(row.goals)) && Number(row.goals) >= 0 &&
    Number.isFinite(Number(row.apps)) && Number(row.apps) > 0
  );
  return {
    discovered: verified.length,
    created: 0,
    matched: verified.length,
    cardIds: verified.map((row) => row.card_id),
    constrained: true,
    seasonRanking: verified,
  };
}

export async function discoverFootballPlayers(supabase: any, prompt: string): Promise<FootballPlayerDiscovery> {
  const intent = parseDiscoveryIntent(prompt);
  if (!intent) return { discovered: 0, created: 0, matched: 0, cardIds: [], constrained: false };
  const constrained = intent.age !== null || intent.women || intent.country !== null || intent.clubQuery !== null || intent.position !== null || intent.era !== null || intent.goalThreshold !== null || intent.competitionId !== null || intent.teammateName !== null;
  if (!constrained) return { discovered: 0, created: 0, matched: 0, cardIds: [], constrained: false };
  // Explicit historic years are performance questions, not current-player
  // discovery questions. Rank canonical season rows directly and do not let
  // the local model reorder the result by present-day fame.
  if (intent.era && !intent.clubQuery && intent.age === null &&
      (intent.country !== null || intent.position !== null || intent.competitionId !== null)) {
    return discoverBySeasonPerformance(supabase, intent);
  }
  if (intent.goalThreshold && !intent.competitionId) {
    return { discovered: 0, created: 0, matched: 0, cardIds: [], constrained: true };
  }
  if (intent.competitionId) return discoverByCompetitionStats(supabase, intent);
  let teammateQid: string | null = null;
  if (intent.teammateName) {
    teammateQid = await resolvePlayerQid(intent.teammateName);
    if (!teammateQid) return { discovered: 0, created: 0, matched: 0, cardIds: [], constrained: true };
  }
  let clubQid: string | null = null;
  if (intent.clubQuery) {
    clubQid = await resolveClubQid(intent.clubQuery);
    if (!clubQid) return { discovered: 0, created: 0, matched: 0, cardIds: [], constrained: true };
  }
  const query = buildPlayerDiscoveryQuery(intent, clubQid, new Date(), teammateQid);
  const wikidataResults = await fetchWikidataJson(
    "https://query.wikidata.org/sparql",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        "Accept": "application/sparql-results+json",
        "User-Agent": "SherlockScholes/1.0 (football player discovery; contact via GitHub)",
      },
      body: new URLSearchParams({ query, format: "json" }),
    },
    15_000,
    "wikidata_sparql_http",
  );
  const candidates = parseWikidataResults(wikidataResults, intent);
  let created = 0; let matched = 0; const cardIds = new Set<string>();
  for (let i = 0; i < candidates.length; i += 8) {
    await Promise.all(candidates.slice(i, i + 8).map(async (candidate) => {
      const { data: existing, error: lookupError } = await supabase.from("cards").select("id")
        .eq("wikidata_qid", candidate.qid).limit(1).maybeSingle();
      if (lookupError) throw new Error("canonical_card_lookup_failed");
      const { data, error } = await supabase.rpc("upsert_discovered_player_card", {
        p_wikidata_qid: candidate.qid, p_name: candidate.name, p_name_en: candidate.nameEn,
        p_born_on: candidate.bornOn, p_country: candidate.country, p_position_ru: candidate.positionRu,
        p_photo_url: candidate.photoUrl, p_tags: candidate.women ? ["women", "female", "footballer"] : ["footballer"],
        p_facts: { source: "wikidata", source_url: candidate.sourceUrl, verified_at: new Date().toISOString() },
      });
      if (error || !data) throw new Error("canonical_card_upsert_failed");
      cardIds.add(String(data));
      if (existing) matched++; else created++;
    }));
  }
  return { discovered: candidates.length, created, matched, cardIds: [...cardIds], constrained: true };
}
