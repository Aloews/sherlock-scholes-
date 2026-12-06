from datetime import date
from cards_tier_build import active_cards, dist, signals, tier_for


def test_nineteen_year_old_player_valued_at_sixty_million_is_prospect():
    card = {
        "category": "player",
        "born_on": "2007-01-01",
        "market_value_eur": 60_000_000,
        "market_value_at": "2026-10-01",
    }
    assert signals(card, today=date(2026, 10, 20))["prospect"] is True
    assert tier_for(card, today=date(2026, 10, 20)) == "prospect"


def test_prospect_requires_current_value_and_verified_birth_date():
    base = {
        "category": "player",
        "fame": 50,
        "pageviews_status": "complete",
        "born_on": "2007-01-01",
        "market_value_eur": 60_000_000,
    }
    assert tier_for({**base, "market_value_at": "2024-01-01"}, today=date(2026, 10, 20)) == "common"
    # Without a verified birth date, the card is not a Prospect; the independent
    # €50m current-value signal still makes it Rare.
    assert tier_for({**base, "market_value_at": "2026-10-01", "born_on": None}, today=date(2026, 10, 20)) == "rare"


def test_prospect_does_not_override_historic_legend_signals():
    card = {
        "category": "player",
        "born_on": "2007-01-01",
        "market_value_eur": 60_000_000,
        "market_value_at": "2026-10-01",
        "fame": 99,
        "facts": {"honours_source": "https://ru.wikipedia.org/wiki/Test_player","honours_synced_at": "2026-12-06T00:00:00+00:00","honours": [{"title": "Чемпион страны", "count": 1, "kind": "team"}]},
    }
    assert tier_for(card, today=date(2026, 10, 20)) == "legendary"





def test_top_five_percent_fame_promotes_to_epic_even_when_market_value_is_below_100m():
    card = {
        "category": "player",
        "fame": 97,
        "born_on": "1998-12-17",
        "market_value_eur": 80_000_000,
        "market_value_at": "2026-10-07",
    }
    assert tier_for(card, today=date(2026, 10, 27)) == "epic"
    assert signals(card, today=date(2026, 10, 27))["value_tier"] == "rare"


def test_top_five_percent_fame_stays_epic_when_market_value_is_stale():
    card = {"category": "player", "fame": 97, "market_value_eur": 80_000_000,
            "market_value_at": "2024-01-01"}
    assert tier_for(card, today=date(2026, 10, 27)) == "epic"


def test_fame_94_stays_rare_without_epic_market_value():
    assert tier_for({"category": "player", "fame": 94}) == "rare"


def test_high_fame_without_verified_honours_is_epic_not_legendary():
    assert tier_for({"category": "player", "fame": 99}) == "epic"


def test_legendary_fame_requires_verified_structured_honours():
    card = {
        "category": "player",
        "fame": 99,
        "facts": {"honours_source": "https://ru.wikipedia.org/wiki/Test_player","honours_synced_at": "2026-12-06T00:00:00+00:00","honours": [{"title": "Победитель Лиги чемпионов УЕФА", "count": 5, "kind": "team"}]},
    }
    assert tier_for(card) == "legendary"


def test_runner_up_or_finalist_keeps_fame_99_at_epic_not_legendary():
    card = {
        "category": "player",
        "fame": 99,
        "facts": {"honours_source": "https://ru.wikipedia.org/wiki/Test_player","honours_synced_at": "2026-12-06T00:00:00+00:00","honours": [{"title": "Финалист Лиги чемпионов УЕФА", "count": 3, "kind": "team"}]},
    }
    assert tier_for(card) == "epic"


def test_malformed_honours_do_not_grant_legendary_tier():
    card = {
        "category": "player",
        "fame": 99,
        "facts": {"honours_source": "https://ru.wikipedia.org/wiki/Test_player","honours_synced_at": "2026-12-06T00:00:00+00:00","honours": [{"title": "{{cite web |url=https", "count": 2022, "kind": "team"}]},
    }
    assert tier_for(card) == "epic"


def test_one_award_does_not_promote_a_low_fame_player_to_epic():
    card = {
        "category": "player",
        "fame": 50,
        "facts": {"titles": ["Обладатель Кубка страны"]},
        "born_on": "1998-01-01",
        "market_value_eur": 70_000_000,
        "market_value_at": "2026-10-01",
    }
    assert tier_for(card, today=date(2026, 10, 20)) == "rare"


def test_elite_current_market_value_lifts_low_fame_senior_to_epic():
    card = {
        "category": "player",
        "fame": 50,
        "born_on": "1998-01-01",
        "market_value_eur": 140_000_000,
        "market_value_at": "2026-10-01",
    }
    assert tier_for(card, today=date(2026, 10, 20)) == "epic"


def test_high_value_prospect_does_not_get_downgraded_by_ordinary_fame():
    card = {
        "category": "player",
        "fame": 58,
        "born_on": "2007-02-24",
        "market_value_eur": 60_000_000,
        "market_value_at": "2026-09-06",
    }
    assert tier_for(card, today=date(2026, 10, 27)) == "prospect"


def test_non_player_cannot_be_promoted_by_market_value():
    card = {
        "category": "club",
        "born_on": "2007-01-01",
        "market_value_eur": 60_000_000,
        "market_value_at": "2026-10-01",
    }
    assert tier_for(card, today=date(2026, 10, 20)) == "common"


def test_manually_curated_icon_tier_is_preserved():
    card = {"category": "player", "tier": "icon", "born_on": "2007-01-01", "market_value_eur": 60_000_000, "market_value_at": "2026-10-01"}
    assert tier_for(card, today=date(2026, 10, 20)) == "icon"


def test_active_tier_distribution_excludes_inactive_cards():
    cards = [
        {"active": True, "category": "player", "tier": "icon"},
        {"active": True, "category": "player", "fame": None, "pageviews_status": "complete"},
        {"active": False, "category": "player", "tier": "legendary", "fame": 100},
    ]
    active = active_cards(cards)
    counts = dist(active)
    assert len(active) == 2
    assert sum(counts.values()) == 2
    assert counts["icon"] == 1
    assert counts["common"] == 1


def test_active_card_filter_requires_explicit_active_true():
    cards = [
        {"active": True},
        {"active": False},
        {},
        {"active": None},
    ]
    assert active_cards(cards) == [{"active": True}]


def test_missing_fame_with_pending_pageviews_is_unranked_not_common():
    assert tier_for({
        "category": "player",
        "fame": None,
        "pageviews_status": "pending",
    }) == "unranked"


def test_missing_fame_with_unresolved_or_partial_pageviews_is_unranked():
    for status in ("partial", "unresolved"):
        assert tier_for({
            "category": "player",
            "fame": None,
            "pageviews_status": status,
        }) == "unranked"


def test_completed_world_snapshot_waits_for_fame_refresh_before_common_assignment():
    assert tier_for({
        "category": "player",
        "fame": None,
        "pageviews_status": "complete",
    }) == "unranked"
    assert tier_for({
        "category": "player",
        "fame": None,
        "pageviews_status": "no_data",
    }) == "common"


def test_market_value_can_promote_an_unranked_player_without_fabricating_fame():
    card = {
        "category": "player",
        "fame": None,
        "pageviews_status": "pending",
        "born_on": "1998-01-01",
        "market_value_eur": 150_000_000,
        "market_value_at": "2026-12-01",
    }
    assert tier_for(card, today=date(2026, 12, 6)) == "epic"
    assert card["fame"] is None


def test_non_player_with_missing_fame_is_not_marked_unranked():
    assert tier_for({
        "category": "club",
        "fame": None,
        "pageviews_status": "pending",
    }) == "common"



def test_missing_fame_for_women_footballer_is_unranked():
    assert tier_for({
        "category": "woman",
        "fame": None,
        "pageviews_status": "pending",
    }) == "unranked"



def test_manager_role_honours_do_not_make_player_legendary():
    card = {
        "category": "player",
        "fame": 99,
        "facts": {
            "honours_source": "https://ru.wikipedia.org/wiki/Test_player",
            "honours_synced_at": "2026-12-06T00:00:00+00:00",
            "honours": [
                {"title": "Чемпион Германии", "count": 3, "kind": "team", "role": "manager"}
            ]
        },
    }
    assert tier_for(card) == "epic"


def test_generic_summary_honours_do_not_make_player_legendary():
    card = {
        "category": "player",
        "fame": 99,
        "facts": {
            "honours_source": "https://ru.wikipedia.org/wiki/Test_player",
            "honours_synced_at": "2026-12-06T00:00:00+00:00",
            "honours": [
                {"title": "Итого", "count": 1, "kind": "team"}
            ]
        },
    }
    assert tier_for(card) == "epic"


def test_third_place_is_not_a_winning_honour():
    card = {
        "category": "player",
        "fame": 99,
        "facts": {
            "honours_source": "https://ru.wikipedia.org/wiki/Test_player",
            "honours_synced_at": "2026-12-06T00:00:00+00:00",
            "honours": [
                {"title": "Третье место в голосовании на звание лучшего игрока", "count": 1, "kind": "personal"}
            ]
        },
    }
    assert tier_for(card) == "epic"



def test_coach_card_with_player_honours_is_epic_not_legendary():
    card = {
        "category": "coach",
        "fame": 99,
        "facts": {
            "honours_source": "https://ru.wikipedia.org/wiki/Test_player",
            "honours_synced_at": "2026-12-06T00:00:00+00:00",
            "honours": [
                {"title": "Победитель Лиги чемпионов УЕФА", "count": 1, "kind": "team", "role": "player"}
            ]
        },
    }
    assert tier_for(card) == "epic"



def test_fame99_club_with_verified_entity_honour_can_be_legendary():
    card = {
        "category": "club",
        "fame": 99,
        "facts": {
            "honours_source": "https://ru.wikipedia.org/wiki/Test_player",
            "honours_synced_at": "2026-12-06T00:00:00+00:00",
            "honours": [
                {"title": "Женский клуб года 2026", "count": 1, "kind": "team"}
            ]
        },
    }
    assert tier_for(card) == "legendary"



def test_coach_with_manager_role_honour_can_be_legendary():
    card = {
        "category": "coach",
        "fame": 99,
        "facts": {
            "honours_source": "https://ru.wikipedia.org/wiki/Test_player",
            "honours_synced_at": "2026-12-06T00:00:00+00:00",
            "honours": [
                {"title": "Чемпион Германии", "count": 3, "kind": "team", "role": "manager"}
            ]
        },
    }
    assert tier_for(card) == "legendary"


def test_club_player_role_honour_does_not_make_club_legendary():
    card = {
        "category": "club",
        "fame": 99,
        "facts": {
            "honours_source": "https://ru.wikipedia.org/wiki/Test_player",
            "honours_synced_at": "2026-12-06T00:00:00+00:00",
            "honours": [
                {"title": "Победитель Лиги чемпионов УЕФА", "count": 1, "kind": "team", "role": "player"}
            ]
        },
    }
    assert tier_for(card) == "epic"



def test_zero_or_malformed_honour_count_does_not_grant_legendary():
    for raw_count in (0, "0", "1.0", "not-a-number", True, 1_000_000_000):
        card = {
            "category": "player",
            "fame": 99,
            "facts": {
                "honours_source": "https://ru.wikipedia.org/wiki/Test_player",
                "honours_synced_at": "2026-12-06T00:00:00+00:00",
                "honours": [
                    {"title": "Победитель Лиги чемпионов УЕФА", "count": raw_count, "kind": "team"}
                ]
            },
        }
        assert tier_for(card) == "epic"



def test_structured_awards_without_source_and_sync_are_not_verified():
    card = {
        "category": "player",
        "fame": 99,
        "facts": {
            "honours": [
                {"title": "Победитель Лиги чемпионов УЕФА", "count": 1, "kind": "team"}
            ]
        },
    }
    assert tier_for(card) == "epic"


def test_invalid_honour_source_or_sync_timestamp_is_not_verified():
    award = [{"title": "Победитель Лиги чемпионов УЕФА", "count": 1, "kind": "team"}]
    for source, synced_at in (
        ("not-a-url", "2026-12-06T00:00:00+00:00"),
        ("https://ru.wikipedia.org/wiki/Test", "not-a-date"),
        ("", "2026-12-06T00:00:00+00:00"),
    ):
        card = {
            "category": "player",
            "fame": 99,
            "facts": {
                "honours_source": source,
                "honours_synced_at": synced_at,
                "honours": award,
            },
        }
        assert tier_for(card) == "epic"



def test_naive_honour_sync_timestamp_is_not_verified():
    card = {
        "category": "player",
        "fame": 99,
        "facts": {
            "honours_source": "https://ru.wikipedia.org/wiki/Test",
            "honours_synced_at": "2026-12-06T00:00:00",
            "honours": [
                {"title": "Победитель Лиги чемпионов УЕФА", "count": 1, "kind": "team"}
            ],
        },
    }
    assert tier_for(card) == "epic"



def test_impossible_honour_sync_calendar_date_is_not_verified():
    card = {
        "category": "player",
        "fame": 99,
        "facts": {
            "honours_source": "https://ru.wikipedia.org/wiki/Test",
            "honours_synced_at": "2026-99-99T00:00:00+00:00",
            "honours": [
                {"title": "Победитель Лиги чемпионов УЕФА", "count": 1, "kind": "team"}
            ],
        },
    }
    assert tier_for(card) == "epic"
