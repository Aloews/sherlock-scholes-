# -*- coding: utf-8 -*-
"""Просмотры по ВСЕМ языковым разделам, а не по девяти локалям интерфейса.

ЗАЧЕМ, ОДНИМ ЗАМЕРОМ. `cards.pageviews_i18n` наполнялся списком
LANGS = ru en es pt fr zh ja ko ar — это девять локалей ПРИЛОЖЕНИЯ, а не
девять языков, на которых читают про футболистов. Замер 04.09.2026 на боевых
данных:

    активных игроков                                     2918
    из них БЕЗ ЕДИНОГО просмотра на языке своей страны    1452   (49.8 %)

Половина колоды. Турка меряют по-русски и по-испански, поляка — по-английски
и по-арабски, серба, украинца, грека, иранца, вьетнамца — тем же. Кореец,
японец и китаец в девятку попали, и именно поэтому дыра выглядела маленькой:
её закрывали как раз те три языка, из-за которых её и заметили.

ЧТО СОБИРАЕТСЯ. Языки берутся не списком, а ИЗ САМОЙ СУЩНОСТИ: `wbgetentities`
отдаёт sitelinks — все разделы, где статья про этого человека есть. Из них
спрашиваются:

  --home  (по умолчанию)  языки страны карточки (country_wiki_lang) плюс
                          девять локалей. Дёшево и закрывает ту самую дыру.
  --all                   все разделы, где статья есть. Дороже примерно
                          вдвое (медиана 20 разделов на карточку, среднее
                          21.6, максимум 54 — замер на 50 новых карточках),
                          зато `fame_world` становится настоящей суммой.

⚠️ УЖЕ СОБРАННЫЙ ЯЗЫК НЕ ПЕРЕСПРАШИВАЕТСЯ ВНУТРИ СВЕЖЕГО СНИМКА. Повторный
прогон добирает отсутствующие языки; полный all-language снимок обновляется
целиком каждые 180 дней (или через 90 дней, пока глобальная Fame не известна).
При сбое ключ не остаётся в кеше, иначе старое число маскировало бы retry.

⚠️ ЗАПИСЬ — СЛИЯНИЕ ДЛЯ ЧАСТИЧНЫХ ПАЧЕК, ЗАМЕНА ДЛЯ ЗАВЕРШЁННОГО WORLD PASS.
`merge_card_pageviews` объединяет успешные языки, удаляет ключи неудачных
запросов и заменяет JSONB только после проверки всех текущих sitelinks.
Так сохраняется прогресс и одновременно удаляются устаревшие/переименованные
языковые разделы.

⚠️ КЛЮЧ SITELINK — НЕ КОД ЯЗЫКА. `enwiki` → `en`, но `commonswiki`,
`specieswiki`, `metawiki` — вообще не языки, а `be_x_oldwiki` пишется через
подчёркивания. Отсев идёт по ЖИВОМУ списку sitematrix, а не по догадке о том,
что «wiki на конце значит язык».

⚠️ ПИШЕТСЯ ПО ХОДУ, А НЕ В КОНЦЕ. Прогон идёт часами, и «собрать всё в
массив, записать после цикла» означает, что обрыв теряет ВСЁ, а не последнюю
пачку. Этот проект уже так терял целый прогон (WORKER_RESOURCE_LIMIT на 23
турнирах записал ноль строк), а прошлая сессия оборвалась между шагами и
закрыла 253 строки состава. Каждая пачка — одна транзакция и идемпотентна,
поэтому повтор после обрыва просто добирает недостающее.

⚠️ ПОСЛЕ ПРОГОНА ОБЯЗАТЕЛЕН refresh_card_fame(). Слава — перцентиль, и новые
просмотры двигают шкалу. Workflow запускает отдельный Fame job после всех
enrichment jobs; этот скрипт также можно выполнить вручную после dry-run/apply.

ЗАПУСК (сухой по умолчанию; APPLY=1 пишет через RPC):
    python docs/cards_pageviews_world.py --limit 20
    APPLY=1 python docs/cards_pageviews_world.py --home --limit 600
    APPLY=1 python docs/cards_pageviews_world.py --all  --limit 300
"""
import argparse
import collections
import importlib.util
import io
import json
import os
import sys
import time
import urllib.request
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
SCRAPER = os.path.join(os.path.dirname(HERE), "football_scraper")

_spec = importlib.util.spec_from_file_location(
    "cards_pageviews_i18n", os.path.join(HERE, "cards_pageviews_i18n.py"))
pvi = importlib.util.module_from_spec(_spec)
sys.modules["cards_pageviews_i18n"] = pvi
_spec.loader.exec_module(pvi)

SITEMATRIX = ("https://meta.wikimedia.org/w/api.php?action=sitematrix"
              "&format=json&smtype=language&smlangprop=code|site")
PAGE = 1000          # PostgREST режет по db-max-rows; читать надо страницами

# ⚠️ ПАУЗА В СЕКУНДУ, А НЕ 0.15. Замер 04.09.2026: на 0.15 с (унаследованной у
# cards_pageviews_by_qid) wikimedia.org отвечал 429 тринадцать раз за первые
# 25 карточек, а каждый отказ стоит минуты ожидания — то есть быстрая пауза
# оказалась ВДВОЕ МЕДЛЕННЕЕ медленной. Секунда — тот же контракт вежливости,
# что у всего остального конвейера (min_pause_seconds в config.json).
PV_PAUSE = 1.0
WD_BATCH = 50
# ⚠️ ПАЧКА МАЛЕНЬКАЯ НАМЕРЕННО. Двести карточек — это полчаса сбора, и всё это
# время на диске нет ничего: смысл записи «по ходу» теряется целиком, если
# первая запись случается на двухсотой карточке. Двадцать пять — примерно
# минута работы, столько и не жалко потерять на обрыве.
RPC_BATCH = 25


def live_wikipedias():
    """Коды живых языковых Википедий. Кешируется на диск скрапера."""
    path = os.path.join(SCRAPER, "cache", "sitematrix.json")
    if os.path.exists(path):
        return set(json.load(io.open(path, encoding="utf-8")))
    r = pvi.get_with_retry(SITEMATRIX)
    r.raise_for_status()
    out = set()
    for k, v in (r.json().get("sitematrix") or {}).items():
        if not k.isdigit():
            continue
        for s in v.get("site") or []:
            if s.get("code") == "wiki" and not s.get("closed"):
                out.add(v["code"])
    os.makedirs(os.path.dirname(path), exist_ok=True)
    json.dump(sorted(out), io.open(path, "w", encoding="utf-8"))
    return out


def all_sitelinks(qids, wikis):
    """QID -> {lang: title} по ВСЕМ разделам, отсеяно по живому sitematrix.

    Отдельная функция, а не правка sitelinks_for_qids: там задан вопрос «дай
    девять локалей интерфейса», здесь — «дай все языки, где статья есть». Это
    разные вопросы, и склеивать их в один флаг значит однажды получить не тот.
    """
    out = {}
    qids = sorted({q for q in qids if q})
    for j in range(0, len(qids), WD_BATCH):
        time.sleep(pvi.WD_BATCH_PAUSE)
        r = pvi.get_with_retry(pvi.WD_API, params={
            "action": "wbgetentities", "format": "json",
            "ids": "|".join(qids[j:j + WD_BATCH]), "props": "sitelinks",
            "maxlag": "5"})
        r.raise_for_status()
        entities = (r.json().get("entities") or {})
        current_batch = qids[j:j + WD_BATCH]
        if not entities or any(qid not in entities for qid in current_batch):
            missing = set(current_batch) - set(entities)
            raise RuntimeError(
                "Wikidata sitelinks batch incomplete; missing %d/%d QIDs" %
                (len(missing), len(current_batch))
            )
        for qid, ent in entities.items():
            links = {}
            for site, v in (ent.get("sitelinks") or {}).items():
                if not site.endswith("wiki"):
                    continue
                lang = site[:-4].replace("_", "-")
                if lang in wikis:
                    links[lang] = v["title"]
            out[qid] = links
        print("  sitelinks: %d/%d" % (min(j + WD_BATCH, len(qids)), len(qids)),
              flush=True)
    return out


HUMAN_QID = "Q5"


def humans_among(qids):
    """{QID} тех, кто ЧЕЛОВЕК (P31 = Q5). Батчами по 50, одним свойством.

    ⚠️ БЕЗ ЭТОГО ГАРДА РЕЗОЛВ ПО ИМЕНИ ПИШЕТ КАРТОЧКЕ ЧУЖУЮ СУЩНОСТЬ, И ЭТО
    ЗАМЕРЕНО. Титул ру-вики у монононима — это страница ФАМИЛИИ, а не игрока:
    «Беллингем» → Q16479897 «Bellingham (surname)» вместо Q66241169 «Jude
    Bellingham»; «Халк» → Q188760, персонаж Marvel. Проверка P31=Q5 по всем
    2884 QID карточек игроков нашла 120 таких, 110 активных, и «Халк» с
    чужой славой 90 стоял в «знаменитых».

    Тот же класс уже записан в карте про `run.search_close_titles` («Халк» →
    «Халк (персонаж)») — гард там есть, а на этом пути его не было.
    """
    out = set()
    qids = sorted({q for q in qids if q})
    for i in range(0, len(qids), WD_BATCH):
        chunk = qids[i:i + WD_BATCH]
        time.sleep(pvi.WD_BATCH_PAUSE)
        r = pvi.get_with_retry(pvi.WD_API, params={
            "action": "wbgetentities", "format": "json",
            "ids": "|".join(chunk), "props": "claims", "maxlag": "5"})
        r.raise_for_status()
        ents = (r.json().get("entities") or {})
        if not ents or any(qid not in ents for qid in chunk):
            # Отсутствие ответа по QID — отказ источника/неполный batch,
            # а не доказательство, что игрок не человек. Останавливаем прогон
            # до записи статусов, чтобы временная ошибка не стала no_data.
            missing = sorted(set(chunk) - set(ents))
            raise RuntimeError(
                "Wikidata P31 batch incomplete; missing %d/%d QIDs" %
                (len(missing), len(chunk))
            )
        for qid, ent in ents.items():
            for c in ((ent.get("claims") or {}).get("P31") or []):
                v = (c.get("mainsnak") or {}).get("datavalue", {}).get("value", {})
                if isinstance(v, dict) and v.get("id") == HUMAN_QID:
                    out.add(qid)
                    break
    return out


def country_langs():
    """{страна: [языки]} из БАЗЫ — правило одно и оно серверное."""
    out, offset = collections.defaultdict(list), 0
    while True:
        page = pvi.sb("country_wiki_lang", params={
            "select": "country_code,lang", "order": "country_code,lang",
            "limit": str(PAGE), "offset": str(offset)}).json()
        for r in page:
            out[r["country_code"]].append(r["lang"])
        if len(page) < PAGE:
            return out
        offset += PAGE


PAGEVIEWS_REFRESH_DAYS = 180
NO_DATA_RETRY_DAYS = 90
UNRESOLVED_RETRY_DAYS = 30
PARTIAL_RETRY_DAYS = 1


def _utc_datetime(value):
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc)
    except (TypeError, ValueError):
        return None


def card_pageviews_due(card, now=None, refresh_days=PAGEVIEWS_REFRESH_DAYS,
                       require_all_languages=True):
    """Whether a card needs a first pass, retry, or rolling-window refresh."""
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    status = str(card.get("pageviews_status") or "pending")
    attempt_checked = _utc_datetime(card.get("pageviews_checked_at"))
    if status == "pending":
        return True
    if status == "scoped" and require_all_languages:
        return True

    if status in ("complete", "no_data"):
        checked = (
            _utc_datetime(card.get("pageviews_world_checked_at"))
            if require_all_languages else attempt_checked
        )
        retry_days = NO_DATA_RETRY_DAYS if card.get("fame") is None else refresh_days
    else:
        checked = attempt_checked
        if status == "partial":
            retry_days = PARTIAL_RETRY_DAYS
        elif status == "scoped":
            retry_days = NO_DATA_RETRY_DAYS if card.get("fame") is None else refresh_days
        elif status == "unresolved":
            retry_days = UNRESOLVED_RETRY_DAYS
        else:
            return True

    if checked is None:
        return True
    age = now.astimezone(timezone.utc) - checked
    if age < timedelta(0):
        return False
    return age >= timedelta(days=retry_days)


def should_refresh_world_snapshot(card, now=None, refresh_after_days=PAGEVIEWS_REFRESH_DAYS):
    """Whether a complete all-language snapshot must be started.

    Partial runs deliberately resume with only missing language keys; a stale
    world timestamp remains unchanged until every current sitelink is covered.
    """
    if str(card.get("pageviews_status") or "pending") == "partial":
        return False

    checked = _utc_datetime(card.get("pageviews_world_checked_at"))
    if checked is None or card.get("pageviews_status") == "scoped":
        return True

    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    age = now.astimezone(timezone.utc) - checked
    if age < timedelta(0):
        return False
    retry_days = NO_DATA_RETRY_DAYS if card.get("fame") is None else refresh_after_days
    return age >= timedelta(days=retry_days)


PAGEVIEWS_QUEUE_SHARES = (
    ("partial", 0.20),
    ("pending", 0.70),
    ("unresolved", 0.03),
    ("scoped", 0.04),
    ("complete", 0.015),
    ("no_data", 0.015),
)


def pick_cards(limit, only_missing_home, cmap, countries=None, now=None,
               refresh_days=PAGEVIEWS_REFRESH_DAYS):
    """Pick due cards with per-state reserves and interleaved execution order.

    Retry/backfill order is partial -> pending Fame-null -> unresolved QID ->
    legacy/home-scoped -> complete/no-data refresh. Capacity is reserved for
    every state; unused quota spills forward. The returned list is interleaved
    so an early runtime deadline cannot starve later states.
    """
    if limit < 0:
        raise ValueError("limit must be >= 0")

    buckets = {status: [] for status, _ in PAGEVIEWS_QUEUE_SHARES}
    remaining = limit if limit else None
    spill = 0
    for status, share in PAGEVIEWS_QUEUE_SHARES:
        if remaining == 0:
            break

        if remaining is None:
            target = None
        else:
            base = max(1, int(limit * share))
            target = min(remaining, base + spill)

        collected = 0
        offset = 0
        while target is None or collected < target:
            order = (
                "pageviews_world_checked_at.asc.nullsfirst,pageviews_checked_at.asc.nullsfirst,id.asc"
                if status in ("complete", "no_data")
                else "pageviews_checked_at.asc.nullsfirst,fame.asc.nullsfirst,id.asc"
            )
            page = pvi.sb("cards", params={
                "select": "id,name,country,fame,wikidata_qid,pageviews_i18n,"
                          "pageviews_checked_at,pageviews_world_checked_at,pageviews_status,active",
                "active": "is.true",
                "category": "in.(player,woman)",
                "pageviews_status": "eq." + status,
                "order": order,
                "limit": str(PAGE), "offset": str(offset),
            }).json()
            for card in page:
                if countries and (card.get("country") or "") not in countries:
                    continue
                if not card_pageviews_due(
                    card, now=now, refresh_days=refresh_days,
                    require_all_languages=not only_missing_home
                ):
                    continue
                buckets[status].append(card)
                collected += 1
                if target is not None and collected >= target:
                    break
            if len(page) < PAGE or (target is not None and collected >= target):
                break
            offset += PAGE

        if remaining is not None:
            remaining -= collected
            spill = max(0, target - collected)

    selected = sum(len(rows) for rows in buckets.values())
    if not limit or selected <= 1:
        return [card for status, _ in PAGEVIEWS_QUEUE_SHARES for card in buckets[status]]

    # First pass guarantees early runtime coverage for every non-empty state.
    out = []
    used = {status: 0 for status, _ in PAGEVIEWS_QUEUE_SHARES}
    for status, _ in PAGEVIEWS_QUEUE_SHARES:
        if buckets[status]:
            out.append(buckets[status].pop(0))
            used[status] += 1

    weights = {
        status: len(buckets[status]) + used[status]
        for status, _ in PAGEVIEWS_QUEUE_SHARES
    }
    total_weight = max(sum(weights.values()), 1)
    credit = {status: 0.0 for status, _ in PAGEVIEWS_QUEUE_SHARES}

    while len(out) < selected:
        available = [
            status for status, _ in PAGEVIEWS_QUEUE_SHARES
            if buckets[status]
        ]
        for status in available:
            credit[status] += weights[status]
        chosen = max(available, key=lambda status: (
            credit[status],
            -next(i for i, (state, _) in enumerate(PAGEVIEWS_QUEUE_SHARES) if state == status)
        ))
        credit[chosen] -= total_weight
        out.append(buckets[chosen].pop(0))
        used[chosen] += 1

    return out[:limit]


def main():
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    g = ap.add_mutually_exclusive_group()
    g.add_argument("--home", action="store_true",
                   help="языки страны карточки плюс девять локалей (по умолчанию)")
    g.add_argument("--all", dest="all_langs", action="store_true",
                   help="все разделы, где статья есть")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--countries", default=None,
                    help="только эти страны через запятую (TR,PL,RS…). Бюджет "
                         "конечен, и тратить его стоит сначала на те, чей язык "
                         "в девятку локалей не входит вовсе")
    ap.add_argument("--refresh-days", type=int, default=PAGEVIEWS_REFRESH_DAYS,
                    help="обновлять полный 12-месячный срез не реже, чем раз в N дней")
    ap.add_argument("--minutes", type=int, default=0,
                    help="остановиться через столько минут, дописав собранное. "
                         "0 — без ограничения")
    ap.add_argument("--sql-out", default=None)
    args = ap.parse_args()
    apply_ = os.environ.get("APPLY") == "1"

    wikis = live_wikipedias()
    print("Живых языковых Википедий: %d" % len(wikis))
    cmap = country_langs()
    print("Стран в карте языков    : %d" % len(cmap))

    only = {c.strip().upper() for c in (args.countries or "").split(",") if c.strip()}
    if only:
        print("Отбор по странам        : %s" % ", ".join(sorted(only)))
    if args.refresh_days < 1:
        ap.error("--refresh-days must be >= 1")
    cards = pick_cards(args.limit, not args.all_langs, cmap, only or None,
                       refresh_days=args.refresh_days)
    print("Карточек в работе       : %d" % len(cards))
    if not cards:
        print("Нет карточек, которым сейчас нужен сбор или обновление.")
        return

    # QID: из базы, а у кого его нет — резолвом по ру-титулу, батчами по 50.
    need = [c for c in cards if not c.get("wikidata_qid")]
    print("Без QID в базе          : %d — резолвятся по титулу ру-вики" % len(need))
    for i in range(0, len(need), WD_BATCH):
        chunk = need[i:i + WD_BATCH]
        by_title = pvi.qids_for_ru_titles([c["name"] for c in chunk])
        for c in chunk:
            c["wikidata_qid"] = by_title.get(c["name"])
        print("  qid: %d/%d" % (min(i + WD_BATCH, len(need)), len(need)), flush=True)

    # P31=Q5 проверяется для ВСЕХ QID из текущей пачки, включая уже
    # сохранённые. Иначе однажды записанный неверный QID годами сохраняет
    # чужие просмотры, а fame становится правдоподобно неверной.
    qid_cards = [c for c in cards if c.get("wikidata_qid")]
    all_qids = [c["wikidata_qid"] for c in qid_cards]
    ok = humans_among(all_qids) if all_qids else set()
    rejected = 0
    invalid_existing = []
    for card in qid_cards:
        if card["wikidata_qid"] not in ok:
            old_qid = card["wikidata_qid"]
            card["_bad_existing_qid"] = old_qid
            card["wikidata_qid"] = None
            invalid_existing.append({"card_id": card["id"], "qid": old_qid})
            rejected += 1
    if rejected:
        print("Отбраковано/не подтверждено P31=Q5: %d" % rejected, flush=True)

    # QID сохранится только после P31=Q5. Existing non-human IDs are cleared
    # with a compare-and-set RPC so the next run resolves them by card name.
    resolved = [c for c in cards if c.get("wikidata_qid")]
    unresolved_cards = [c for c in cards if not c.get("wikidata_qid")]
    print("С QID                   : %d из %d" % (len(resolved), len(cards)))

    url = os.environ.get("SUPABASE_URL", "").rstrip("/")
    key = os.environ.get("SUPABASE_KEY", "")

    # ⚠️ QID СОХРАНЯЮТСЯ ДО фазы просмотров, а не после неё. Резолв стоит
    # дорого, фаза просмотров идёт часами, и обрыв между ними выбросил бы
    # всю работу резолвера. Следующий прогон её тогда повторяет с нуля.
    if apply_ and invalid_existing:
        cleared = _rpc(url, key, "clear_invalid_card_wikidata_ids",
                       {"p_rows": invalid_existing})
        print("Неверных QID очищено    : %s" % cleared, flush=True)

    if apply_ and need:
        ids = [{"card_id": c["id"], "qid": c["wikidata_qid"]}
               for c in need if c.get("wikidata_qid")]
        saved, clashes = 0, 0
        for i in range(0, len(ids), RPC_BATCH):
            r = _rpc(url, key, "apply_card_wikidata_ids",
                     {"p_rows": ids[i:i + RPC_BATCH]})
            r0 = r[0] if isinstance(r, list) else r
            saved += r0["written"]
            clashes += r0.get("conflicts") or 0
        print("QID сохранено в базу    : %d" % saved, flush=True)
        if clashes:
            # ⚠️ Это НЕ помеха сбору, а находка: один QID у двух карточек —
            # дубль в колоде. Печатается поимённо, иначе число ни о чём.
            print("⚠️ ОДИН QID У ДВУХ КАРТОЧЕК: %d — это дубли в колоде, "
                  "проверить глазами:" % clashes, flush=True)
            for row in _rpc(url, key, "card_qid_conflicts", {"p_rows": ids})[:20]:
                print("    %-11s %-26s ← уже у %-26s (active=%s)"
                      % (row["qid"], (row["card_name"] or "")[:25],
                         (row["holder_name"] or "")[:25], row["holder_active"]))

    links = all_sitelinks([c["wikidata_qid"] for c in resolved], wikis)
    depth = [len(links.get(c["wikidata_qid"]) or {}) for c in resolved]
    if depth:
        print("Разделов на карточку    : медиана %d, максимум %d"
              % (sorted(depth)[len(depth) // 2], max(depth)))

    start, end = pvi.month_window()
    print("Окно                    : %s..%s" % (start, end))

    rows, asked, got, no_article = [], 0, 0, 0
    failures = 0
    written, pending = 0, []
    card_qid_by_id = {card["id"]: card.get("wikidata_qid") for card in cards}
    deadline = time.time() + args.minutes * 60 if args.minutes else None
    stopped_early = False

    def flush():
        """Одна пачка — одна транзакция; повтор безопасен и продолжает очередь."""
        nonlocal written, pending
        if not (apply_ and pending):
            pending = []
            return
        # The Wikidata ID is part of the batch's evidence. Compare-and-set in
        # merge_card_pageviews prevents a stale pageviews request from overwriting
        # a card after a concurrent QID correction/relink.
        for item in pending:
            item.setdefault("expected_qid", card_qid_by_id.get(item["card_id"]))
        r = _rpc(url, key, "merge_card_pageviews", {"p_rows": pending})
        r0 = r[0] if isinstance(r, list) else r
        written += r0["written"]
        print("    записано %d из %d (всего %d)" %
              (r0["written"], r0["seen"], written), flush=True)
        pending = []

    # Неразрешённые карточки тоже получают checkpoint. Иначе первые 600
    # неразрешимых имён снова попадали бы в начало очереди каждую ночь.
    for card in unresolved_cards:
        item = {
            "card_id": card["id"],
            "views": {},
            "status": "unresolved",
            "replace": True,
            "world_complete": False,
            "reset": True,
        }
        rows.append(item)
        pending.append(item)
        if len(pending) >= RPC_BATCH:
            flush()

    # Необработанные страницы/языки не превращаются в ноль. HTTP 404 от
    # Wikimedia означает проверенный нулевой трафик; таймаут/429/5xx — partial
    # и повтор через сутки.
    for n, card in enumerate(resolved, 1):
        if deadline and time.time() > deadline:
            stopped_early = True
            print("  ⏱ отведённые %d мин истекли на %d-й карточке из %d — "
                  "дописываю собранное и выхожу" % (args.minutes, n, len(resolved)),
                  flush=True)
            break

        titles = links.get(card["wikidata_qid"]) or {}
        if not titles:
            no_article += 1
            item = {"card_id": card["id"], "views": {}, "status": "no_data",
                    "replace": True, "world_complete": True, "reset": False}
            rows.append(item)
            pending.append(item)
            if len(pending) >= RPC_BATCH:
                flush()
            continue

        have = set((card.get("pageviews_i18n") or {}).keys())
        if args.all_langs:
            want = set(titles)
        else:
            want = (
                set(cmap.get(card.get("country") or "", [])) | set(pvi.LANGS)
            ) & set(titles)

        checked_at = _utc_datetime(card.get("pageviews_world_checked_at"))
        refresh_snapshot = (
            args.all_langs
            and should_refresh_world_snapshot(
                card, refresh_after_days=args.refresh_days
            )
        )
        if refresh_snapshot:
            request_langs = set(titles)
        else:
            request_langs = want - have

        # Home-pass can find no missing locale on a legacy row. Still checkpoint
        # it so that it does not permanently occupy the head of the queue.
        if not request_langs:
            cached_views = card.get("pageviews_i18n") or {}
            cached_scope = want
            cached = {lang: int(cached_views.get(lang) or 0) for lang in cached_scope}
            if args.all_langs:
                status = "complete" if any(cached.values()) else "no_data"
                replace_views = True
            else:
                status = "scoped"
                replace_views = False
            item = {"card_id": card["id"], "views": cached,
                    "status": status, "replace": replace_views,
                    "world_complete": bool(args.all_langs and status in ("complete", "no_data")),
                    "reset": False}
            rows.append(item)
            pending.append(item)
            if len(pending) >= RPC_BATCH:
                flush()
            continue

        views = {}
        failed_languages = []
        card_failures = 0
        for lang in sorted(request_langs):
            asked += 1
            try:
                value = pvi.views_12m(lang, titles[lang], start, end)
                # The helper returns None only for a confirmed HTTP 404
                # (no pageviews endpoint); persist that as a checked zero.
                views[lang] = 0 if value is None else int(value)
                got += 1
            except Exception as exc:  # noqa: BLE001 — save partial and retry
                card_failures += 1
                failed_languages.append(lang)
                failures += 1
                if failures <= 10:
                    print("  ⚠️ %s/%s: %s" % (card.get("name"), lang, exc), flush=True)
            time.sleep(PV_PAUSE)

        replace_views = False
        if card_failures:
            status = "partial"
        elif not args.all_langs:
            # Home pass is useful evidence, but not a complete world census.
            status = "scoped"
        else:
            covered = set(titles) <= (have | set(views))
            if not covered:
                status = "partial"
            else:
                # A partial first refresh may have completed most languages
                # yesterday. Once the final failed languages succeed, rebuild
                # the complete map from the CURRENT sitelink set and replace it.
                # This also prunes removed/renamed Wikidata sitelinks.
                cached_views = card.get("pageviews_i18n") or {}
                current_values = {
                    lang: views.get(lang, int(cached_views.get(lang) or 0))
                    for lang in titles
                }
                views = current_values
                status = "complete" if any(current_values.values()) else "no_data"
                replace_views = True

        item = {
            "card_id": card["id"],
            "views": views,
            "remove_languages": failed_languages,
            "world_complete": replace_views,
            "status": status,
            # Replace on every completed all-language pass, not just first try:
            # failed runs are resumed from successful cached languages.
            "replace": replace_views,
            "reset": False,
        }
        rows.append(item)
        pending.append(item)
        if len(pending) >= RPC_BATCH:
            flush()

        if n % 25 == 0 or n == len(resolved):
            print("  %d/%d  запросов %d, ответов %d, ошибок %d" %
                  (n, len(resolved), asked, got, failures), flush=True)

    flush()

    print("-" * 70)
    if stopped_early:
        print("⏱ ОСТАНОВЛЕНО ПО ВРЕМЕНИ — это НЕ ошибка и НЕ конец очереди.")
        print("  Уже собранные языки не переспрашиваются, следующая ночь "
              "продолжит с того же места.")
    print("Карточек checkpointed     : %d" % len(rows))
    print("Запросов просмотров       : %d, ответов с числом: %d, ошибок: %d" %
          (asked, got, failures))
    print("Без sitelinks/статьи      : %d" % no_article)
    status_counts = collections.Counter(row["status"] for row in rows)
    print("Состояния                 : %s" % dict(status_counts))
    name_by_id = {card["id"]: card["name"] for card in cards}
    for row in rows[:6]:
        nm = name_by_id.get(row["card_id"], row["card_id"])
        top = sorted(row["views"].items(), key=lambda kv: -kv[1])[:4]
        print("  %-26s %-10s %s" %
              (nm[:25], row["status"],
               ", ".join("%s=%d" % kv for kv in top)))

    if args.sql_out:
        # Keep dry-run SQL exports protected by the same QID compare-and-set
        # contract as the live worker path.
        for item in rows:
            item.setdefault("expected_qid", card_qid_by_id.get(item["card_id"]))
        payload = json.dumps(rows, ensure_ascii=False).replace("'", "''")
        out = [
            "-- Checkpointed pageviews queue result, window %s..%s." % (start, end),
            "-- Uses the same merge/replace/reset semantics as the live RPC.",
            "SELECT * FROM public.merge_card_pageviews('%s'::jsonb);" % payload,
            "SELECT * FROM public.refresh_card_fame();",
        ]
        io.open(args.sql_out, "w", encoding="utf-8").write("\n".join(out) + "\n")
        print("SQL выписан в %s" % args.sql_out)

    if not apply_:
        print("\nСухой прогон. APPLY=1 — записать.")
        return

    print("ИТОГО карточек обновлено: %d" % written)
    print("⚠️ Теперь обязателен: python docs/cards_fame_refresh.py")


def _rpc(url, key, name, body):
    req = urllib.request.Request(
        url + "/rest/v1/rpc/" + name, data=json.dumps(body).encode(),
        headers={"apikey": key, "Authorization": "Bearer " + key,
                 "Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=180) as fh:
        return json.load(fh)


if __name__ == "__main__":
    main()
