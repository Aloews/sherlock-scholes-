import json
import unittest

from local_content_ai_worker import (
    make_deck,
    make_digest_summary,
    make_news_summary,
    parse_json_object,
    require_single_row,
    select_news_candidates,
)


class LocalContentAiWorkerTests(unittest.TestCase):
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
        try:
            worker.ollama_chat = lambda *args, **kwargs: json.dumps({
                "title": "Premier League",
                "message": "Ready",
                "card_ids": ["valid-1", "invented-id", "valid-2", "valid-1", "valid-3"],
            })
            payload = {
                "prompt": "football players",
                "language": "en",
                "target_card_count": 3,
                "catalog": [{"id": f"valid-{n}"} for n in range(1, 4)],
            }
            result = make_deck(payload)
            self.assertEqual(result["card_ids"], ["valid-1", "valid-2", "valid-3"])
        finally:
            worker.ollama_chat = original

    def test_deck_rejects_too_few_verified_ids(self):
        import local_content_ai_worker as worker
        original = worker.ollama_chat
        try:
            worker.ollama_chat = lambda *args, **kwargs: json.dumps({
                "title": "x", "message": "y", "card_ids": ["valid-1", "invented"],
            })
            with self.assertRaises(ValueError):
                make_deck({
                    "prompt": "players", "language": "en", "target_card_count": 20,
                    "catalog": [{"id": "valid-1"}, {"id": "valid-2"}, {"id": "valid-3"}],
                })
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

    def test_news_summary_rejects_empty_response(self):
        import local_content_ai_worker as worker
        original = worker.ollama_chat
        try:
            worker.ollama_chat = lambda *args, **kwargs: " "
            with self.assertRaises(ValueError):
                make_news_summary({"lang": "ru", "title": "t", "description": "d" * 50})
        finally:
            worker.ollama_chat = original


if __name__ == "__main__":
    unittest.main()
