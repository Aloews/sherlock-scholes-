"""Dry-run or apply the same rarity-tier rules as public.card_tier_for_signals."""
import os
import re
import sys
from datetime import date, datetime

import requests
from dotenv import load_dotenv

HERE = os.path.dirname(__file__)
SCRAPER = os.path.join(HERE, "..", "football_scraper")
APPLY = os.environ.get("APPLY") == "1"

TIERS = ("icon", "legendary", "epic", "prospect", "rare", "common", "unranked")
NON_WIN_HONOUR = re.compile(
    r"финалист|полуфиналист|вице-чемпион|серебряный приз[её]р|бронзовый приз[её]р|второе место|третье место|третий игрок|silver medalist|silver medallist|bronze medalist|bronze medallist|third.?place|third.?placed|semi.?finalist|участник|номинант|runner.?up|finalist|participant|nominee",
    re.I,
)
VALUE_MAX_AGE_DAYS = 548
PROSPECT_VALUE_20 = 20_000_000
PROSPECT_VALUE_23 = 40_000_000
RARE_VALUE = 50_000_000
EPIC_VALUE = 100_000_000


def fetch_all(url, key, table, sel):
    out, offset = [], 0
    while True:
        response = requests.get(
            url.rstrip("/") + f"/rest/v1/{table}",
            headers={"apikey": key, "Authorization": "Bearer " + key},
            params={"select": sel, "order": "id.asc", "limit": 1000, "offset": offset},
            timeout=30,
        )
        response.raise_for_status()
        page = response.json()
        out.extend(page)
        if len(page) < 1000:
            return out
        offset += 1000


def has_verified_honours(card):
    facts = card.get("facts")
    if not isinstance(facts, dict):
        return False
    honours = facts.get("honours")
    if not isinstance(honours, list):
        return False

    source = str(facts.get("honours_source") or "").strip()
    if not re.fullmatch(r"https?://\S+", source, flags=re.I):
        return False
    synced_at = str(facts.get("honours_synced_at") or "").strip()
    try:
        parsed_synced_at = datetime.fromisoformat(synced_at.replace("Z", "+00:00"))
        if parsed_synced_at.tzinfo is None:
            return False
    except (TypeError, ValueError):
        return False

    category = str(card.get("category") or "player").strip().casefold()
    if category in {"player", "woman"}:
        allowed_roles = {"", "player"}
    elif category == "coach":
        allowed_roles = {"manager"}
    elif category == "club":
        allowed_roles = {"", "club", "team"}
    else:
        return False

    for item in honours:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or "").strip()
        role = str(item.get("role") or "").strip().casefold()
        kind = str(item.get("kind") or "").strip().casefold()
        normalized = title.casefold().strip(" «»„“”\\\".,:;!?")
        raw_count = item.get("count")
        if raw_count is None or raw_count == "":
            count = 1
        elif isinstance(raw_count, int) and not isinstance(raw_count, bool):
            count = raw_count
        elif isinstance(raw_count, str) and re.fullmatch(r"[1-9][0-9]{0,8}", raw_count):
            count = int(raw_count)
        else:
            count = 0
        if (len(title) >= 3 and 1 <= count <= 999_999_999
                and role in allowed_roles
                and kind in {"team", "personal"}
                and not re.search(r"\{\{|\}\}|\|url\s*=|https?://", title, re.I)
                and normalized not in {"награда", "награды", "итого", "всего за карьеру", "career total", "career totals", "total"}
                and not NON_WIN_HONOUR.search(title)):
            return True
    return False


def fame_tier(fame, verified_honours=False, category="player", pageviews_status="pending"):
    # Missing evidence is a collection state, not a Common-tier judgment.
    if fame is None:
        if category in ("player", "woman") and pageviews_status in ("pending", "partial", "scoped", "unresolved", "complete"):
            return "unranked"
        return "common"
    try:
        fame = int(fame)
    except (TypeError, ValueError):
        return "unranked" if category in ("player", "woman") else "common"
    # Fame is already a 0-100 percentile over the fully measured football cohort.
    # Top 1% plus a verified winning honour is Legendary; top 5% is Epic.
    # Achievements validate Legendary but are not a second fame signal.
    if fame >= 99 and verified_honours:
        return "legendary"
    if fame >= 95:
        return "epic"
    if fame >= 75:
        return "rare"
    return "common"


def signals(card, today=None):
    today = today or date.today()
    age = None
    try:
        born = date.fromisoformat(str(card.get("born_on"))[:10])
        age = today.year - born.year - ((today.month, today.day) < (born.month, born.day))
    except (TypeError, ValueError):
        pass

    value = 0
    try:
        value = int(card.get("market_value_eur") or 0)
    except (TypeError, ValueError):
        pass

    value_is_current = False
    try:
        valued_at = date.fromisoformat(str(card.get("market_value_at"))[:10])
        value_is_current = 0 <= (today - valued_at).days <= VALUE_MAX_AGE_DAYS
    except (TypeError, ValueError):
        pass

    prospect = (
        card.get("category") in ("player", "woman")
        and age is not None
        and 16 <= age <= 23
        and value_is_current
        and ((age <= 20 and value >= PROSPECT_VALUE_20)
             or (age <= 23 and value >= PROSPECT_VALUE_23))
    )

    value_tier = "common"
    if card.get("category") in ("player", "woman") and value_is_current:
        if value >= EPIC_VALUE:
            value_tier = "epic"
        elif prospect:
            value_tier = "prospect"
        elif value >= RARE_VALUE:
            value_tier = "rare"

    return {
        "age": age,
        "value": value,
        "value_is_current": value_is_current,
        "value_tier": value_tier,
        "has_verified_honours": has_verified_honours(card),
        "fame_tier": fame_tier(card.get("fame"), has_verified_honours(card),
                               card.get("category") or "player",
                               card.get("pageviews_status") or "pending"),
        "prospect": prospect,
    }


def tier_for(card, today=None):
    if card.get("tier") == "icon":
        return "icon"

    base = fame_tier(card.get("fame"), has_verified_honours(card),
                     card.get("category") or "player",
                     card.get("pageviews_status") or "pending")
    if card.get("category") not in ("player", "woman"):
        return base

    s = signals(card, today=today)
    if not s["value_is_current"]:
        return base

    value_tier = s["value_tier"]
    if base == "legendary":
        return "legendary"
    if base == "epic" or value_tier == "epic":
        return "epic"
    if base == "prospect" or value_tier == "prospect":
        return "prospect"
    if base == "rare" or value_tier == "rare":
        return "rare"
    return "common"


def dist(cards):
    result = {tier: 0 for tier in TIERS}
    for card in cards:
        result[tier_for(card)] += 1
    return result


def active_cards(cards):
    """Return only cards that can actually be dealt by the game."""
    return [card for card in cards if card.get("active") is True]


def main():
    load_dotenv(os.path.join(SCRAPER, ".env"))
    url = os.environ.get("SUPABASE_URL")
    key = os.environ.get("SUPABASE_KEY")
    if not (url and key):
        raise SystemExit("SUPABASE_URL / SUPABASE_KEY not set (.env)")

    headers = {
        "apikey": key,
        "Authorization": "Bearer " + key,
        "Content-Type": "application/json",
        "Prefer": "return=minimal",
    }
    columns = "id,name,category,fame,born_on,market_value_eur,market_value_at,tier,facts,active,pageviews_status"
    cards = fetch_all(url, key, "cards", columns)
    active = active_cards(cards)
    players = [card for card in active if card.get("category") in ("player", "woman")]
    inactive_count = len(cards) - len(active)
    fame_known = sum(card.get("fame") is not None for card in players)
    fame_missing = len(players) - fame_known

    print("CARD TIERS — " + ("APPLY" if APPLY else "DRY-RUN"))
    print("cards_total=%d active=%d inactive=%d active_players=%d" % (
        len(cards), len(active), inactive_count, len(players)
    ))
    print("active_player_fame: known=%d missing=%d (%0.1f%% missing)" % (
        fame_known, fame_missing, 100 * fame_missing / max(len(players), 1)
    ))
    for label, pool in (("ALL ACTIVE CARDS", active), ("ACTIVE PLAYERS/WOMEN", players)):
        counts = dist(pool)
        print("\n%s — %d cards" % (label, len(pool)))
        for tier in TIERS:
            print("%-10s %6d (%5.1f%%)" % (
                tier, counts[tier], 100 * counts[tier] / max(len(pool), 1)
            ))

    print("\nExamples by tier (active players/women):")
    for tier in TIERS:
        examples = sorted(
            (card for card in players if tier_for(card) == tier),
            key=lambda card: (
                -(int(card.get("market_value_eur") or 0)),
                -(int(card.get("fame") or 0)),
                card.get("name") or "",
            ),
        )
        print("\n%s (%d)" % (tier.upper(), len(examples)))
        for card in examples[:8]:
            s = signals(card)
            reasons = ["fame=%s/%s" % (card.get("fame"), s["fame_tier"])]
            if s["value_is_current"] and s["value"]:
                reasons.append("value=€%s/%s" % (format(s["value"], ","), s["value_tier"]))
            elif card.get("market_value_eur") is not None:
                reasons.append("value=stale-or-undated")
            print("  %-28s %s" % ((card.get("name") or "")[:28], "; ".join(reasons)))

    changed = [card for card in cards if tier_for(card) != card.get("tier")]
    changed_active = sum(card.get("active") is True for card in changed)
    changed_inactive = len(changed) - changed_active
    print("\nTier corrections required: active=%d inactive=%d total=%d" % (
        changed_active, changed_inactive, len(changed)
    ))
    if not APPLY:
        print("DRY-RUN — no database changes.")
        return

    for card in changed:
        response = requests.patch(
            url.rstrip("/") + "/rest/v1/cards",
            headers=headers,
            params={"id": "eq." + str(card["id"])},
            json={"tier": tier_for(card)},
            timeout=30,
        )
        response.raise_for_status()
    print("Updated tiers: %d" % len(changed))


if __name__ == "__main__":
    main()
