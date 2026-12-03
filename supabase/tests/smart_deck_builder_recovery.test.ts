import { selectHistoricalClubPlayers } from "../functions/smart-deck-builder/historical.ts";

import {
  buildVerifiedCatalogFallback,
  isRecoverableDeckWorkerError,
} from "../functions/smart-deck-builder/recovery.ts";

Deno.test("failed deck recovery uses only active canonical IDs from the saved job catalog", () => {
  const savedCatalog = [
    { id: "player-2", category: "player" },
    { id: "club-1", category: "club" },
    { id: "player-1", category: "player" },
    { id: "player-not-found", category: "player" },
    { id: "invented-id", category: "player" },
  ];
  // These are the only rows returned by the DB query .eq("active", true).
  const canonicalRows = [
    {
      id: "player-2",
      name: "Player Two",
      name_en: "Player Two",
      photo_url: null,
      category: "player",
      position_ru: "Нападающий",
      tags: [],
    },
    {
      id: "club-1",
      name: "Example Club",
      name_en: "Example Club",
      photo_url: null,
      category: "club",
      position_ru: null,
      tags: [],
    },
    {
      id: "player-1",
      name: "Player One",
      name_en: "Player One",
      photo_url: null,
      category: "player",
      position_ru: "Защитник",
      tags: [],
    },
    {
      id: "untrusted-canonical-extra",
      name: "Not in the job allowlist",
      name_en: null,
      photo_url: null,
      category: "player",
      position_ru: "Нападающий",
      tags: [],
    },
  ];

  const recovered = buildVerifiedCatalogFallback(
    savedCatalog,
    canonicalRows,
    "players",
    [],
    100,
  );

  if (recovered.map((card) => card.id).join(",") !== "player-2,player-1") {
    throw new Error(`unexpected recovered IDs: ${recovered.map((card) => card.id).join(",")}`);
  }
});



Deno.test("country-specific recovery excludes foreign and non-player cards", () => {
  const savedCatalog = [
    { id: "ru-player", category: "player", country: "RU" },
    { id: "ru-legacy", category: "player", country: "Россия" },
    { id: "br-player", category: "player", country: "BR" },
    { id: "fr-player", category: "player", country: "FR" },
    { id: "ru-club", category: "club", country: null },
  ];
  const canonicalRows = [
    { id: "ru-player", name: "Russian player", category: "player", country: "RU", position_ru: "Нападающий", tags: [] },
    { id: "ru-legacy", name: "Legacy Russian player", category: "player", country: "Россия", position_ru: "Нападающий", tags: [] },
    { id: "br-player", name: "Brazilian player", category: "player", country: "BR", position_ru: "Нападающий", tags: [] },
    { id: "fr-player", name: "French player", category: "player", country: "FR", position_ru: "Нападающий", tags: [] },
    { id: "ru-club", name: "Russian club", category: "club", country: null, position_ru: null, tags: [] },
  ];
  const recovered = buildVerifiedCatalogFallback(
    savedCatalog, canonicalRows, "Добавь легенды Российской Федерации футбол", [], 100,
  );
  if (recovered.map((card) => card.id).join(",") !== "ru-player,ru-legacy") {
    throw new Error("country recovery leaked a foreign player or non-player card");
  }
  const insufficient = buildVerifiedCatalogFallback(
    savedCatalog.filter((card) => card.id !== "ru-player" && card.id !== "ru-legacy"),
    canonicalRows,
    "Добавь легенды Российской Федерации футбол",
    [],
    100,
  );
  if (insufficient.length !== 0) throw new Error("country fallback must not replace missing RU candidates globally");
});

Deno.test("edit recovery preserves the caller's current cards while filtering new selections by intent", () => {
  const savedCatalog = [
    { id: "existing-club", category: "club" },
    { id: "new-player", category: "player" },
    { id: "wrong-coach", category: "coach" },
  ];
  const canonicalRows = [
    {
      id: "existing-club",
      name: "Existing Club",
      name_en: "Existing Club",
      photo_url: null,
      category: "club",
      position_ru: null,
      tags: [],
    },
    {
      id: "new-player",
      name: "New Player",
      name_en: "New Player",
      photo_url: null,
      category: "player",
      position_ru: "Midfielder",
      tags: [],
    },
    {
      id: "wrong-coach",
      name: "Wrong Coach",
      name_en: "Wrong Coach",
      photo_url: null,
      category: "coach",
      position_ru: null,
      tags: [],
    },
  ];
  const recovered = buildVerifiedCatalogFallback(
    savedCatalog,
    canonicalRows,
    "players",
    ["existing-club"],
    20,
  );
  if (recovered.map((card) => card.id).join(",") !== "existing-club,new-player") {
    throw new Error(`unexpected edit IDs: ${recovered.map((card) => card.id).join(",")}`);
  }
});

Deno.test("failed deck recovery is limited to known timeout and truncation errors", () => {
  if (!isRecoverableDeckWorkerError("TimeoutError:timed out")) {
    throw new Error("timeout should be recoverable");
  }
  if (!isRecoverableDeckWorkerError("JSONDecodeError:Unterminated string starting at: line 1 column 3319")) {
    throw new Error("truncated JSON should be recoverable");
  }
  for (const error of [
    "RuntimeError:local_model_unavailable",
    "HTTPError:401",
    "ValueError:unsupported_job_kind",
    null,
    "",
  ]) {
    if (isRecoverableDeckWorkerError(error)) {
      throw new Error(`unexpectedly recovered non-model-output error: ${String(error)}`);
    }
  }
});

Deno.test("historical recovery keeps exact club and era constraints", () => {
  const catalog = [
    {
      id: "real-2000s",
      name: "Player Real 2000s",
      category: "player",
      fame: 95,
      legend_career: { clubs: [{ club: "Real Madrid CF", years: "2002-2008" }] },
    },
    {
      id: "barca-2000s",
      name: "Player Barcelona 2000s",
      category: "player",
      fame: 100,
      legend_career: { clubs: [{ club: "FC Barcelona", years: "2002-2008" }] },
    },
    {
      id: "real-2010s",
      name: "Player Real 2010s",
      category: "player",
      fame: 98,
      legend_career: { clubs: [{ club: "Real Madrid CF", years: "2012-2018" }] },
    },
    {
      id: "real-coach",
      name: "Real Madrid Coach",
      category: "coach",
      fame: 99,
      legend_career: { clubs: [{ club: "Real Madrid CF", years: "2002-2008" }] },
    },
  ];
  const selected = selectHistoricalClubPlayers(
    catalog,
    "Real Madrid CF",
    { start: 2000, end: 2009 },
    100,
  );
  if (selected.map((card) => card.id).join(",") !== "real-2000s") {
    throw new Error(`historical fallback ignored club/era constraints: ${selected.map((card) => card.id).join(",")}`);
  }
});

Deno.test("historical edit fallback retains current active player cards in source order", () => {
  type TestHistoricalCard = {
    id: string;
    name: string;
    category: string;
    fame: number;
    legend_career: { clubs: Array<{ club: string; years: string }> } | null;
  };
  const current: TestHistoricalCard = {
    id: "current-player",
    name: "Current Player",
    category: "player",
    fame: 20,
    legend_career: null,
  };
  const catalog: TestHistoricalCard[] = [{
    id: "historical-player",
    name: "Historical Player",
    category: "player",
    fame: 90,
    legend_career: { clubs: [{ club: "Real Madrid CF", years: "2000-2005" }] },
  }];
  const selected = selectHistoricalClubPlayers(
    catalog,
    "Real Madrid CF",
    { start: 2000, end: 2009 },
    3,
    [current],
  );
  if (selected.map((card) => card.id).join(",") !== "current-player,historical-player") {
    throw new Error(`historical edit fallback lost current cards: ${selected.map((card) => card.id).join(",")}`);
  }
});

Deno.test("catalog fallback obeys the requested maximum and minimum useful size", () => {
  const saved = Array.from({ length: 10 }, (_, n) => ({
    id: `player-${n}`,
    category: "player",
  }));
  const rows = saved.map((card) => ({
    ...card,
    name: card.id,
    name_en: card.id,
    photo_url: null,
    position_ru: null,
    tags: [],
  }));
  const result = buildVerifiedCatalogFallback(saved, rows, "players", [], 4);
  if (result.length !== 4) throw new Error(`expected 4 cards, got ${result.length}`);
  const insufficient = buildVerifiedCatalogFallback(saved.slice(0, 2), rows, "players", [], 4);
  if (insufficient.length !== 2) throw new Error("helper must return the actual bounded candidates; caller owns the >=3 gate");
});
