import { countryIntent, matchesExplicitIntent } from "./intent.ts";

export interface VerifiedDeckCard {
  id: string;
  name: string;
  name_en: string | null;
  photo_url: string | null;
  category: string;
  country: string | null;
  position_ru: string | null;
  tags: string[] | null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function isRecoverableDeckWorkerError(errorCode: unknown): boolean {
  if (typeof errorCode !== "string") return false;
  return errorCode === "TimeoutError:timed out" ||
    errorCode.startsWith("JSONDecodeError:Unterminated string starting at:");
}

/**
 * Rebuild a failed model result only from the original job's saved allowlist
 * and active canonical card rows. The order is preserved from the compact,
 * source-backed catalog that the Edge Function originally submitted.
 *
 * Existing cards in an edit request are retained because they are part of the
 * user's current deck; all newly selected cards must still match explicit
 * category/position constraints from the prompt.
 */
export function buildVerifiedCatalogFallback(
  savedCatalog: unknown,
  canonicalRows: unknown,
  prompt: string,
  currentCardIds: string[],
  targetCardCount: number,
): VerifiedDeckCard[] {
  if (!Array.isArray(savedCatalog) || !Array.isArray(canonicalRows)) return [];

  const target = Math.max(3, Math.min(100, Math.trunc(targetCardCount || 20)));
  const current = new Set(currentCardIds.filter((id) => typeof id === "string"));
  const countries = countryIntent(prompt);
  const allowedOrder: string[] = [];
  const allowed = new Set<string>();

  for (const raw of savedCatalog) {
    const row = record(raw);
    const id = typeof row?.id === "string" ? row.id : "";
    if (!id || allowed.has(id)) continue;
    allowed.add(id);
    allowedOrder.push(id);
    if (allowedOrder.length >= 100) break;
  }

  const canonicalById = new Map<string, VerifiedDeckCard>();
  for (const raw of canonicalRows) {
    const row = record(raw);
    if (!row || typeof row.id !== "string" || !allowed.has(row.id)) continue;
    if (typeof row.name !== "string" || typeof row.category !== "string") continue;
    canonicalById.set(row.id, {
      id: row.id,
      name: row.name,
      name_en: typeof row.name_en === "string" ? row.name_en : null,
      photo_url: typeof row.photo_url === "string" ? row.photo_url : null,
      category: row.category,
      country: typeof row.country === "string" ? row.country : null,
      position_ru: typeof row.position_ru === "string" ? row.position_ru : null,
      tags: Array.isArray(row.tags)
        ? row.tags.filter((tag): tag is string => typeof tag === "string")
        : null,
    });
  }

  return allowedOrder
    .map((id) => canonicalById.get(id))
    .filter((card): card is VerifiedDeckCard => Boolean(
      card &&
      (!countries || (card.country !== null && countries.includes(card.country.toUpperCase()))) &&
      (current.has(card.id) || matchesExplicitIntent(card, prompt))
    ))
    .slice(0, target);
}
