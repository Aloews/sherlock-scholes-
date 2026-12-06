from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch

import cards_pageviews_world as world


NOW = datetime(2026, 12, 6, 12, 0, tzinfo=timezone.utc)


def stamp(days_ago):
    return (NOW - timedelta(days=days_ago)).isoformat()


def test_never_collected_player_is_due_even_when_fame_is_null():
    assert world.card_pageviews_due({
        "fame": None,
        "pageviews_status": "pending",
        "pageviews_checked_at": None,
    }, now=NOW)


def test_partial_failures_retry_after_one_day_not_after_full_refresh_window():
    card = {
        "fame": None,
        "pageviews_status": "partial",
        "pageviews_checked_at": stamp(0.5),
    }
    assert not world.card_pageviews_due(card, now=NOW)
    assert world.card_pageviews_due({**card, "pageviews_checked_at": stamp(2)}, now=NOW)


def test_unresolved_qid_retries_after_thirty_days():
    card = {
        "fame": None,
        "pageviews_status": "unresolved",
        "pageviews_checked_at": stamp(29),
    }
    assert not world.card_pageviews_due(card, now=NOW)
    assert world.card_pageviews_due({**card, "pageviews_checked_at": stamp(31)}, now=NOW)


def test_checked_no_data_player_retries_after_ninety_days():
    card = {
        "fame": None,
        "pageviews_status": "no_data",
        "pageviews_checked_at": stamp(89),
        "pageviews_world_checked_at": stamp(89),
    }
    assert not world.card_pageviews_due(card, now=NOW)
    assert world.card_pageviews_due({**card, "pageviews_checked_at": stamp(91)}, now=NOW)


def test_measured_player_refreshes_rolling_twelve_month_window_after_180_days():
    card = {
        "fame": 74,
        "pageviews_status": "complete",
        "pageviews_checked_at": stamp(179),
        "pageviews_world_checked_at": stamp(179),
    }
    assert not world.card_pageviews_due(card, now=NOW)
    assert world.card_pageviews_due({**card, "pageviews_checked_at": stamp(181)}, now=NOW)


def test_scoped_home_pass_waits_for_scheduled_home_refresh_but_is_due_for_world_pass():
    card = {
        "fame": None,
        "pageviews_status": "scoped",
        "pageviews_checked_at": stamp(10),
    }
    assert not world.card_pageviews_due(card, now=NOW, require_all_languages=False)
    assert world.card_pageviews_due(card, now=NOW, require_all_languages=True)


def test_queue_reads_active_unranked_first_and_does_not_prioritize_fame_descending():
    pending = {
        "id": "unranked-pending",
        "name": "Unranked player",
        "active": True,
        "fame": None,
        "wikidata_qid": "Q123",
        "pageviews_i18n": None,
        "pageviews_checked_at": None,
        "pageviews_status": "pending",
        "country": "PL",
    }
    recently_checked = {
        "id": "recently-measured",
        "name": "Known player",
        "active": True,
        "fame": 99,
        "wikidata_qid": "Q456",
        "pageviews_i18n": {"en": 12},
        "pageviews_checked_at": stamp(1),
        "pageviews_status": "complete",
        "country": "GB",
    }
    inactive = {
        "id": "inactive",
        "name": "Inactive player",
        "active": False,
        "fame": None,
        "wikidata_qid": "Q789",
        "pageviews_i18n": None,
        "pageviews_checked_at": None,
        "pageviews_status": "pending",
        "country": "BR",
    }

    def fake_sb(table, params):
        assert table == "cards"
        assert params["active"] == "is.true"
        assert params["category"] == "in.(player,woman)"
        assert params["order"] == "fame.asc.nullsfirst,pageviews_checked_at.asc.nullsfirst,id.asc"
        # PostgREST applies active=true before returning rows.
        return SimpleNamespace(json=lambda: [pending, recently_checked])

    with patch.object(world.pvi, "sb", side_effect=fake_sb):
        result = world.pick_cards(1, True, {}, now=NOW)

    assert [card["id"] for card in result] == ["unranked-pending"]
    assert inactive["active"] is False



def test_home_attempt_does_not_extend_completed_world_snapshot_refresh_deadline():
    card = {
        "fame": 70,
        "pageviews_status": "complete",
        "pageviews_checked_at": stamp(0.1),
        "pageviews_world_checked_at": stamp(181),
    }
    assert world.card_pageviews_due(card, now=NOW, require_all_languages=True)
    assert not world.card_pageviews_due(card, now=NOW, require_all_languages=False)


def test_complete_status_without_world_snapshot_is_due_for_first_global_pass():
    card = {
        "fame": 50,
        "pageviews_status": "complete",
        "pageviews_checked_at": stamp(0),
        "pageviews_world_checked_at": None,
    }
    assert world.card_pageviews_due(card, now=NOW, require_all_languages=True)
