#!/usr/bin/env python3
"""Exercise the real local Qwen 100-card selection path with synthetic data only."""
from __future__ import annotations

import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import local_content_ai_worker as worker  # noqa: E402


def main() -> int:
    target = 100
    candidate_count = 200
    catalog = [
        {
            "id": f"00000000-0000-4000-8000-{index:012d}",
            "name": f"Тестовый футболист {index:03d}",
            "name_en": f"Synthetic footballer {index:03d}",
            "category": "player",
            "country": "RU",
            "position_ru": ("Вратарь", "Защитник", "Полузащитник", "Нападающий")[index % 4],
            "tags": ["Россия", "2000-е", "тестовые данные"],
            "legend_career": {
                "clubs": [{"club": f"Тестовый клуб {index % 8 + 1}", "years": "2000-2009"}]
            },
            "fame": 1000 - index,
        }
        for index in range(1, candidate_count + 1)
    ]
    result = worker.make_deck({
        "prompt": "Собери колоду из 100 футболистов из переданного каталога",
        "language": "ru",
        "target_card_count": target,
        "current_card_ids": [],
        "catalog": catalog,
    })
    expected = {row["id"] for row in catalog}
    selected = result.get("card_ids")
    if not isinstance(selected, list):
        raise RuntimeError("qwen_100_card_result_missing_ids")
    if len(selected) != target:
        raise RuntimeError(f"qwen_100_card_count_mismatch:{len(selected)}")
    if len(set(selected)) != target or not set(selected).issubset(expected):
        raise RuntimeError("qwen_100_card_ids_invalid")
    selection_mode = result.get("selection_mode")
    if selection_mode != "local_qwen":
        raise RuntimeError(
            f"qwen_100_card_smoke_rejected_non_model_selection:{selection_mode or 'missing'}"
        )
    if not result.get("title") or not result.get("message"):
        raise RuntimeError("qwen_100_card_labels_missing")
    print(
        f"real_local_qwen_100_card_smoke=passed model={worker.MODEL} "
        f"count={len(selected)} catalog={len(catalog)} "
        f"selection_mode={selection_mode} timeout_seconds={worker.TIMEOUT_SECONDS}"
    )
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(
            f"real_local_qwen_100_card_smoke=failed "
            f"{type(exc).__name__}:{str(exc)[:240]}",
            file=sys.stderr,
        )
        raise
