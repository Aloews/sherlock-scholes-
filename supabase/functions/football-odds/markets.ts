export type SupportedMarket = "h2h" | "h2h_2_way" | "spreads" | "totals" | "btts" | "draw_no_bet" | "double_chance" | "correct_score";

export type ReservationDisposition = "completed" | "in_progress" | "unavailable";

/**
 * Interpret an idempotency-ledger collision without spending provider credits.
 * A completed request is a successful no-op; an in-flight reservation is not
 * complete evidence; failed, empty, missing or unknown rows remain failures.
 */
export function reservationDisposition(
  status: string | null,
  responseCount: number | null,
): ReservationDisposition {
  // A valid provider response may contain zero events (for example, an
  // off-season league). The ledger status distinguishes that completed call
  // from a reservation that never received a provider response.
  if (status === "success" && responseCount !== null && responseCount >= 0) {
    return "completed";
  }
  if (status === "reserved") return "in_progress";
  return "unavailable";
}

export interface MarketOutcome {
  name?: string;
  price?: number;
  point?: number;
}
export interface MarketPayload {
  key?: string;
  outcomes?: MarketOutcome[];
}
export interface BookmakerPayload {
  key?: string;
  markets?: MarketPayload[];
}
export interface OddsEventPayload {
  id?: string;
  home_team?: string;
  away_team?: string;
  bookmakers?: BookmakerPayload[];
}
export interface QuoteRow {
  fixture_id: string;
  taken_at: string;
  provider: string;
  bookmaker: string;
  region: string;
  market_key: SupportedMarket;
  outcome_key: string;
  outcome_name: string;
  point: number;
  price: number;
}

// This function feeds the provider's general /odds endpoint, which only
// supports featured markets. Additional markets (btts, double chance, correct
// score, etc.) must use /events/{eventId}/odds and must never be rotated here.
const FEATURED_ODDS_ENDPOINT_MARKETS = new Set<SupportedMarket>(["h2h", "spreads", "totals"]);

export function normalizeRegions(value: string): string[] {
  const regions = [...new Set(value.split(",").map((item) => item.trim().toLowerCase()).filter(Boolean))];
  if (regions.length === 0) throw new Error("At least one odds region is required");
  return regions;
}

export function creditCostForRequest(markets: readonly SupportedMarket[], regions: string): number {
  if (markets.length === 0) throw new Error("At least one odds market is required");
  return markets.length * normalizeRegions(regions).length;
}

export function parseMarkets(value: string | undefined): SupportedMarket[] {
  const raw = (value ?? "h2h").split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
  const invalid = raw.filter((item) => !FEATURED_ODDS_ENDPOINT_MARKETS.has(item as SupportedMarket));
  if (invalid.length) {
    throw new Error(
      "Unsupported /odds endpoint market: " + invalid.join(",") +
      ". Additional markets require the per-event /events/{eventId}/odds endpoint.",
    );
  }
  return [...new Set(raw as SupportedMarket[])];
}

export function rowsForMarkets(
  event: OddsEventPayload,
  takenAt: string,
  markets: SupportedMarket[],
  region = "eu",
  provider = "the-odds-api",
): QuoteRow[] {
  if (!event.id || !event.home_team || !event.away_team) return [];
  const rows: QuoteRow[] = [];
  for (const bookmaker of event.bookmakers ?? []) {
    if (!bookmaker.key) continue;
    for (const market of bookmaker.markets ?? []) {
      if (!markets.includes(market.key as SupportedMarket)) continue;
      const key = market.key as SupportedMarket;
      for (const outcome of market.outcomes ?? []) {
        if (typeof outcome.price !== "number" || !Number.isFinite(outcome.price) || outcome.price <= 1) continue;
        const name = (outcome.name ?? "").trim();
        const normalized = name.toLowerCase();
        let outcomeKey: string | null = null;
        if (key === "h2h" || key === "h2h_2_way" || key === "draw_no_bet") {
          if (name === event.home_team) outcomeKey = "home";
          else if (name === event.away_team) outcomeKey = "away";
          else if (normalized === "draw") outcomeKey = "draw";
        } else if (key === "double_chance") {
          const compact = normalized.replaceAll(" ", "_").replaceAll("/", "_").replaceAll("-", "_");
          if (["home_or_draw", "1x", "home_draw"].includes(compact) || normalized === `${event.home_team.toLowerCase()} or draw`) outcomeKey = "home_draw";
          else if (["draw_or_away", "x2", "draw_away"].includes(compact) || normalized === `draw or ${event.away_team.toLowerCase()}`) outcomeKey = "draw_away";
          else if (["home_or_away", "12", "home_away"].includes(compact) || normalized === `${event.home_team.toLowerCase()} or ${event.away_team.toLowerCase()}`) outcomeKey = "home_away";
        } else if (key === "correct_score") {
          const score = normalized.replace(":", "-").replaceAll(" ", "");
          if (/^\d{1,3}-\d{1,3}$/.test(score)) outcomeKey = score;
        } else if (key === "spreads") {
          if (name === event.home_team) outcomeKey = "home";
          else if (name === event.away_team) outcomeKey = "away";
        } else if (key === "totals") {
          if (normalized === "over" || normalized.startsWith("over ")) outcomeKey = "over";
          else if (normalized === "under" || normalized.startsWith("under ")) outcomeKey = "under";
        } else if (key === "btts") {
          if (normalized === "yes") outcomeKey = "yes";
          else if (normalized === "no") outcomeKey = "no";
        }
        if (!outcomeKey) continue;
        rows.push({
          fixture_id: event.id,
          taken_at: takenAt,
          provider,
          bookmaker: bookmaker.key,
          region,
          market_key: key,
          outcome_key: outcomeKey,
          outcome_name: name,
          point: typeof outcome.point === "number" && Number.isFinite(outcome.point) ? outcome.point : 0,
          price: outcome.price,
        });
      }
    }
  }
  return rows;
}

const DAILY_MARKETS: SupportedMarket[] = ["h2h", "spreads", "totals"];

/** One featured market per league per day. Additional markets such as btts
 * cannot be requested through /odds and are intentionally excluded here. */
export function rotatingMarketsForDate(date: Date): SupportedMarket[] {
  const utcDay = Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 86400000);
  return [DAILY_MARKETS[((utcDay % DAILY_MARKETS.length) + DAILY_MARKETS.length) % DAILY_MARKETS.length]];
}
