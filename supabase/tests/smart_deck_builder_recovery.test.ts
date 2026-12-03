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
