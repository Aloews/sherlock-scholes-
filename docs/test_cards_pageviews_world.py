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
    assert world.card_pageviews_due({
        **card,
        "pageviews_checked_at": stamp(91),
        "pageviews_world_checked_at": stamp(91),
    }, now=NOW)


def test_measured_player_refreshes_rolling_twelve_month_window_after_180_days():
    card = {
        "fame": 74,
        "pageviews_status": "complete",
        "pageviews_checked_at": stamp(179),
        "pageviews_world_checked_at": stamp(179),
    }
    assert not world.card_pageviews_due(card, now=NOW)
    assert world.card_pageviews_due({
        **card,
        "pageviews_checked_at": stamp(181),
        "pageviews_world_checked_at": stamp(181),
    }, now=NOW)


def test_scoped_home_pass_waits_for_scheduled_home_refresh_but_is_due_for_world_pass():
    card = {
        "fame": None,
        "pageviews_status": "scoped",
        "pageviews_checked_at": stamp(10),
    }
    assert not world.card_pageviews_due(card, now=NOW, require_all_languages=False)
    assert world.card_pageviews_due(card, now=NOW, require_all_languages=True)


def test_partial_retries_are_prioritized_ahead_of_new_pending_backlog():
    partial = {
        "id": "partial-retry",
        "name": "Player with one failed language",
        "active": True,
        "fame": None,
        "wikidata_qid": "Q123",
        "pageviews_i18n": {"ru": 40},
        "pageviews_checked_at": stamp(2),
        "pageviews_world_checked_at": None,
        "pageviews_status": "partial",
        "country": "PL",
    }
    pending = {
        "id": "unranked-pending",
        "name": "Never-collected player",
        "active": True,
        "fame": None,
        "wikidata_qid": "Q456",
        "pageviews_i18n": None,
        "pageviews_checked_at": None,
        "pageviews_world_checked_at": None,
        "pageviews_status": "pending",
        "country": "GB",
    }
    calls = []

    def fake_sb(table, params):
        calls.append(params)
        assert table == "cards"
        assert params["active"] == "is.true"
        assert params["category"] == "in.(player,woman)"
        status = params["pageviews_status"].removeprefix("eq.")
        assert params["order"] == (
            "pageviews_checked_at.asc.nullsfirst,fame.asc.nullsfirst,id.asc"
            if status not in ("complete", "no_data")
            else "pageviews_world_checked_at.asc.nullsfirst,pageviews_checked_at.asc.nullsfirst,id.asc"
        )
        return SimpleNamespace(json=lambda: [partial] if status == "partial" else (
            [pending] if status == "pending" else []
        ))

    with patch.object(world.pvi, "sb", side_effect=fake_sb):
        result = world.pick_cards(1, True, {}, now=NOW)

    assert [card["id"] for card in result] == ["partial-retry"]
    assert calls[0]["pageviews_status"] == "eq.partial"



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



def test_pending_fame_null_backfill_precedes_legacy_scoped_records():
    pending = {
        "id": "missing-fame",
        "name": "Player with no Fame",
        "active": True,
        "fame": None,
        "wikidata_qid": "Q111",
        "pageviews_i18n": {},
        "pageviews_checked_at": None,
        "pageviews_world_checked_at": None,
        "pageviews_status": "pending",
        "country": "PL",
    }
    scoped = {
        "id": "legacy-fame",
        "name": "Player with legacy Fame",
        "active": True,
        "fame": 97,
        "wikidata_qid": "Q222",
        "pageviews_i18n": {"ru": 250},
        "pageviews_checked_at": None,
        "pageviews_world_checked_at": None,
        "pageviews_status": "scoped",
        "country": "GB",
    }
    calls = []

    def fake_sb(table, params):
        calls.append(params["pageviews_status"])
        status = params["pageviews_status"].removeprefix("eq.")
        rows = {"pending": [pending], "scoped": [scoped]}
        return SimpleNamespace(json=lambda: rows.get(status, []))

    with patch.object(world.pvi, "sb", side_effect=fake_sb):
        result = world.pick_cards(1, True, {}, now=NOW)

    assert [card["id"] for card in result] == ["missing-fame"]
    assert calls == ["eq.partial", "eq.pending"]



def test_partial_world_refresh_retries_only_missing_languages_even_if_snapshot_is_stale():
    card = {
        "fame": 70,
        "pageviews_status": "partial",
        "pageviews_checked_at": stamp(2),
        "pageviews_world_checked_at": stamp(181),
        "pageviews_i18n": {"ru": 10, "en": 20},
    }
    assert world.card_pageviews_due(card, now=NOW, require_all_languages=True)
    assert not world.should_refresh_world_snapshot(card, now=NOW)
    # The collector therefore uses want - have and re-requests only absent keys.


def test_complete_world_snapshot_still_refreshes_after_180_days():
    card = {
        "fame": 70,
        "pageviews_status": "complete",
        "pageviews_checked_at": stamp(181),
        "pageviews_world_checked_at": stamp(181),
    }
    assert world.should_refresh_world_snapshot(card, now=NOW, refresh_after_days=180)


def test_scoped_legacy_evidence_starts_immediate_world_snapshot():
    card = {
        "fame": 97,
        "pageviews_status": "scoped",
        "pageviews_checked_at": stamp(2),
        "pageviews_world_checked_at": None,
    }
    assert world.should_refresh_world_snapshot(card, now=NOW)



def test_daily_queue_interleaves_all_nonempty_states_before_weighted_backlog():
    states = {
        "partial": {
            "id": "p", "pageviews_status": "partial", "fame": None,
            "pageviews_checked_at": stamp(2), "pageviews_world_checked_at": None,
        },
        "pending": {
            "id": "n", "pageviews_status": "pending", "fame": None,
            "pageviews_checked_at": None, "pageviews_world_checked_at": None,
        },
        "unresolved": {
            "id": "u", "pageviews_status": "unresolved", "fame": None,
            "pageviews_checked_at": stamp(31), "pageviews_world_checked_at": None,
        },
        "scoped": {
            "id": "s", "pageviews_status": "scoped", "fame": 97,
            "pageviews_checked_at": stamp(181), "pageviews_world_checked_at": None,
        },
        "complete": {
            "id": "c", "pageviews_status": "complete", "fame": 70,
            "pageviews_checked_at": stamp(181), "pageviews_world_checked_at": stamp(181),
        },
        "no_data": {
            "id": "z", "pageviews_status": "no_data", "fame": None,
            "pageviews_checked_at": stamp(91), "pageviews_world_checked_at": stamp(91),
        },
    }

    def fake_sb(table, params):
        status = params["pageviews_status"].removeprefix("eq.")
        row = dict(states[status], active=True, name=status, country="PL",
                   wikidata_qid="Q1", pageviews_i18n={})
        return SimpleNamespace(json=lambda: [row])

    with patch.object(world.pvi, "sb", side_effect=fake_sb):
        result = world.pick_cards(600, True, {}, now=NOW)

    assert [card["pageviews_status"] for card in result[:6]] == [
        "partial", "pending", "unresolved", "scoped", "complete", "no_data",
    ]
    assert len(result) == 6
