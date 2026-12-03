import json
import unittest
from unittest.mock import patch

from local_content_ai_worker import (
    make_deck,
    make_editorial,
    make_digest_summary,
    make_news_summary,
    compact_deck_catalog,
    extract_deck_card_ids,
    extract_deck_card_indices,
    parse_json_object,
    require_single_row,
    select_news_candidates,
)


class LocalContentAiWorkerTests(unittest.TestCase):
    def test_deck_index_extractor_accepts_only_unique_in_range_integers(self):
        self.assertEqual(
            extract_deck_card_indices(
                {"card_indices": [100, 1, 2, 1, 0, 101, True, "3", None]},
                100,
            ),
            [100, 1, 2],
        )
        self.assertEqual(
            extract_deck_card_indices(
                {"result": {"card_indices": [3, 2, 1]}},
                3,
            ),
            [3, 2, 1],
        )
        self.assertEqual(extract_deck_card_indices({"card_ids": ["uuid-a"]}, 10), [])
        self.assertEqual(extract_deck_card_indices({"card_indices": [1, 2]}, 0), [])

    def test_deck_model_receives_short_indexes_not_canonical_ids(self):
        import local_content_ai_worker as worker

        original = worker.ollama_chat
        observed = {}

        def fake_ollama_chat(system, user, **kwargs):
            observed["system"] = system
            observed["payload"] = json.loads(user)
            observed["kwargs"] = kwargs
            return json.dumps({
                "title": "Verified selection",
                "message": "Three canonical cards",
                "card_indices": [3, 1, 2],
            })

        catalog = [
            {"id": "550e8400-e29b-41d4-a716-446655440001", "name": "Player One", "category": "player"},
            {"id": "550e8400-e29b-41d4-a716-446655440002", "name": "Player Two", "category": "player"},
            {"id": "550e8400-e29b-41d4-a716-446655440003", "name": "Player Three", "category": "player"},
        ]
        try:
            worker.ollama_chat = fake_ollama_chat
            result = make_deck({
                "prompt": "players",
                "language": "en",
                "target_card_count": 3,
                "current_card_ids": [catalog[0]["id"]],
                "catalog": catalog,
            })
        finally:
            worker.ollama_chat = original

        payload = observed["payload"]
        self.assertEqual(
            result["card_ids"],
            [catalog[2]["id"], catalog[0]["id"], catalog[1]["id"]],
        )
        self.assertEqual(result["selection_mode"], "local_qwen")
        self.assertEqual(payload["current_card_indices"], [1])
        self.assertNotIn("current_card_ids", payload)
        self.assertEqual([row["index"] for row in payload["catalog"]], [1, 2, 3])
        self.assertTrue(all("id" not in row for row in payload["catalog"]))
        self.assertNotIn("550e8400-e29b-41d4-a716-446655440001", json.dumps(payload))
        schema = observed["kwargs"]["json_schema"]
        self.assertEqual(schema["properties"]["card_indices"]["items"]["minimum"], 1)
        self.assertEqual(schema["properties"]["card_indices"]["items"]["maximum"], 3)
        self.assertEqual(schema["properties"]["card_indices"]["minItems"], 3)
        self.assertTrue(schema["properties"]["card_indices"]["uniqueItems"])
        self.assertIn("Do not return UUIDs", observed["system"] or "")

    def test_deck_duplicate_or_forged_indexes_fail_closed_to_verified_catalog(self):
        import local_content_ai_worker as worker

        original = worker.ollama_chat
        try:
            worker.ollama_chat = lambda *args, **kwargs: json.dumps({
                "title": "Model output",
                "message": "Bad indexes",
                "card_indices": [1, 1, 2, 999, 0],
            })
            catalog = [
                {"id": f"canonical-{index}", "name": f"Player {index}", "category": "player"}
                for index in range(1, 5)
            ]
            result = make_deck({
                "prompt": "players",
                "language": "en",
                "target_card_count": 4,
                "catalog": catalog,
            })
            self.assertEqual(result["selection_mode"], "verified_catalog_fallback")
            self.assertEqual(result["card_ids"], [row["id"] for row in catalog])
        finally:
            worker.ollama_chat = original

    def test_deck_id_normalizer_accepts_known_structured_aliases_only(self):
        allowed = {"valid-1", "valid-2", "valid-3"}
        self.assertEqual(
            extract_deck_card_ids(
                {"selected_card_ids": ["valid-1", "invented", "valid-2", "valid-1"]},
                allowed,
            ),
            ["valid-1", "valid-2"],
        )
        self.assertEqual(
            extract_deck_card_ids(
                {"result": {"cards": [{"id": "valid-2"}, {"card_id": "valid-3"}]}},
                allowed,
            ),
            ["valid-2", "valid-3"],
        )
        self.assertEqual(
            extract_deck_card_ids(
                {"card_ids": '["valid-1","valid-3","invented"]'},
                allowed,
            ),
            ["valid-1", "valid-3"],
        )
        self.assertEqual(
            extract_deck_card_ids({"message": "use invented ids"}, allowed),
            [],
        )

    def test_deck_catalog_is_compact_and_prioritizes_matching_career_clubs(self):
        catalog = [
            {
                "id": f"popular-{index}",
                "name": f"Popular Player {index}",
                "name_en": f"Popular Player {index}",
                "category": "player",
                "fame": 1000 - index,
                "photo_url": "https://example.test/photo.jpg",
                "legend_career": {"clubs": [{"club": "Unrelated FC", "years": "2000-2001"}]},
            }
            for index in range(300)
        ]
        catalog.append({
            "id": "real-career-player",
            "name": "Игрок Реала",
            "name_en": "Madrid Player",
            "category": "player",
            "fame": 1,
            "photo_url": "https://example.test/private-photo.jpg",
            "legend_career": {"clubs": [{"club": "Real Madrid", "years": "2010-2018"}]},
        })

        compact = compact_deck_catalog(catalog, "Легенды Реала", [], 20)

        self.assertLessEqual(len(compact), 64)
        self.assertEqual(compact[0]["id"], "real-career-player")
        self.assertIn("Real Madrid (2010-2018)", compact[0]["clubs"])
        self.assertNotIn("photo_url", compact[0])
        self.assertNotIn("fame", compact[0])

    def test_deck_catalog_preserves_all_candidates_for_100_card_requests(self):
        catalog = [
            {
                "id": f"card-{index:03d}",
                "name": f"Player {index}",
                "name_en": f"Player {index}",
                "category": "player",
                "country": "Russia",
                "fame": 1000 - index,
                "photo_url": "https://example.test/photo.jpg",
            }
            for index in range(100)
        ]

        compact = compact_deck_catalog(catalog, "Легенды России 2000-х", [], 100)

        self.assertEqual(len(compact), 100)
        self.assertEqual(len({card["id"] for card in compact}), 100)
        self.assertEqual({card["id"] for card in compact}, {card["id"] for card in catalog})
        self.assertTrue(all("photo_url" not in card for card in compact))

    def test_deck_catalog_keeps_current_cards_for_edit_requests(self):
        catalog = [
            {
                "id": f"popular-{index}",
                "name": f"Popular Player {index}",
                "category": "player",
                "fame": 1000 - index,
            }
            for index in range(200)
        ]
        catalog.append({
            "id": "current-low-rank",
            "name": "Current Player",
            "category": "player",
            "fame": 0,
        })

        compact = compact_deck_catalog(
            catalog, "players", ["current-low-rank"], target_card_count=20
        )

        self.assertLessEqual(len(compact), 64)
        self.assertEqual(compact[0]["id"], "current-low-rank")

    def test_parse_json_object_accepts_fenced_json(self):
        self.assertEqual(parse_json_object('```json\n{"card_ids":["a"]}\n```'), {"card_ids": ["a"]})

    def test_news_candidate_scan_skips_invalid_rows_without_starving_valid_rows(self):
        rows = [
            {"url": "https://example.test/short", "description": "Too short"},
            {"url": "http://example.test/not-secure", "description": "x" * 100},
            {"url": "https://example.test/valid-1", "description": "a" * 60},
            {"url": "https://example.test/valid-2", "description": "b" * 60},
            {"url": "https://example.test/valid-3", "description": "c" * 60},
        ]
        selected = select_news_candidates(rows, limit=2)
        self.assertEqual(
            [row["url"] for row in selected],
            ["https://example.test/valid-1", "https://example.test/valid-2"],
        )

    def test_persistence_requires_exactly_one_updated_row(self):
        self.assertEqual(require_single_row([{"id": "1"}], "patch")["id"], "1")
        with self.assertRaises(RuntimeError):
            require_single_row([], "patch")
        with self.assertRaises(RuntimeError):
            require_single_row([{"id": "1"}, {"id": "2"}], "patch")

    def test_deck_only_returns_exact_catalog_ids(self):
        # The Ollama call is patched so the test is fully offline.
        import local_content_ai_worker as worker
        original = worker.ollama_chat
        observed = {}

        def fake_ollama_chat(system, user, **kwargs):
            observed["payload"] = json.loads(user)
            observed["num_ctx"] = kwargs.get("num_ctx")
            observed["num_predict"] = kwargs.get("num_predict")
            return json.dumps({
                "title": "Premier League",
                "message": "Ready",
                "card_ids": ["valid-1", "invented-id", "valid-2", "valid-1", "valid-3"],
            })

        try:
            worker.ollama_chat = fake_ollama_chat
            catalog = [
                {
                    "id": f"valid-{n}",
                    "name": f"Verified Player {n}",
                    "category": "player",
                    "fame": 1000 - n,
                    "photo_url": "https://example.test/photo.jpg",
                }
                for n in range(1, 4)
            ]
            catalog.extend({
                "id": f"fallback-{n}",
                "name": f"Fallback Player {n}",
                "category": "player",
                "fame": 0,
                "photo_url": "https://example.test/fallback.jpg",
            } for n in range(300))
            payload = {
                "prompt": "football players",
                "language": "en",
                "target_card_count": 3,
                "catalog": catalog,
            }
            result = make_deck(payload)
            self.assertEqual(result["card_ids"], ["valid-1", "valid-2", "valid-3"])
            model_catalog = observed["payload"]["catalog"]
            self.assertLessEqual(len(model_catalog), 64)
            self.assertTrue(all("photo_url" not in card and "fame" not in card for card in model_catalog))
            self.assertEqual(observed["num_ctx"], 8192)
            self.assertEqual(observed["num_predict"], 900)
        finally:
            worker.ollama_chat = original

    def test_editorial_ignores_model_authored_facts_and_uses_verified_headlines(self):
        import local_content_ai_worker as worker

        original = worker.ollama_chat
        try:
            worker.ollama_chat = lambda *args, **kwargs: json.dumps({
                "editorials": [{
                    "id": "smart-news-pulse",
                    "title": "Haaland joins Manchester United",
                    "hook": "A made-up transfer is confirmed",
                    "why": "Unsupported transfer news",
                    "rank": 10,
                }]
            })
            result = make_editorial({
                "language": "ru",
                "candidates": [{
                    "id": "smart-news-pulse",
                    "family": "news",
                    "players": ["Эрлинг Холанн", "Микель Артета"],
                    "verified_headlines": [{
                        "title": "Артета оценил матч «Арсенала» с «Брентфордом»",
                        "source": "Чемпионат",
                    }],
                }],
            })
            row = result["editorials"][0]
            self.assertEqual(row["title"], "Футбольные новости")
            self.assertEqual(row["hook"], "Артета оценил матч «Арсенала» с «Брентфордом»")
            self.assertNotIn("Манчестер Юнайтед", row["title"])
            self.assertNotIn("transfer", row["hook"].lower())
            self.assertEqual(row["rank"], 1)
        finally:
            worker.ollama_chat = original

    def test_editorial_falls_back_on_ollama_repetition_abort_only(self):
        import local_content_ai_worker as worker

        original = worker.ollama_chat
        try:
            def repeat_abort(*args, **kwargs):
                raise RuntimeError(
                    'http_500:{"error":"prediction aborted, token repeat limit reached"}'
                )

            worker.ollama_chat = repeat_abort
            result = make_editorial({
                "language": "en",
                "candidates": [{
                    "id": "smart-news-pulse",
                    "family": "news",
                    "players": ["Mikel Arteta"],
                    "verified_headlines": [{
                        "title": "Arsenal manager speaks before Brentford game",
                        "source": "BBC Sport",
                    }],
                }],
            })
            self.assertEqual(len(result["editorials"]), 1)
            self.assertEqual(result["editorials"][0]["id"], "smart-news-pulse")
            self.assertEqual(result["editorials"][0]["title"], "Football news")

            worker.ollama_chat = lambda *args, **kwargs: (_ for _ in ()).throw(
                RuntimeError("http_503:model unavailable")
            )
            with self.assertRaisesRegex(RuntimeError, "model unavailable"):
                make_editorial({
                    "language": "en",
                    "candidates": [{
                        "id": "smart-news-pulse",
                        "family": "news",
                        "players": ["Mikel Arteta"],
                    }],
                })
        finally:
            worker.ollama_chat = original

    def test_editorial_uses_verified_fallback_when_model_json_is_truncated(self):
        import local_content_ai_worker as worker

        original = worker.ollama_chat
        try:
            worker.ollama_chat = lambda *args, **kwargs: (
                '{"editorials":[{"id":"smart-news-pulse","title":"Новости'
            )
            result = make_editorial({
                "language": "ru",
                "candidates": [{
                    "id": "smart-news-pulse",
                    "family": "news",
                    "players": ["Микель Артета", "Хаби Алонсо"],
                    "verified_headlines": [
                        {
                            "title": "Тренер Арсенала высказался перед матчем",
                            "source": "Чемпионат",
                        },
                        {
                            "title": "Chelsea win late",
                            "source": "Sky Sports",
                        },
                    ],
                }],
            })
            row = result["editorials"][0]
            self.assertEqual(row["id"], "smart-news-pulse")
            self.assertEqual(row["title"], "Футбольные новости")
            self.assertEqual(row["hook"], "Тренер Арсенала высказался перед матчем")
            self.assertIn("2 проверенных заголовках", row["why"])
            self.assertEqual(row["rank"], 1)
        finally:
            worker.ollama_chat = original

    def test_editorial_fills_missing_fields_without_trusting_unknown_ids(self):
        import local_content_ai_worker as worker

        original = worker.ollama_chat
        try:
            worker.ollama_chat = lambda *args, **kwargs: json.dumps({
                "editorials": [{
                    "id": "smart-news-pulse",
                    "title": "",
                    "hook": "",
                    "why": "",
                    "rank": "not-a-number",
                }, {
                    "id": "model-invented-id",
                    "title": "Invented",
                    "hook": "Invented",
                    "why": "Invented",
                    "rank": 1,
                }]
            })
            result = make_editorial({
                "language": "en",
                "candidates": [{
                    "id": "smart-news-pulse",
                    "family": "news",
                    "players": ["Mikel Arteta"],
                    "verified_headlines": [{
                        "title": "Arsenal manager speaks before Brentford game",
                        "source": "BBC Sport",
                    }],
                }],
            })
            self.assertEqual(len(result["editorials"]), 1)
            row = result["editorials"][0]
            self.assertEqual(row["id"], "smart-news-pulse")
            self.assertEqual(row["title"], "Football news")
            self.assertEqual(row["hook"], "Arsenal manager speaks before Brentford game")
            self.assertTrue(row["why"])
            self.assertEqual(row["rank"], 1)
        finally:
            worker.ollama_chat = original

    def test_deck_output_budget_scales_for_large_decks(self):
        import local_content_ai_worker as worker
        original = worker.ollama_chat
        observed = {}

        def fake_ollama_chat(system, user, **kwargs):
            observed["num_predict"] = kwargs.get("num_predict")
            observed["num_ctx"] = kwargs.get("num_ctx")
            return json.dumps({
                "title": "Players",
                "message": "Ready",
                "card_ids": [f"valid-{n}" for n in range(1, 101)],
            })

        try:
            worker.ollama_chat = fake_ollama_chat
            result = make_deck({
                "prompt": "players",
                "language": "en",
                "target_card_count": 100,
                "catalog": [
                    {"id": f"valid-{n}", "name": f"Player {n}", "category": "player"}
                    for n in range(1, 101)
                ],
            })
            self.assertEqual(len(result["card_ids"]), 100)
            self.assertEqual(result["card_ids"][0], "valid-1")
            self.assertEqual(result["card_ids"][-1], "valid-100")
            self.assertEqual(observed["num_predict"], 1200)
            self.assertEqual(observed["num_ctx"], 8192)
        finally:
            worker.ollama_chat = original

    def test_deck_uses_only_verified_catalog_ids_when_qwen_times_out(self):
        import local_content_ai_worker as worker
        original = worker.ollama_chat
        try:
            worker.ollama_chat = lambda *args, **kwargs: (_ for _ in ()).throw(
                TimeoutError("local model timed out")
            )
            result = make_deck({
                "prompt": "Легенды сборной России 2000-х",
                "language": "ru",
                "target_card_count": 100,
                "catalog": [
                    {"id": f"valid-{n}", "name": f"Игрок {n}", "category": "player",
                     "country": "Россия", "fame": 100 - n}
                    for n in range(1, 101)
                ],
            })
            self.assertEqual(result["selection_mode"], "verified_catalog_fallback")
            self.assertEqual(len(result["card_ids"]), 100)
            self.assertTrue(all(card_id.startswith("valid-") for card_id in result["card_ids"]))
            self.assertIn("проверь соответствие запросу", result["message"])
        finally:
            worker.ollama_chat = original

    def test_deck_uses_verified_catalog_ids_when_qwen_json_is_truncated(self):
        import local_content_ai_worker as worker
        original = worker.ollama_chat
        try:
            worker.ollama_chat = lambda *args, **kwargs: '{"card_ids":["invented"'
            result = make_deck({
                "prompt": "players",
                "language": "en",
                "target_card_count": 4,
                "catalog": [
                    {"id": f"valid-{n}", "name": f"Player {n}", "category": "player", "fame": 100 - n}
                    for n in range(1, 7)
                ],
            })
            self.assertEqual(result["selection_mode"], "verified_catalog_fallback")
            self.assertEqual(result["card_ids"], ["valid-1", "valid-2", "valid-3", "valid-4"])
            self.assertIn("verified catalogue", result["message"])
        finally:
            worker.ollama_chat = original

    def test_deck_does_not_hide_non_timeout_transport_errors_with_fallback(self):
        import local_content_ai_worker as worker
        original = worker.ollama_chat
        try:
            worker.ollama_chat = lambda *args, **kwargs: (_ for _ in ()).throw(
                RuntimeError("local_model_unavailable")
            )
            with self.assertRaisesRegex(RuntimeError, "local_model_unavailable"):
                make_deck({
                    "prompt": "players",
                    "language": "en",
                    "catalog": [
                        {"id": "valid-1", "name": "Player One", "category": "player"},
                        {"id": "valid-2", "name": "Player Two", "category": "player"},
                        {"id": "valid-3", "name": "Player Three", "category": "player"},
                    ],
                })
        finally:
            worker.ollama_chat = original

    def test_editorial_uses_verified_fallback_when_qwen_times_out(self):
        import local_content_ai_worker as worker
        original = worker.ollama_chat
        try:
            worker.ollama_chat = lambda *args, **kwargs: (_ for _ in ()).throw(
                TimeoutError("local model timed out")
            )
            result = make_editorial({
                "language": "ru",
                "candidates": [{
                    "id": "smart-news-pulse",
                    "family": "news",
                    "players": ["Микель Артета"],
                    "verified_headlines": [{
                        "title": "Тренер Арсенала высказался перед матчем",
                        "source": "Чемпионат",
                    }],
                }],
            })
            self.assertEqual(result["editorials"][0]["id"], "smart-news-pulse")
            self.assertEqual(result["editorials"][0]["hook"], "Тренер Арсенала высказался перед матчем")
            self.assertEqual(result["editorials"][0]["rank"], 1)
        finally:
            worker.ollama_chat = original

    def test_deck_fills_empty_title_and_message_from_verified_result(self):
        import local_content_ai_worker as worker
        original = worker.ollama_chat

        try:
            worker.ollama_chat = lambda *args, **kwargs: json.dumps({
                "title": "",
                "message": "",
                "card_ids": ["valid-1", "valid-2", "valid-3"],
            })
            result = make_deck({
                "prompt": "Легенды сборной России 2000-х",
                "language": "ru",
                "target_card_count": 3,
                "catalog": [
                    {"id": "valid-1", "name": "Player One", "category": "player"},
                    {"id": "valid-2", "name": "Player Two", "category": "player"},
                    {"id": "valid-3", "name": "Player Three", "category": "player"},
                ],
            })
            self.assertEqual(result["title"], "Легенды сборной России 2000-х")
            self.assertEqual(result["message"], "Подобрано проверенных карточек: 3.")
            self.assertEqual(result["card_ids"], ["valid-1", "valid-2", "valid-3"])
        finally:
            worker.ollama_chat = original

    def test_editorial_uses_a_larger_bounded_json_budget(self):
        import local_content_ai_worker as worker
        original = worker.ollama_chat
        observed = {}

        def fake_ollama_chat(system, user, **kwargs):
            observed["num_predict"] = kwargs.get("num_predict")
            observed["num_ctx"] = kwargs.get("num_ctx")
            return json.dumps({
                "editorials": [
                    {"id": "a", "title": "Title A", "hook": "A concise hook", "why": "Verified source", "rank": 1},
                    {"id": "b", "title": "Title B", "hook": "Another concise hook", "why": "Verified source", "rank": 2},
                    {"id": "c", "title": "Title C", "hook": "Third concise hook", "why": "Verified source", "rank": 3},
                ]
            })

        try:
            worker.ollama_chat = fake_ollama_chat
            result = make_editorial({
                "language": "ru",
                "candidates": [
                    {"id": "a", "title": "Source A"},
                    {"id": "b", "title": "Source B"},
                    {"id": "c", "title": "Source C"},
                ],
            })
            self.assertEqual(len(result["editorials"]), 3)
            self.assertEqual(observed["num_predict"], 1200)
            self.assertEqual(observed["num_ctx"], 8192)
            self.assertLessEqual(max(len(row["hook"]) for row in result["editorials"]), 90)
            self.assertLessEqual(max(len(row["why"]) for row in result["editorials"]), 100)
        finally:
            worker.ollama_chat = original

    def test_deck_falls_back_when_model_returns_too_few_verified_ids(self):
        import local_content_ai_worker as worker
        original = worker.ollama_chat
        try:
            worker.ollama_chat = lambda *args, **kwargs: json.dumps({
                "title": "x", "message": "y", "card_ids": ["valid-1", "invented"],
            })
            result = make_deck({
                "prompt": "players", "language": "en", "target_card_count": 20,
                "catalog": [{"id": "valid-1"}, {"id": "valid-2"}, {"id": "valid-3"}],
            })
            self.assertEqual(result["selection_mode"], "verified_catalog_fallback")
            self.assertEqual(result["card_ids"], ["valid-1", "valid-2", "valid-3"])
            self.assertIn("verified catalogue", result["message"])
        finally:
            worker.ollama_chat = original

    def test_deck_rejects_a_catalog_with_fewer_than_three_source_rows(self):
        import local_content_ai_worker as worker
        original = worker.ollama_chat
        called = []
        try:
            worker.ollama_chat = lambda *args, **kwargs: (
                called.append(True) or json.dumps({"card_ids": ["valid-1", "valid-2"]})
            )
            with self.assertRaisesRegex(ValueError, "empty_card_catalog"):
                make_deck({
                    "prompt": "players", "language": "en", "target_card_count": 20,
                    "catalog": [{"id": "valid-1"}, {"id": "valid-2"}],
                })
            self.assertEqual(called, [])
        finally:
            worker.ollama_chat = original

    def test_digest_summary_removes_score_connectors_without_leaving_gaps(self):
        import local_content_ai_worker as worker
        original = worker.ollama_chat
        try:
            worker.ollama_chat = lambda *args, **kwargs: (
                "Манчестер Юнайтед уступил Ньюкаслу со счетом 1:2, а Ливерпуль "
                "победил Сандерленд со счётом 2:0. Матчи повлияли на положение "
                "команд в таблице. Следующие туры определят дальнейшую борьбу."
            )
            result = make_digest_summary({"lang": "ru", "topics": [], "results": []})
            summary = result["summary"]
            self.assertNotRegex(summary, r"\b\d+\s*[:–-]\s*\d+\b")
            self.assertNotIn("со счетом", summary.lower())
            self.assertNotIn("со счётом", summary.lower())
            self.assertIn("уступил Ньюкаслу", summary)
            self.assertIn("победил Сандерленд", summary)
            self.assertNotRegex(summary, r"\s[,.;:]")
        finally:
            worker.ollama_chat = original

    def test_summary_prompt_is_bounded_and_score_free(self):
        import local_content_ai_worker as worker
        original = worker.ollama_chat
        try:
            worker.ollama_chat = lambda *args, **kwargs: (
                "Madrid won after a disciplined performance. Arsenal drew in a difficult "
                "away match. Several European sides advanced to the next round. The coming "
                "fixtures will decide the group standings."
            )
            result = make_digest_summary({"lang": "en", "topics": [], "results": []})
            self.assertNotRegex(result["summary"], r"\b\d+\s*[:–-]\s*\d+\b")
        finally:
            worker.ollama_chat = original

    def test_clip_candidates_use_local_rpc_independent_of_paid_llm_switch(self):
        import local_content_ai_worker as worker

        calls = []
        original_rest_get = worker.rest_get
        original_rpc = worker.rpc
        original_enqueue = worker.enqueue_job
        try:
            worker.rest_get = lambda _path: []
            worker.rpc = lambda name, payload: (
                calls.append((name, payload)) or [{
                    "video_id": "clip-123",
                    "title": "MATCH HIGHLIGHTS!!!",
                    "channel": "League",
                }]
            )
            enqueued = []
            worker.enqueue_job = lambda kind, payload, key: enqueued.append((kind, payload, key))

            count = worker.enqueue_digest_content()

            self.assertEqual(count, 1)
            self.assertEqual(calls, [(
                "local_ai_goal_clips_needing_title",
                {"p_limit": 2},
            )])
            self.assertEqual(enqueued[0][0], "digest_clip_title")
            self.assertEqual(enqueued[0][1]["video_id"], "clip-123")
        finally:
            worker.rest_get = original_rest_get
            worker.rpc = original_rpc
            worker.enqueue_job = original_enqueue

    def test_worker_run_clears_failure_after_same_job_succeeds_on_retry(self):
        import local_content_ai_worker as worker

        job = {
            "id": "retry-job",
            "kind": "smart_deck_build",
            "payload": {},
        }
        claim_results = [[job], [job], []]
        process_calls = 0

        def fake_rpc(name, payload):
            if name == "claim_local_ai_job":
                return claim_results.pop(0)
            if name == "fail_local_ai_job":
                return "queued"
            if name == "complete_local_ai_job":
                return True
            self.fail(f"unexpected RPC call: {name}")

        def fake_process(_job):
            nonlocal process_calls
            process_calls += 1
            if process_calls == 1:
                raise ValueError("temporary local model decode abort")
            return {"title": "Verified deck", "message": "3 cards", "card_ids": ["a", "b", "c"]}

        with (
            patch.object(worker, "SUPABASE_URL", "https://example.supabase.co"),
            patch.object(worker, "SUPABASE_KEY", "test-key"),
            patch.object(worker, "enqueue_digest_content", lambda: 0),
            patch.object(worker, "rpc", side_effect=fake_rpc),
            patch.object(worker, "process", side_effect=fake_process),
            patch.object(worker, "persist_result", lambda _job, _result: None),
        ):
            self.assertEqual(worker.run(max_jobs=3), 1)
        self.assertEqual(process_calls, 2)

    def test_worker_run_fails_closed_when_a_claimed_job_is_requeued(self):
        import local_content_ai_worker as worker

        job = {
            "id": "test-job",
            "kind": "smart_deck_build",
            "payload": {},
        }
        claim_results = [[job], []]

        def fake_rpc(name, payload):
            if name == "claim_local_ai_job":
                return claim_results.pop(0)
            if name == "fail_local_ai_job":
                return "queued"
            self.fail(f"unexpected RPC call: {name}")

        with (
            patch.object(worker, "SUPABASE_URL", "https://example.supabase.co"),
            patch.object(worker, "SUPABASE_KEY", "test-key"),
            patch.object(worker, "enqueue_digest_content", lambda: 0),
            patch.object(worker, "rpc", side_effect=fake_rpc),
            patch.object(
                worker,
                "process",
                side_effect=ValueError("truncated model JSON"),
            ),
        ):
            with self.assertRaisesRegex(RuntimeError, "local_ai_unresolved_job_failures=1"):
                worker.run(max_jobs=1)

    def test_news_summary_rejects_empty_response(self):
        import local_content_ai_worker as worker
        original = worker.ollama_chat
        try:
            worker.ollama_chat = lambda *args, **kwargs: " "
            with self.assertRaises(ValueError):
                make_news_summary({"lang": "ru", "title": "t", "description": "d" * 50})
        finally:
            worker.ollama_chat = original


    def test_ollama_chat_passes_bounded_repeat_penalty_to_local_runtime(self):
        import local_content_ai_worker as worker

        with patch.object(
            worker,
            "request_json",
            return_value={"message": {"content": "verified response"}},
        ) as request:
            result = worker.ollama_chat(
                "system",
                "user",
                json_mode=True,
                num_predict=321,
                num_ctx=12_000,
                repeat_penalty=1.15,
            )

        self.assertEqual(result, "verified response")
        payload = request.call_args.args[1]
        self.assertEqual(payload["options"]["repeat_penalty"], 1.15)
        self.assertEqual(payload["options"]["num_predict"], 321)
        self.assertEqual(payload["options"]["num_ctx"], 8192)
        self.assertEqual(payload["format"], "json")

    def test_ollama_chat_passes_json_schema_to_local_model_format(self):
        import local_content_ai_worker as worker

        schema = {
            "type": "object",
            "properties": {
                "card_indices": {
                    "type": "array",
                    "items": {"type": "integer", "minimum": 1, "maximum": 100},
                    "minItems": 100,
                    "maxItems": 100,
                    "uniqueItems": True,
                }
            },
            "required": ["card_indices"],
            "additionalProperties": False,
        }
        with patch.object(
            worker,
            "request_json",
            return_value={"message": {"content": '{"card_indices":[1,2,3]}'}},
        ) as request:
            worker.ollama_chat(
                "system",
                "user",
                json_schema=schema,
                num_predict=1200,
            )
        payload = request.call_args.args[1]
        self.assertEqual(payload["format"], schema)
        self.assertNotEqual(payload["format"], "json")

    def test_ollama_chat_rejects_unsafe_repeat_penalty_before_request(self):
        import local_content_ai_worker as worker

        with patch.object(worker, "request_json") as request:
            for penalty in (0.99, 2.01):
                with self.subTest(penalty=penalty):
                    with self.assertRaisesRegex(
                        ValueError, "invalid_local_model_repeat_penalty"
                    ):
                        worker.ollama_chat("system", "user", repeat_penalty=penalty)
        request.assert_not_called()


if __name__ == "__main__":
    unittest.main()
