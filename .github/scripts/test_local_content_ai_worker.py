import json
import unittest

from local_content_ai_worker import (
    make_deck,
    make_digest_summary,
    make_news_summary,
    parse_json_object,
)


class LocalContentAiWorkerTests(unittest.TestCase):
    def test_parse_json_object_accepts_fenced_json(self):
        self.assertEqual(parse_json_object('```json\n{"card_ids":["a"]}\n```'), {"card_ids": ["a"]})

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
