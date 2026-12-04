import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { categoryIntent, countryIntent, countryStorageValues, matchesExplicitIntent, positionIntent } from "./intent.ts";
import { discoverFootballPlayers, parseDiscoveryIntent, type SeasonPerformanceRow } from "./discovery.ts";
import { discoverCityFootballCards } from "./cityfootball.ts";
import { selectHistoricalClubPlayers } from "./historical.ts";
import { buildVerifiedCatalogFallback, isRecoverableDeckWorkerError } from "./recovery.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

interface CardRow {
  id: string;
  name: string;
  name_en: string | null;
  photo_url: string | null;
  category: string;
  country: string | null;
  position_ru: string | null;
  fame: number | null;
  tags: string[] | null;
  legend_career: { clubs?: Array<{ club?: string; years?: string }> } | null;
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...CORS, "Content-Type": "application/json" },
});

const clean = (value: unknown, max: number) =>
  typeof value === "string" ? value.replace(/[<>]/g, "").trim().slice(0, max) : "";
function parseModelJson(value: string): Record<string, unknown> | null {
  const trimmed = value.trim().replace(/^\`\`\`(?:json)?\s*/i, "").replace(/\s*\`\`\`$/, "");
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function loadCatalog(supabase: any, prompt: string, currentIds: string[], targetCardCount: number) {
  const fields = "id,name,name_en,photo_url,category,country,position_ru,fame,tags,legend_career";
  const nonPlayerCategories = [
    "term", "referee", "coach", "stadium", "club_nickname",
    "commentator", "position", "woman", "derby", "trophy", "era",
  ];
  const position = positionIntent(prompt);
  const countries = countryIntent(prompt);
  const category = categoryIntent(prompt);
  const womenRequested = /футболистк|женщин[а-яё]*\s+футбол|женск[а-яё]*\s+футбол|women'?s football|female players?|women players?/i.test(prompt);
  const countryCategories = countries
    ? (womenRequested ? ["player", "woman"] : [category ?? "player"])
    : [];
  const countryResult = countries
    ? supabase.from("cards").select(fields).eq("active", true)
        .in("country", countryStorageValues(countries)).in("category", countryCategories)
        .order("fame", { ascending: false, nullsFirst: false }).limit(1000)
    : Promise.resolve({ data: [], error: null });
  const [countryRows, playersRows, clubsRows, positionRows, positionTagRows, ...categoryResults] = await Promise.all([
    countryResult,
    supabase.from("cards").select(fields).eq("active", true).eq("category", "player")
      .order("fame", { ascending: false, nullsFirst: false }).limit(250),
    supabase.from("cards").select(fields).eq("active", true).eq("category", "club")
      .order("fame", { ascending: false, nullsFirst: false }).limit(250),
    position
      ? supabase.from("cards").select(fields).eq("active", true).eq("category", "player")
          .or(position.pattern).limit(600)
      : Promise.resolve({ data: [], error: null }),
    position
      ? supabase.from("cards").select(fields).eq("active", true).eq("category", "player")
          .overlaps("tags", position.tags).limit(300)
      : Promise.resolve({ data: [], error: null }),
    ...nonPlayerCategories.map((cardCategory) => supabase.from("cards").select(fields)
      .eq("active", true).eq("category", cardCategory).order("name", { ascending: true }).limit(80)),
  ]);
  if (countryRows.error || playersRows.error || clubsRows.error || positionRows.error || positionTagRows.error ||
      categoryResults.some((result) => result.error)) throw new Error("catalog_unavailable");

  const tokens = [...new Set(prompt.split(/[^\p{L}\p{N}]+/u).filter((x) => x.length >= 3))].slice(0, 8);
  let named: CardRow[] = [];
  if (tokens.length) {
    const clauses = tokens.flatMap((token) => {
      const safe = token.replace(/[(),.%_\\]/g, "");
      return safe ? [`name.ilike.%${safe}%,name_en.ilike.%${safe}%`] : [];
    });
    if (clauses.length) {
      const { data, error } = await supabase.from("cards").select(fields)
        .eq("active", true).or(clauses.join(",")).limit(160);
      if (!error && data) named = data as CardRow[];
    }
  }

  const ids = [...new Set(currentIds)].filter((id) => typeof id === "string").slice(0, targetCardCount);
  let current: CardRow[] = [];
  if (ids.length) {
    const { data, error } = await supabase.from("cards").select(fields)
      .eq("active", true).in("id", ids);
    if (!error && data) current = data as CardRow[];
  }

  const byId = new Map<string, CardRow>();
  for (const row of [
    // Existing selections must survive a new search and must not be crowded
    // out by the bounded candidate catalog.
    ...current,
    // Explicit country candidates are inserted first so the saved 1,700-row
    // allowlist cannot crowd out the requested nation with global popularity.
    ...(countryRows.data ?? []) as CardRow[],
    ...(positionRows.data ?? []) as CardRow[],
    ...(positionTagRows.data ?? []) as CardRow[],
    ...(playersRows.data ?? []) as CardRow[],
    ...(clubsRows.data ?? []) as CardRow[],
    ...categoryResults.flatMap((result) => (result.data ?? []) as CardRow[]),
    ...named,
  ]) byId.set(row.id, row);
  return [...byId.values()].slice(0, 1700);
}

async function loadHistoricalClubDeck(
  supabase: any,
  prompt: string,
  currentIds: string[],
  targetCardCount: number,
): Promise<CardRow[] | null> {
  const intent = parseDiscoveryIntent(prompt);
  if (!intent?.clubQuery || (!intent.era && !intent.historicalClubMembership)) return null;

  const fields = "id,name,name_en,photo_url,category,country,position_ru,fame,tags,legend_career";
  const catalog: CardRow[] = [];
  const pageSize = 1000;
  for (let offset = 0; offset < 10000; offset += pageSize) {
    const { data, error } = await supabase.from("cards").select(fields)
      .eq("active", true).eq("category", "player").not("legend_career", "is", null)
      .order("fame", { ascending: false, nullsFirst: false })
      .order("id", { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) {
      console.error("[smart-deck-builder] historical career catalog failed", error.message);
      throw new Error("historical_catalog_unavailable");
    }
    const page = (data ?? []) as CardRow[];
    catalog.push(...page);
    if (page.length < pageSize) break;
  }

  const ids = [...new Set(currentIds)].slice(0, targetCardCount);
  let currentCards: CardRow[] = [];
  if (ids.length) {
    const { data, error } = await supabase.from("cards").select(fields)
      .eq("active", true).eq("category", "player").in("id", ids);
    if (error) {
      console.error("[smart-deck-builder] current deck card lookup failed", error.message);
      throw new Error("catalog_unavailable");
    }
    const byId = new Map<string, CardRow>((data ?? []).map((card: CardRow) => [card.id, card]));
    currentCards = ids.flatMap((id) => {
      const card = byId.get(id);
      return card ? [card] : [];
    });
  }

  const selected = selectHistoricalClubPlayers(
    catalog,
    intent.clubQuery,
    intent.era,
    targetCardCount,
    currentCards,
  );
  const currentSet = new Set(currentCards.map((card) => card.id));
  const verified = selected.filter((card) =>
    currentSet.has(card.id) || matchesExplicitIntent(card, prompt)
  );
  return verified.length >= 3 ? verified : null;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ error: "server_not_configured" }, 503);

  try {
    const body = await req.json();
    const initData = typeof body?.init_data === "string" ? body.init_data.slice(0, 4096) : "";
    if (!initData) return json({ error: "telegram_auth_required" }, 401);

    const supabase = createClient(SUPABASE_URL, SERVICE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: playerId, error: authError } = await supabase.rpc("tg_validate_init_data", {
      p_init_data: initData,
    });
    if (authError) {
      console.error("[smart-deck-builder] Telegram validation RPC failed", authError.message);
      return json({ error: "telegram_auth_unavailable" }, 503);
    }
    if (!playerId) return json({ error: "telegram_auth_invalid" }, 401);

    const { data: player, error: playerError } = await supabase.from("players")
      .select("id").eq("id", playerId).maybeSingle();
    if (playerError) {
      console.error("[smart-deck-builder] player lookup failed", playerError.code, playerError.message);
      return json({ error: "player_lookup_unavailable" }, 503);
    }
    if (!player) return json({ error: "player_not_found" }, 403);

    // Polling is owner-scoped and does not consume another quota unit.
    const requestedJobId = clean(body?.job_id, 80);
    if (requestedJobId) {
      const { data: job, error: jobError } = await supabase.from("local_ai_jobs")
        .select("id,status,payload,result,error_code")
        .eq("id", requestedJobId)
        .eq("kind", "smart_deck_build")
        .eq("owner_telegram_id", playerId)
        .maybeSingle();
      if (jobError) {
        console.error("[smart-deck-builder] job lookup failed", jobError.message);
        return json({ error: "job_lookup_unavailable" }, 503);
      }
      if (!job) return json({ error: "job_not_found" }, 404);
      if (job.status === "queued" || job.status === "running") {
        // Recover an already-enqueued historical club request synchronously.
        // This lets a client still polling an old job receive verified cards
        // even when the external queue consumer never started.
        const pending = (job.payload ?? {}) as Record<string, unknown>;
        const pendingPrompt = clean(pending.prompt, 1000);
        const pendingTargetCount = Number.isInteger(pending.target_card_count)
          ? Math.min(100, Math.max(3, pending.target_card_count as number))
          : 20;
        const pendingCurrentIds = Array.isArray(pending.current_card_ids)
          ? pending.current_card_ids.filter((id): id is string => typeof id === "string").slice(0, pendingTargetCount)
          : [];
        if (pendingPrompt.length >= 3) {
          const recoveredCards = await loadHistoricalClubDeck(
            supabase, pendingPrompt, pendingCurrentIds, pendingTargetCount,
          );
          if (recoveredCards) {
            const era = parseDiscoveryIntent(pendingPrompt)?.era;
            const period = era ? ` в ${era.start}–${era.end} годах` : "";
            const pendingLanguage = pending.language === "en" ? "en" : "ru";
            return json({
              status: "completed",
              job_id: job.id,
              title: pendingPrompt,
              message: pendingLanguage === "ru"
                ? `Готово: ${recoveredCards.length} карточек подобраны по подтверждённой истории выступлений за клуб${period}.`
                : `Done: ${recoveredCards.length} cards matched verified club-career records${period}.`,
              cards: recoveredCards.map((card) => ({
                id: card.id,
                name: card.name,
                name_en: card.name_en,
                photo_url: card.photo_url,
                category: card.category,
              })),
            });
          }
        }
        return json({ status: job.status, job_id: job.id });
      }
      if (job.status !== "completed") {
        const failedPayload = (job.payload ?? {}) as Record<string, unknown>;
        const failedPrompt = clean(failedPayload.prompt, 1000);
        const failedLanguage = failedPayload.language === "en" ? "en" : "ru";
        const failedTarget = Number.isInteger(failedPayload.target_card_count)
          ? Math.min(100, Math.max(3, failedPayload.target_card_count as number))
          : 20;
        const failedCurrentIds = Array.isArray(failedPayload.current_card_ids)
          ? failedPayload.current_card_ids
            .filter((id): id is string => typeof id === "string")
            .slice(0, failedTarget)
          : [];
        const failedCatalog = Array.isArray(failedPayload.catalog)
          ? failedPayload.catalog
          : [];

        // Recover only known local-model timeout/truncated-JSON failures.
        // A club/era request must use canonical historical career rows rather
        // than a general catalogue fallback, so the returned deck preserves
        // explicit club-membership and season-overlap constraints.
        if (isRecoverableDeckWorkerError(job.error_code)) {
          try {
            const historicalCards = await loadHistoricalClubDeck(
              supabase,
              failedPrompt,
              failedCurrentIds,
              failedTarget,
            );
            if (historicalCards && historicalCards.length >= 3) {
              const selectionMessage = failedLanguage === "ru"
                ? `Локальная модель не завершила подбор. Восстановлены ${historicalCards.length} карточек по проверенной истории клуба и периоду; проверь состав.`
                : `The local model did not finish ranking. ${historicalCards.length} cards were recovered from verified club-career and era records; review the selection.`;
              return json({
                status: "completed",
                job_id: job.id,
                title: failedPrompt.slice(0, 70) || (failedLanguage === "ru" ? "Моя футбольная колода" : "My football deck"),
                message: selectionMessage,
                selection_mode: "verified_history_fallback",
                cards: historicalCards.map((card) => ({
                  id: card.id,
                  name: card.name,
                  name_en: card.name_en,
                  photo_url: card.photo_url,
                  category: card.category,
                })),
              });
            }
          } catch (error) {
            console.error(
              "[smart-deck-builder] failed-job historical recovery lookup failed",
              error instanceof Error ? error.message : "unknown_error",
            );
            return json({ status: "failed", error: "historical_catalog_unavailable" }, 503);
          }
        }

        // Generic fallback is still bounded by the job's original saved IDs
        // and active canonical cards. It never invents or revives an ID.
        if (isRecoverableDeckWorkerError(job.error_code) && failedCatalog.length >= 3) {
          const candidateIds = [...new Set(failedCatalog.flatMap((entry) => {
            if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
            const id = (entry as Record<string, unknown>).id;
            return typeof id === "string" && id.length > 0 ? [id] : [];
          }))].slice(0, 100);
          if (candidateIds.length >= 3) {
            const recoveryFields = "id,name,name_en,photo_url,category,country,position_ru,tags";
            const { data: canonicalRows, error: recoveryError } = await supabase
              .from("cards")
              .select(recoveryFields)
              .eq("active", true)
              .in("id", candidateIds);
            if (recoveryError) {
              console.error("[smart-deck-builder] failed-job catalog recovery lookup failed", recoveryError.message);
              return json({ status: "failed", error: "catalog_unavailable" }, 503);
            }
            const recoveredCards = buildVerifiedCatalogFallback(
              failedCatalog,
              canonicalRows ?? [],
              failedPrompt,
              failedCurrentIds,
              failedTarget,
            );
            if (recoveredCards.length >= 3) {
              const selectionMessage = failedLanguage === "ru"
                ? `Локальная модель не завершила подбор. Выбрано ${recoveredCards.length} карточек из сохранённого проверенного каталога; проверь соответствие запросу.`
                : `The local model did not finish ranking. ${recoveredCards.length} cards were selected from the saved verified catalog; review the match to your request.`;
              return json({
                status: "completed",
                job_id: job.id,
                title: failedPrompt.slice(0, 70) || (failedLanguage === "ru" ? "Моя футбольная колода" : "My football deck"),
                message: selectionMessage,
                selection_mode: "verified_catalog_fallback",
                cards: recoveredCards.map((card) => ({
                  id: card.id,
                  name: card.name,
                  name_en: card.name_en,
                  photo_url: card.photo_url,
                  category: card.category,
                })),
              });
            }
          }
        }
        return json({ status: "failed", error: job.error_code || "deck_build_failed" }, 502);
      }

      const payload = (job.payload ?? {}) as Record<string, unknown>;
      const result = (job.result ?? {}) as Record<string, unknown>;
      const prompt = clean(payload.prompt, 1000);
      const targetCardCount = Number.isInteger(payload.target_card_count)
        ? Math.min(100, Math.max(3, payload.target_card_count as number))
        : 20;
      const savedCatalog = Array.isArray(payload.catalog) ? payload.catalog as CardRow[] : [];
      const allowedIds = new Set(savedCatalog.map((card) => card.id));
      const proposedIds = Array.isArray(result.card_ids) ? result.card_ids : [];
      const selectedIds = [...new Set(proposedIds.filter((id): id is string =>
        typeof id === "string" && allowedIds.has(id)))].slice(0, targetCardCount);
      if (selectedIds.length < 3) {
        return json({ status: "failed", error: "not_enough_cards" }, 422);
      }

      // Re-read the canonical cards after local inference. A model can rank
      // cards; it cannot revive a disabled card or fabricate a canonical row.
      const fields = "id,name,name_en,photo_url,category,country,position_ru,tags";
      const { data: currentRows, error: cardsError } = await supabase.from("cards")
        .select(fields).eq("active", true).in("id", selectedIds);
      if (cardsError) return json({ status: "failed", error: "catalog_unavailable" }, 503);
      type SelectedCard = Pick<CardRow, "id" | "name" | "name_en" | "photo_url" | "category" | "country" | "position_ru" | "tags">;
      const byId = new Map<string, SelectedCard>(
        (currentRows ?? []).map((card: SelectedCard): [string, SelectedCard] => [card.id, card]),
      );
      const verified = selectedIds.map((id) => byId.get(id))
        .filter((card): card is SelectedCard => Boolean(card && matchesExplicitIntent(card, prompt)));
      if (verified.length < 3) {
        return json({ status: "failed", error: "not_enough_cards" }, 422);
      }
      return json({
        status: "completed",
        title: clean(result.title, 70) || (payload.language === "ru" ? "Моя футбольная колода" : "My football deck"),
        message: clean(result.message, 300) || (payload.language === "ru"
          ? `Готово. В колоду вошло карточек: ${verified.length}.`
          : `Done. Your deck contains ${verified.length} cards.`),
        cards: verified.map((card) => ({
          id: card.id,
          name: card.name,
          name_en: card.name_en,
          photo_url: card.photo_url,
          category: card.category,
        })),
      });
    }

    const prompt = clean(body?.prompt, 1000);
    const language = body?.language === "en" ? "en" : "ru";
    const targetCardCount = Number.isInteger(body?.target_card_count)
      ? Math.min(100, Math.max(3, body.target_card_count as number))
      : 20;
    const currentIds = Array.isArray(body?.current_card_ids)
      ? body.current_card_ids.filter((id: unknown): id is string => typeof id === "string").slice(0, targetCardCount)
      : [];
    if (prompt.length < 3) return json({ error: "prompt_required" }, 400);


    // Deterministic historical-club requests use canonical local career
    // evidence directly. They do not need a model call or a queue consumer.
    // This path is before the AI quota so a previous provider/worker failure
    // does not consume another attempt.
    const historicalCards = await loadHistoricalClubDeck(
      supabase, prompt, currentIds, targetCardCount,
    );
    if (historicalCards) {
      const era = parseDiscoveryIntent(prompt)?.era;
      const period = era ? ` в ${era.start}–${era.end} годах` : "";
      return json({
        title: prompt,
        message: language === "ru"
          ? `Готово: ${historicalCards.length} карточек подобраны по подтверждённой истории выступлений за клуб${period}.`
          : `Done: ${historicalCards.length} cards matched verified club-career records${period}.`,
        cards: historicalCards.map((card) => ({
          id: card.id,
          name: card.name,
          name_en: card.name_en,
          photo_url: card.photo_url,
          category: card.category,
        })),
      });
    }

    const { data: allowed, error: quotaError } = await supabase.rpc("consume_smart_deck_builder_quota", {
      p_player_id: playerId,
    });
    if (quotaError) {
      console.error("[smart-deck-builder] quota RPC failed", quotaError.message);
      return json({ error: "quota_unavailable" }, 503);
    }
    if (allowed !== true) return json({ error: "rate_limited" }, 429);

    let discoveredCardIds: string[] = [];
    let cityFootballImport = false;
    let discoveryConstrained = false;
    let discoveryUnavailable = false;
    let seasonRanking: SeasonPerformanceRow[] | null = null;
    try {
      const cityFootball = await discoverCityFootballCards(supabase, prompt);
      if (cityFootball) {
        cityFootballImport = true;
        discoveredCardIds = cityFootball.cardIds;
        discoveryConstrained = true;
        console.info("[smart-deck-builder] CityFootball source-backed import", {
          discovered: cityFootball.cardIds.length,
          created: cityFootball.created,
        });
      } else {
        const discovery = await discoverFootballPlayers(supabase, prompt);
        discoveredCardIds = discovery.cardIds;
        discoveryConstrained = discovery.constrained;
        seasonRanking = discovery.seasonRanking ?? null;
        if (discovery.discovered > 0) {
          console.info("[smart-deck-builder] source-backed discovery", {
            discovered: discovery.discovered,
            created: discovery.created,
            matched: discovery.matched,
          });
        }
      }
    } catch (discoveryError) {
      discoveryUnavailable = true;
      console.error("[smart-deck-builder] source-backed player discovery unavailable",
        discoveryError instanceof Error ? discoveryError.message : "unknown");
    }

    if (discoveryConstrained && discoveryUnavailable) {
      return json({ error: "player_discovery_unavailable" }, 503);
    }
    if (discoveryConstrained && discoveredCardIds.length < 3) {
      return json({
        error: "not_enough_cards",
        message: language === "ru"
          ? "Не удалось подтвердить достаточно футболистов по этим условиям. Уточни запрос."
          : "Not enough verified players matched these criteria. Refine the request.",
      }, 422);
    }

    // Historical season requests have already been ranked using canonical
    // Transfermarkt season totals. Return that order directly: local inference
    // must not replace goals/assists ranking with current fame or popularity.
    if (seasonRanking) {
      const ranked = seasonRanking.slice(0, targetCardCount);
      if (ranked.length < 3) {
        return json({
          error: "not_enough_cards",
          message: language === "ru"
            ? "В базе пока недостаточно подтверждённой сезонной статистики для этих условий."
            : "There are not enough verified season-stat records for these criteria.",
        }, 422);
      }
      const era = parseDiscoveryIntent(prompt)?.era ?? null;
      const period = !era
        ? "specified period"
        : era.start === era.end
          ? String(era.start)
          : `${era.start}–${era.end}`;
      // Keep any already selected cards when this query is used to extend
      // an existing deck. If a selected card also matches the period, retain
      // its verified season metrics instead of emitting it twice.
      const currentRowsResult = currentIds.length
        ? await supabase.from("cards")
            .select("id,name,name_en,photo_url,category")
            .eq("active", true)
            .in("id", currentIds)
        : { data: [], error: null };
      if (currentRowsResult.error) return json({ error: "catalog_unavailable" }, 503);
      const cardsById = new Map<string, Record<string, unknown>>();
      for (const row of currentRowsResult.data ?? []) {
        cardsById.set(row.id, {
          id: row.id,
          name: row.name,
          name_en: row.name_en,
          photo_url: row.photo_url,
          category: row.category,
        });
      }
      for (const card of ranked) {
        cardsById.set(card.card_id, {
          id: card.card_id,
          name: card.name,
          name_en: card.name_en,
          photo_url: card.photo_url,
          category: "player",
          season_stats: {
            goals: card.goals,
            assists: card.assists,
            apps: card.apps,
            minutes: card.minutes,
          },
        });
      }
      const selectedCards: Record<string, unknown>[] = [];
      const selectedIds = new Set<string>();
      for (const id of currentIds) {
        const card = cardsById.get(id);
        if (card && !selectedIds.has(id)) {
          selectedIds.add(id);
          selectedCards.push(card);
        }
      }
      for (const card of ranked) {
        if (!selectedIds.has(card.card_id)) {
          selectedIds.add(card.card_id);
          selectedCards.push(cardsById.get(card.card_id)!);
        }
      }

      return json({
        title: prompt.slice(0, 70),
        message: language === "ru"
          ? `Подборка за сезонный период ${period}. Порядок: голы, передачи, минуты и матчи по данным Transfermarkt.`
          : `Season ranking for ${period}. Ordered by goals, assists, minutes and appearances from Transfermarkt data.`,
        selection_mode: "verified_season_statistics",
        cards: selectedCards.slice(0, targetCardCount),
      });
    }

    let catalog = await loadCatalog(supabase, prompt, [...discoveredCardIds, ...currentIds], targetCardCount);
    if (discoveryConstrained) {
      const discoveredIds = new Set(discoveredCardIds);
      const currentIdSet = new Set(currentIds);
      // A prompt that adds a source-discovered player must not silently erase
      // the manager's existing deck. Existing IDs remain canonical and are
      // still subject to the same category/position validation below.
      catalog = catalog.filter((card) =>
        discoveredIds.has(card.id) || currentIdSet.has(card.id)
      );
    }
    if (catalog.length < 3) return json({ error: "catalog_unavailable" }, 503);

    // A verified team roster import does not need semantic inference.
    if (cityFootballImport) {
      // Preserve the host's current selection when importing source-backed
      // CityFootball players into an existing deck. Keep the existing IDs first,
      // then append newly discovered cards up to the requested deck size.
      const selectedIds = [...new Set([...currentIds, ...discoveredCardIds])].slice(0, targetCardCount);
      const cardsById = new Map(catalog.map((card) => [card.id, card]));
      const cards = selectedIds.flatMap((id) => {
        const card = cardsById.get(id);
        return card ? [{
          id: card.id, name: card.name, name_en: card.name_en,
          photo_url: card.photo_url, category: card.category,
        }] : [];
      });
      if (cards.length >= 3) {
        const title = cards.find((card) => card.category === "club")?.name ?? "CityFootball";
        return json({
          title,
          message: language === "ru" ? `Готово: ${cards.length} карточек` : `Ready: ${cards.length} cards`,
          cards,
        });
      }
    }

    // Put explicit name matches and hard-intent matches first, then cap the
    // model context. The source-grounded catalog remains the only ID allowlist.
    const terms = [...new Set(prompt.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter((term) => term.length >= 3))];
    const intentRows = catalog.filter((card) => matchesExplicitIntent(card, prompt));
    const ranked = intentRows.map((card) => {
      const text = [
        card.name, card.name_en ?? "", card.country ?? "", card.position_ru ?? "",
        ...(card.tags ?? []),
        ...((card.legend_career?.clubs ?? []).map((club) => club.club ?? "")),
      ].join(" ").toLocaleLowerCase();
      const score = terms.reduce((sum, term) => sum + (text.includes(term) ? 1 : 0), 0);
      return { card, score };
    }).sort((a, b) => b.score - a.score || (b.card.fame ?? -1) - (a.card.fame ?? -1));
    const currentSet = new Set(currentIds);
    const currentCatalog = catalog.filter((card) => currentSet.has(card.id));
    const rankedCatalog = ranked
      .filter(({ card }) => !currentSet.has(card.id))
      .slice(0, 100)
      .map(({ card }) => card);
    // Keep an edit request's current cards in the allowlist. Compact the
    // model context to canonical identifiers and relevant football metadata;
    // photos and unused fields are fetched again only after selection.
    const modelCatalog = [
      ...currentCatalog,
      ...rankedCatalog,
    ].slice(0, 100).map((card) => ({
      id: card.id,
      name: card.name,
      name_en: card.name_en,
      category: card.category,
      country: card.country,
      position_ru: card.position_ru,
      fame: card.fame,
      tags: (card.tags ?? []).slice(0, 8),
      legend_career: {
        clubs: (card.legend_career?.clubs ?? []).slice(0, 3)
          .map((club) => ({ club: club.club, years: club.years })),
      },
    }));
    if (modelCatalog.length < 3) return json({ error: "not_enough_cards" }, 422);

    const { data: jobId, error: enqueueError } = await supabase.rpc("enqueue_local_ai_job", {
      p_kind: "smart_deck_build",
      p_owner_telegram_id: playerId,
      p_dedupe_key: null,
      p_payload: {
        prompt,
        language,
        target_card_count: targetCardCount,
        current_card_ids: currentIds,
        catalog: modelCatalog,
      },
    });
    if (enqueueError || typeof jobId !== "string") {
      console.error("[smart-deck-builder] local job enqueue failed", enqueueError?.message ?? "missing job id");
      return json({ error: "local_ai_unavailable" }, 503);
    }
    return json({
      status: "queued",
      job_id: jobId,
      message: language === "ru"
        ? "Запрос передан локальной модели. Колода появится после обработки."
        : "Request sent to the local model. The deck will appear when processing finishes.",
    }, 202);
  } catch (error) {
    console.error("[smart-deck-builder] failed", error instanceof Error ? error.message : "unknown");
    return json({ error: "deck_build_failed" }, 502);
  }
});
