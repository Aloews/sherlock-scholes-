export type CareerEra = { start: number; end: number };

export type HistoricalClubCandidate = {
  id: string;
  name: string;
  category: string;
  fame: number | null;
  legend_career: {
    clubs?: Array<{
      club?: string | null;
      club_en?: string | null;
      years?: string | null;
    }>;
  } | null;
};

const CLUB_STOP_WORDS = new Set([
  "fc", "cf", "afc", "sc", "pfc", "club", "football", "soccer",
  "association", "the", "de", "del", "la", "el", "futbol",
]);

function normalizeClubTokens(value: string): string[] {
  const normalized = value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    .replace(/реал\s+мадрид/gu, "real madrid")
    .replace(/атлетико\s+мадрид/gu, "atletico madrid")
    .replace(/манчестер\s+сити/gu, "manchester city")
    .replace(/манчестер\s+юнайтед/gu, "manchester united")
    .replace(/барселон[ауы]?/gu, "barcelona")
    .replace(/ливерпул[яь]?/gu, "liverpool")
    .replace(/челси/gu, "chelsea")
    .replace(/арсенал[а]?/gu, "arsenal");

  return normalized
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/u)
    .filter((token) => token && !CLUB_STOP_WORDS.has(token));
}

function sameClub(left: string, right: string): boolean {
  const expected = normalizeClubTokens(left);
  const actual = normalizeClubTokens(right);
  return expected.length > 0 &&
    expected.length === actual.length &&
    expected.every((token, index) => token === actual[index]);
}

export function careerYears(value: string | null | undefined, currentYear = new Date().getUTCFullYear()): CareerEra | null {
  if (typeof value !== "string") return null;
  const match = value.trim().match(/^(\d{4})\s*(?:[-–—]\s*(\d{4})?)?$/u);
  if (!match) return null;
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : currentYear;
  if (start < 1850 || end < start || end > currentYear + 1) return null;
  return { start, end };
}

function hasMatchingCareerStint(
  card: HistoricalClubCandidate,
  clubQuery: string,
  era: CareerEra | null,
  currentYear: number,
): boolean {
  return (card.legend_career?.clubs ?? []).some((stint) => {
    const clubMatches = [stint.club, stint.club_en]
      .some((value) => typeof value === "string" && sameClub(clubQuery, value));
    if (!clubMatches) return false;
    if (!era) return true;
    const years = careerYears(stint.years, currentYear);
    return Boolean(years && years.start <= era.end && years.end >= era.start);
  });
}

/** Select canonical active cards by exact club and dated career overlap. */
export function selectHistoricalClubPlayers<T extends HistoricalClubCandidate>(
  catalog: readonly T[],
  clubQuery: string,
  era: CareerEra | null,
  targetCardCount: number,
  currentCards: readonly T[] = [],
  currentYear = new Date().getUTCFullYear(),
): T[] {
  const limit = Math.max(3, Math.min(100, Math.trunc(targetCardCount) || 20));
  const selected = new Map<string, T>();

  for (const card of currentCards) {
    if (card.category === "player" && card.id && !selected.has(card.id)) {
      selected.set(card.id, card);
    }
  }

  const matching = new Map<string, T>();
  for (const card of catalog) {
    if (
      card.category !== "player" ||
      !card.id ||
      selected.has(card.id) ||
      !hasMatchingCareerStint(card, clubQuery, era, currentYear)
    ) continue;
    const existing = matching.get(card.id);
    if (!existing || (card.fame ?? -1) > (existing.fame ?? -1)) {
      matching.set(card.id, card);
    }
  }

  const ranked = [...matching.values()].sort((a, b) =>
    (b.fame ?? -1) - (a.fame ?? -1) || a.name.localeCompare(b.name, "en")
  );
  for (const card of ranked) {
    if (selected.size >= limit) break;
    selected.set(card.id, card);
  }
  return [...selected.values()].slice(0, limit);
}
