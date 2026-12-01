import { aggregateCompetitionRows, aggregateGoalThresholdRows, buildPlayerDiscoveryQuery, careerLabelsForClub, discoverByCanonicalClubCareer, exactAgeBirthRange, matchesClubEntity, parseDiscoveryIntent, parseWikidataResults } from "../functions/smart-deck-builder/discovery.ts";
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


Deno.test("Real Madrid legend requests use the curated canonical career catalogue first", async () => {
  const intent = parseDiscoveryIntent("Легенды Реала");
  if (!intent) throw new Error("Real Madrid legend intent missing");
  const calls: Array<{ table: string; selected: string; filters: unknown[]; order: unknown; limit: number }> = [];
  const supabase = {
    from(table: string) {
      const call: { table: string; selected: string; filters: unknown[]; order: unknown; limit: number } = {
        table, selected: "", filters: [], order: null, limit: 0,
      };
      calls.push(call);
      const query = {
        select(value: string) { call.selected = value; return query; },
        eq(key: string, value: unknown) { call.filters.push(["eq", key, value]); return query; },
        contains(key: string, value: unknown) { call.filters.push(["contains", key, value]); return query; },
        order(key: string, value: unknown) { call.order = [key, value]; return query; },
        limit(value: number) { call.limit = value; return Promise.resolve({
          data: [
            { id: "legend-zidane", fame: 100 },
            { id: "legend-casillas", fame: 94 },
            { id: "legend-puskas", fame: 95 },
          ],
          error: null,
        }); },
      };
      return query;
    },
  };
  if (careerLabelsForClub(intent.clubQuery ?? "").join() !== "Real Madrid Club de Fútbol") {
    throw new Error("Real Madrid canonical career label is missing");
  }
  const result = await discoverByCanonicalClubCareer(supabase, intent);
  if (!result || result.cardIds.length !== 3 || !result.constrained || result.created !== 0) {
    throw new Error("local canonical club-career discovery failed");
  }
  if (result.cardIds.join() !== "legend-zidane,legend-puskas,legend-casillas") {
    throw new Error("career cards are not ranked by curated fame");
  }
  if (calls.length !== 1 || calls[0].table !== "cards" || calls[0].selected !== "id,fame" ||
      calls[0].limit !== 250 ||
      !calls[0].filters.some((f) => JSON.stringify(f) === JSON.stringify(["eq", "active", true])) ||
      !calls[0].filters.some((f) => JSON.stringify(f) === JSON.stringify(["eq", "category", "player"])) ||
      !calls[0].filters.some((f) => JSON.stringify(f) === JSON.stringify([
        "contains", "legend_career", { clubs: [{ club_en: "Real Madrid Club de Fútbol" }] },
      ]))) {
    throw new Error("career catalogue query is not active-player scoped and source-specific");
  }
});

Deno.test("canonical career lookup does not claim unsupported club aliases", () => {
  if (careerLabelsForClub("Unknown Football Club").length !== 0) {
    throw new Error("unknown club was mapped to an unverified career label");
  }
});
