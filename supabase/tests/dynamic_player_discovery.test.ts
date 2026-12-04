import { countryStorageValues, countryMatchesIntent } from "../functions/smart-deck-builder/intent.ts";
import { aggregateCompetitionRows, aggregateGoalThresholdRows, buildPlayerDiscoveryQuery, exactAgeBirthRange, fetchWikidataJson, matchesClubEntity, parseDiscoveryIntent, parseWikidataResults, discoverFootballPlayers } from "../functions/smart-deck-builder/discovery.ts";
import { careerYears, selectHistoricalClubPlayers } from "../functions/smart-deck-builder/historical.ts";
Deno.test("Wikidata source discovery retries one transient network timeout", async () => {
  let calls = 0;
  const result = await fetchWikidataJson(
    "https://query.wikidata.org/sparql",
    { method: "POST" },
    15_000,
    "wikidata_sparql_http",
    async () => {
      calls += 1;
      if (calls === 1) throw new DOMException("Signal timed out.", "TimeoutError");
      return new Response(JSON.stringify({ results: { bindings: [] } }), {
        status: 200,
        headers: { "Content-Type": "application/sparql-results+json" },
      });
    },
  );
  if (calls !== 2) throw new Error(`expected one bounded retry, got ${calls} calls`);
  if (!result || typeof result !== "object") throw new Error("successful retry returned no JSON result");
});

Deno.test("Wikidata source discovery retries transient 503 but does not retry client errors", async () => {
  let transientCalls = 0;
  const recovered = await fetchWikidataJson(
    "https://query.wikidata.org/sparql",
    { method: "POST" },
    15_000,
    "wikidata_sparql_http",
    async () => {
      transientCalls += 1;
      if (transientCalls === 1) return new Response("temporarily unavailable", { status: 503 });
      return new Response(JSON.stringify({ results: { bindings: [] } }), { status: 200 });
    },
  );
  if (transientCalls !== 2 || !recovered) throw new Error("transient 503 was not retried once");

  let clientCalls = 0;
  let clientError = "";
  try {
    await fetchWikidataJson(
      "https://query.wikidata.org/sparql",
      { method: "POST" },
      15_000,
      "wikidata_sparql_http",
      async () => {
        clientCalls += 1;
        return new Response("bad query", { status: 400 });
      },
    );
  } catch (error) {
    clientError = error instanceof Error ? error.message : String(error);
  }
  if (clientCalls !== 1 || clientError !== "wikidata_sparql_http_400") {
    throw new Error("non-retryable client errors must fail immediately");
  }
});

Deno.test("Russian women footballer request extracts country and gender", () => {
  const intent = parseDiscoveryIntent("Футболистки России");
  if (!intent?.women || intent.country?.qid !== "Q159") throw new Error("women/Russia intent missing");
  if (intent.age !== null) throw new Error("unexpected age filter");
});
Deno.test("young Rubin players constrain age and club", () => {
  const intent = parseDiscoveryIntent("16-летние игроки Рубина");
  if (intent?.age !== 16 || intent.clubQuery !== "FC Rubin Kazan") throw new Error("age/club intent missing");
  const query = buildPlayerDiscoveryQuery(intent, "Q123456", new Date("2026-10-18T12:00:00Z"));
  if (!query.includes("wd:Q123456") || !query.includes("wikibase:timePrecision") || !query.includes("FILTER(?dob")) throw new Error("source query misses constraints");
});
Deno.test("age range is date-aware", () => {
  const range = exactAgeBirthRange(16, new Date("2026-10-18T12:00:00Z"));
  if (range?.after !== "2009-10-18" || range.before !== "2010-10-18") throw new Error(JSON.stringify(range));
});
Deno.test("only real Wikidata player entities with stable QIDs are returned", () => {
  const intent = parseDiscoveryIntent("Футболистки России")!;
  const rows = parseWikidataResults({ results: { bindings: [
    { item: { value: "http://www.wikidata.org/entity/Q123" }, nameRu: { value: "Тестовая футболистка" }, nameEn: { value: "Test Footballer" }, dob: { value: "2000-01-01T00:00:00Z" }, countryLabel: { value: "Россия" }, image: { value: "http://commons.wikimedia.org/wiki/Special:FilePath/Test.jpg" } },
    { item: { value: "http://www.wikidata.org/entity/Q0" }, nameRu: { value: "Invalid QID" } },
  ] } }, intent, new Date("2026-10-18T12:00:00Z"));
  if (rows.length !== 1 || rows[0].qid !== "Q123" || !rows[0].photoUrl?.includes("Special:FilePath")) throw new Error("source validation failed");
});

Deno.test("historical club requests capture decade constraints", () => {
  const intent = parseDiscoveryIntent("Real Madrid legends 2000s");
  if (intent?.clubQuery !== "Real Madrid CF" || intent.era?.start !== 2000 || intent.era.end !== 2009) {
    throw new Error("historical club intent missing");
  }
  const query = buildPlayerDiscoveryQuery(intent, "Q123456", new Date("2026-10-18T12:00:00Z"));
  if (!query.includes("pq:P580") || !query.includes("pq:P582") || !query.includes("2000-01-01")) {
    throw new Error("historical club period is not enforced");
  }
});
Deno.test("Russian position-only prompts are discoverable", () => {
  const intent = parseDiscoveryIntent("Вратари России");
  if (intent?.position !== "goalkeeper" || intent.country?.qid !== "Q159") throw new Error("position/country intent missing");
});

Deno.test("English women's-player prompts and additional nationalities remain constrained", () => {
  const intent = parseDiscoveryIntent("women footballers from England");
  if (!intent?.women || intent.country?.qid !== "Q21") {
    throw new Error("English women's-player intent missing");
  }
  const brazil = parseDiscoveryIntent("Brazilian footballers");
  if (brazil?.country?.qid !== "Q155") throw new Error("Brazilian nationality intent missing");
});

Deno.test("English Wikidata position labels can satisfy explicit position filters", () => {
  const intent = parseDiscoveryIntent("Вратари России");
  if (!intent) throw new Error("goalkeeper intent missing");
  const query = buildPlayerDiscoveryQuery(intent, null, new Date("2026-10-18T12:00:00Z"));
  if (!query.includes('LANG(?positionEn) = "en"') || !query.includes("BOUND(?positionEn)")) {
    throw new Error("position filter only supports Russian Wikidata labels");
  }
});

Deno.test("additional club aliases resolve to canonical search labels", () => {
  const intent = parseDiscoveryIntent("Tottenham players");
  if (intent?.clubQuery !== "Tottenham Hotspur") throw new Error("Tottenham alias missing");
  const madrid = parseDiscoveryIntent("Игроки Атлетико Мадрид");
  if (madrid?.clubQuery !== "Atlético Madrid") throw new Error("Atletico Madrid alias missing");
});

Deno.test("EPL goal thresholds use verified competition statistics", () => {
  const intent = parseDiscoveryIntent("Игроки АПЛ с более чем 100 голами");
  if (intent?.goalThreshold?.value !== 100 || intent.goalThreshold.inclusive ||
      intent.competitionId !== "GB1" || intent.clubQuery !== null) {
    throw new Error("EPL goal-threshold intent missing or misclassified");
  }
  const strict = aggregateGoalThresholdRows([
    { card_id: "a", goals: 60 }, { card_id: "a", goals: 45 },
    { card_id: "b", goals: 100 }, { card_id: "c", goals: "invalid" },
  ], 100, false);
  if (strict.length !== 1 || strict[0].cardId !== "a" || strict[0].goals !== 105) {
    throw new Error("strict goal threshold aggregation failed");
  }
  const inclusive = aggregateGoalThresholdRows([
    { card_id: "a", goals: 60 }, { card_id: "a", goals: 45 },
    { card_id: "b", goals: 100 },
  ], 100, true);
  if (inclusive.length !== 2 || inclusive[1].cardId !== "b") {
    throw new Error("inclusive goal threshold aggregation failed");
  }
});

Deno.test("teammate queries require overlapping verified club tenures", () => {
  const intent = parseDiscoveryIntent("Футболисты, выступавшие вместе с Роналду");
  if (!intent || intent.teammateName !== "Cristiano Ronaldo" || intent.clubQuery !== null) {
    throw new Error("teammate intent was mistaken for a club query");
  }
  const query = buildPlayerDiscoveryQuery(intent, null, new Date("2026-10-18T12:00:00Z"), "Q11571");
  if (!query.includes("wd:Q11571 p:P54") || !query.includes("?sharedClub") ||
      !query.includes("?teammateClubStart") || !query.includes("?candidateClubStart") ||
      !query.includes("FILTER(?item != wd:Q11571")) {
    throw new Error("teammate query does not enforce overlapping club tenures");
  }
  if (!query.includes("OPTIONAL { ?item p:P569")) {
    throw new Error("missing birth date should not exclude a player when age is not requested");
  }
});

Deno.test("nationality constraints do not change Ronaldo identity resolution", () => {
  const intent = parseDiscoveryIntent("Brazilian footballers who played with Ronaldo");
  if (!intent || intent.teammateName !== "Cristiano Ronaldo" || intent.country?.qid !== "Q155") {
    throw new Error("nationality was mistaken for Ronaldo Nazário");
  }
});

Deno.test("Brazil country names and national adjectives are both recognized", () => {
  const fromBrazil = parseDiscoveryIntent("Players from Brazil");
  const adjective = parseDiscoveryIntent("Brazilian footballers");
  if (fromBrazil?.country?.qid !== "Q155" || adjective?.country?.qid !== "Q155") {
    throw new Error("Brazil nationality alias missing");
  }
});

Deno.test("English Premier League is not misread as English nationality", () => {
  const league = parseDiscoveryIntent("Players in the English Premier League");
  if (!league || league.competitionId !== "GB1" || league.country !== null || league.clubQuery !== null) {
    throw new Error("league intent was misclassified as nationality or club");
  }
  const rows = aggregateCompetitionRows([
    { card_id: "a", goals: 10, apps: 20 },
    { card_id: "a", goals: 5, apps: 10 },
    { card_id: "b", goals: 3, apps: 50 },
    { card_id: "c", goals: 2, apps: 0 },
  ], null);
  if (rows.length !== 2 || rows[0].cardId !== "b" || rows[0].apps !== 50 || rows[1].goals !== 15) {
    throw new Error("competition aggregate ranking failed");
  }
});


Deno.test("Real Madrid legends resolve the official Wikidata club label and include former players", () => {
  const intent = parseDiscoveryIntent("Легенды Реала");
  if (!intent || intent.clubQuery !== "Real Madrid CF" || !intent.historicalClubMembership) {
    throw new Error("Russian Real Madrid legends intent was not parsed");
  }
  if (!matchesClubEntity("Real Madrid CF", {
    id: "Q8682",
    label: "Real Madrid Club de Fútbol",
    description: "association football club in Madrid, Spain",
  })) {
    throw new Error("official Spanish Wikidata club label did not match the canonical alias");
  }
  const query = buildPlayerDiscoveryQuery(intent, "Q8682");
  if (!query.includes("?clubStatement ps:P54 wd:Q8682")) {
    throw new Error("club player-membership evidence missing");
  }
  if (query.includes("FILTER NOT EXISTS { ?clubStatement pq:P582 ?clubEnd.")) {
    throw new Error("historical legend query still excludes former players");
  }
});

Deno.test("plain club-player requests remain limited to current club members", () => {
  const intent = parseDiscoveryIntent("Игроки Реала");
  if (!intent || intent.clubQuery !== "Real Madrid CF" || intent.historicalClubMembership) {
    throw new Error("plain Real Madrid player intent changed semantics");
  }
  const query = buildPlayerDiscoveryQuery(intent, "Q8682");
  if (!query.includes("FILTER NOT EXISTS { ?clubStatement pq:P582 ?clubEnd.")) {
    throw new Error("current-roster query no longer excludes ended club tenures");
  }
});

Deno.test("club resolver rejects non-football entities with similar names", () => {
  if (matchesClubEntity("Real Madrid CF", {
    id: "Q6156263",
    label: "Category:Real Madrid CF",
    description: "Wikimedia category",
  })) {
    throw new Error("a Wikimedia category was accepted as a football club");
  }
});


Deno.test("explicit season year, season notation and year ranges are parsed generically", () => {
  const exact = parseDiscoveryIntent("Best French forwards 2009");
  if (exact?.country?.code !== "FR" || exact.position !== "forward" ||
      exact.era?.start !== 2009 || exact.era.end !== 2009) {
    throw new Error("country/position/exact-season intent missing");
  }
  const range = parseDiscoveryIntent("Best German forwards 2008-2010");
  if (range?.country?.code !== "DE" || range.position !== "forward" ||
      range.era?.start !== 2008 || range.era.end !== 2010) {
    throw new Error("year-range intent missing");
  }
  const season = parseDiscoveryIntent("Best Spanish strikers 2009/10");
  if (season?.country?.code !== "ES" || season.position !== "forward" ||
      season.era?.start !== 2009 || season.era.end !== 2009) {
    throw new Error("football-season notation missing");
  }
});

Deno.test("historical performance intent calls the season-stat ranking RPC with generic filters", async () => {
  let called = false;
  const rows = [
    { card_id: "card-a", name: "Forward A", name_en: "Forward A", photo_url: null, country: "FR", position_ru: "Нападающий", goals: 21, assists: 6, apps: 30, minutes: 2500 },
    { card_id: "card-b", name: "Forward B", name_en: "Forward B", photo_url: null, country: "FR", position_ru: "Нападающий", goals: 17, assists: 8, apps: 32, minutes: 2700 },
    { card_id: "card-c", name: "Forward C", name_en: "Forward C", photo_url: null, country: "FR", position_ru: "Нападающий", goals: 12, assists: 4, apps: 20, minutes: 1600 },
  ];
  const result = await discoverFootballPlayers({
    rpc: async (name: string, args: Record<string, unknown>) => {
      called = name === "rank_player_season_performance" &&
        args.p_from_season === 2009 && args.p_to_season === 2009 &&
        Array.isArray(args.p_countries) && (args.p_countries as string[]).includes("FR") &&
        args.p_position === "forward";
      return { data: rows, error: null };
    },
  }, "Лучшие нападающие Франции 2009 года");
  if (!called || result.seasonRanking?.length !== 3 ||
      result.cardIds.join(",") !== "card-a,card-b,card-c" || !result.constrained) {
    throw new Error("historical player request did not use verified season statistics");
  }
});

Deno.test("country filters include observed storage aliases without merging nations", () => {
  const england = countryStorageValues(["GB"]);
  if (!england.includes("GB") || !england.includes("GB-ENG") ||
      england.includes("GB-SCT") || england.includes("GB-WLS")) {
    throw new Error("England aliases must include England, not other UK nations");
  }
  const uk = countryStorageValues(["GB", "GB-SCT", "GB-WLS"]);
  if (!uk.includes("GB-SCT") || !uk.includes("GB-WLS")) {
    throw new Error("UK union-country filters lost Scotland or Wales");
  }
  const russia = countryStorageValues(["RU"]);
  if (!russia.includes("Россия") || !countryMatchesIntent("Россия", ["RU"])) {
    throw new Error("legacy localized Russian country rows were not normalized");
  }
  const germany = countryStorageValues(["DE"]);
  if (!germany.includes("Германия") || !countryMatchesIntent("Германия", ["DE"])) {
    throw new Error("legacy localized German country rows were not normalized");
  }
});

Deno.test("decades remain supported and birth years are not mistaken for performance seasons", () => {
  const decade = parseDiscoveryIntent("Best forwards from Brazil in the 2000s");
  if (decade?.country?.code !== "BR" || decade.position !== "forward" ||
      decade.era?.start !== 2000 || decade.era.end !== 2009) {
    throw new Error("decade intent regressed");
  }
  const birthYear = parseDiscoveryIntent("Footballers born in 2009");
  if (birthYear?.era !== null) throw new Error("birth year was parsed as a performance season");
});

Deno.test("Russian decade notation constrains Real Madrid legends to the 2000s", () => {
  const intent = parseDiscoveryIntent("Легенды Реала «2000-х»");
  if (!intent || intent.clubQuery !== "Real Madrid CF" ||
      !intent.historicalClubMembership ||
      intent.era?.start !== 2000 || intent.era.end !== 2009) {
    throw new Error("Russian Real Madrid decade intent was not parsed");
  }
  const query = buildPlayerDiscoveryQuery(intent, "Q8682");
  if (!query.includes("2000-01-01") || !query.includes("2010-01-01")) {
    throw new Error("Russian decade was not applied to the historical club query");
  }
});

Deno.test("historical club deck selection requires exact club and overlapping dated tenure", () => {
  const rows = [
    { id: "beckham", name: "David Beckham", category: "player", fame: 100,
      legend_career: { clubs: [{ club: "Реал Мадрид", club_en: "Real Madrid Club de Fútbol", years: "2003–2007" }] } },
    { id: "zidane", name: "Zinedine Zidane", category: "player", fame: 100,
      legend_career: { clubs: [{ club: "Real Madrid CF", years: "2001-2006" }] } },
    { id: "casillas", name: "Iker Casillas", category: "player", fame: 96,
      legend_career: { clubs: [{ club: "Реал Мадрид", years: "1999–2015" }] } },
    { id: "castilla", name: "Academy player", category: "player", fame: 99,
      legend_career: { clubs: [{ club: "Real Madrid Castilla", years: "2003–2008" }] } },
    { id: "barcelona", name: "Barcelona player", category: "player", fame: 99,
      legend_career: { clubs: [{ club: "FC Barcelona", years: "2003–2008" }] } },
    { id: "too-early", name: "Old Madrid player", category: "player", fame: 98,
      legend_career: { clubs: [{ club: "Real Madrid", years: "1990–1999" }] } },
    { id: "undated", name: "Undated Madrid player", category: "player", fame: 97,
      legend_career: { clubs: [{ club: "Real Madrid", years: "" }] } },
    { id: "beckham", name: "David Beckham duplicate", category: "player", fame: 1,
      legend_career: { clubs: [{ club: "Real Madrid", years: "2003–2007" }] } },
  ];
  const selected = selectHistoricalClubPlayers(rows, "Real Madrid CF", { start: 2000, end: 2009 }, 20);
  const ids = selected.map((row) => row.id);
  if (ids.length !== 3 || !ids.includes("beckham") || !ids.includes("zidane") || !ids.includes("casillas")) {
    throw new Error("exact club/date overlap selection failed: " + ids.join(","));
  }
  if (ids.some((id) => ["castilla", "barcelona", "too-early", "undated"].includes(id))) {
    throw new Error("unrelated club or era card was included");
  }
});

Deno.test("historical club selection preserves existing active deck cards first and obeys target size", () => {
  const existing = { id: "existing", name: "Existing player", category: "player", fame: 1, legend_career: { clubs: [] } };
  const rows = Array.from({ length: 5 }, (_, i) => ({
    id: "madrid-" + i, name: "Madrid player " + i, category: "player", fame: 100 - i,
    legend_career: { clubs: [{ club: "Real Madrid", years: "2000–2009" }] },
  }));
  const selected = selectHistoricalClubPlayers(rows, "Real Madrid CF", { start: 2000, end: 2009 }, 3, [existing]);
  if (selected.length !== 3 || selected[0].id !== "existing" ||
      selected[1].id !== "madrid-0" || selected[2].id !== "madrid-1") {
    throw new Error("existing deck preservation or target size failed");
  }
});

Deno.test("career year ranges reject malformed and undated records", () => {
  const current = careerYears("2018–", 2026);
  if (current?.start !== 2018 || current.end !== 2026) throw new Error("open-ended career range failed");
  if (careerYears("1–2012", 2026) !== null || careerYears("", 2026) !== null) {
    throw new Error("malformed or undated career range was accepted");
  }
});
