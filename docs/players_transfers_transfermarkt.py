# -*- coding: utf-8 -*-
"""История трансферов игрока — с transfermarkt.com, по id.

ИСТОЧНИК НАЗВАН ПРЯМО: transfermarkt.com, служебный адрес
`ceapi/transferHistory/list/<id>`. Он отдаёт JSON — дату в ISO, клубы с их
идентификаторами, сумму и сезон, — то есть разбирать HTML не нужно вовсе.
Один запрос на игрока.

ЗАЧЕМ. Проверка по просьбе владельца («проверь статистику и историю
трансферов у Классена и игроков его ценовой категории и выше») показала, что
истории трансферов в проекте НЕ БЫЛО ВООБЩЕ: таблиц со словом transfer — ноль.
Замер по категории €600 тыс.+ (8986 игроков): дата рождения есть у 8923, а
карьера — всего у 1147, статистика матчей у 1007.

⚠️ СУММА — НЕ ВСЕГДА ЧИСЛО, И НОЛЬ ЗДЕСЬ ВРЁТ. Бывает «loan transfer», «End of
loan», «free transfer», «?». Ноль означал бы «перешёл бесплатно», а «?»
означает «неизвестно». Поэтому строка сохраняется целиком, а число остаётся
пустым.

⚠️ ПОРЯДОК ОБХОДА — ПО СТОИМОСТИ, ОТ ДОРОГИХ. Владелец просил именно эту
категорию и выше; при обрыве прогона сделанным окажется то, что важнее.

ЗАПУСК (сухой по умолчанию; APPLY=1 пишет):
    python docs/players_transfers_transfermarkt.py --min-value 600000 --limit 20
    APPLY=1 python docs/players_transfers_transfermarkt.py --min-value 600000
"""
import argparse
import json
import os
import sys
import re
import time
import urllib.error
import urllib.parse
import urllib.request

# ⚠️ СВОЙ КАТАЛОГ В ПУТЬ — ЯВНО. При запуске `python3 docs/x.py` он там и так
# оказывается, а вот тесты грузят файл ПО ПУТИ (spec_from_file_location), и
# тогда `import _sb` падает с ModuleNotFoundError. Именно так и упал CI.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from _sb import all_rows, sb  # общий транспорт: с повторами на обрыве

UA = ("SherlockScholesBot/1.0 "
      "(+https://github.com/Aloews/sherlock-scholes-; giafreec@gmail.com)")
API = "https://www.transfermarkt.com/ceapi/transferHistory/list/%s"
PAUSE = 1.2
RETRIES = 3
PAGE = 1000

# «€100k», «€18.50m», «€1.20bn» → евро. ЧИСТАЯ ФУНКЦИЯ, её проверяет тест.
MONEY = re.compile(r'^€\s*([\d.,]+)\s*(k|m|bn)?$', re.I)
MULT = {"k": 1_000, "m": 1_000_000, "bn": 1_000_000_000}


def parse_fee(text):
    """Сумма в евро или None.

    ⚠️ NONE, А НЕ НОЛЬ, для «loan transfer», «free transfer», «?» и «End of
    loan». Ноль означал бы «перешёл бесплатно» — это другое утверждение, и по
    нему потом считали бы средние.
    """
    raw = (text or "").strip()
    m = MONEY.match(raw)
    if not m:
        return None
    number = m.group(1).replace(",", "")
    try:
        value = float(number)
    except ValueError:
        return None
    return int(round(value * MULT.get((m.group(2) or "").lower(), 1)))


# «/darmstadt-98/transfers/verein/105/saison_id/2026» → «105»
VEREIN = re.compile(r'/verein/(\d+)')


def club_tm_id(href):
    """id клуба из ссылки. ЧИСТАЯ ФУНКЦИЯ."""
    m = VEREIN.search(href or "")
    return m.group(1) if m else None


DATE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")


def parse_date(text):
    """Дата перехода или пустая строка. ЧИСТАЯ ФУНКЦИЯ, её проверяет тест.

    ⚠️ «0000-00-00» — НЕ ДАТА, А ЗАГЛУШКА ИСТОЧНИКА, и она уронила прогон.
    Transfermarkt ставит её, когда день перехода неизвестен; Postgres на ней
    отвечает «date/time field value out of range», запись пачки падает, и
    сборщик, шедший час, умирает на одном игроке. Пустая строка здесь значит
    «дата неизвестна» — это правда, а выдуманный год был бы ложью.

    Заодно отсекается любой другой мусор в этом поле: нулевой месяц, нулевой
    день, тринадцатый месяц. Проверяем ЗНАЧЕНИЯ, а не только форму записи.
    """
    m = DATE.match((text or "").strip())
    if not m:
        return ""
    year, month, day = (int(g) for g in m.groups())
    if not (1850 <= year <= 2100 and 1 <= month <= 12 and 1 <= day <= 31):
        return ""
    return m.group(0)


def parse_transfers(payload):
    """Записи истории из ответа API. ЧИСТАЯ ФУНКЦИЯ — её проверяет тест.

    Пустой список — законный ответ: у игрока может не быть ни одного перехода.
    Отличать «нет переходов» от «не дозвонились» — забота вызывающего.
    """
    out = []
    for t in (payload or {}).get("transfers") or []:
        tid = (t.get("url") or "")
        m = re.search(r'transfer_id/(\d+)', tid)
        if not m:
            continue
        src = t.get("from") or {}
        dst = t.get("to") or {}
        out.append({
            "transfer_id": m.group(1),
            "moved_on": parse_date(t.get("dateUnformatted")),
            "season": t.get("season") or "",
            "from_club": src.get("clubName") or "",
            "from_tm_id": club_tm_id(src.get("href")) or "",
            "to_club": dst.get("clubName") or "",
            "to_tm_id": club_tm_id(dst.get("href")) or "",
            "fee_eur": parse_fee(t.get("fee")) or "",
            "fee_text": (t.get("fee") or "").strip(),
            "market_value_eur": parse_fee(t.get("marketValue")) or "",
        })
    return out


def get_json(url):
    """Return a validated provider payload; retain HTTP evidence for the caller.

    A 404 is a verified absence. 403/429 are provider blocks: do not retry
    regional hosts or continue a batch after them. Transient 5xx/network errors
    get a small bounded retry budget.
    """
    get_json.last_status = None
    get_json.last_error = None
    for attempt in range(RETRIES):
        try:
            req = urllib.request.Request(url, headers={
                "User-Agent": UA, "Accept": "application/json", "Accept-Language": "en"})
            with urllib.request.urlopen(req, timeout=30) as fh:
                get_json.last_status = getattr(fh, "status", 200)
                payload = json.loads(fh.read())
            if not isinstance(payload, dict) or "transfers" not in payload:
                get_json.last_error = "unexpected_transfer_payload"
                return None
            raw = payload.get("transfers")
            if raw is not None and not isinstance(raw, list):
                get_json.last_error = "transfer_list_is_not_an_array"
                return None
            return payload
        except urllib.error.HTTPError as exc:
            get_json.last_status = exc.code
            get_json.last_error = "http_%d" % exc.code
            if exc.code == 404:
                return {"transfers": []}
            if exc.code in (403, 429):
                return None
            if exc.code < 500 or attempt + 1 == RETRIES:
                return None
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            get_json.last_error = "invalid_json:" + type(exc).__name__
            return None
        except Exception as exc:                                  # noqa: BLE001
            get_json.last_error = type(exc).__name__
            if attempt + 1 == RETRIES:
                return None
        time.sleep(PAUSE * 3 * (attempt + 1))
    return None


get_json.last_status = None
get_json.last_error = None


def record_refresh(tm_id, status, transfer_count=None, http_status=None, error=None):
    """Persist the outcome separately from transfer rows (including empty history)."""
    result = sb("rpc/record_player_transfer_refresh", method="POST", body={
        "p_tm_id": str(tm_id),
        "p_status": status,
        "p_transfer_count": transfer_count,
        "p_http_status": http_status,
        "p_error": error,
    })
    if result is True:
        return True
    if isinstance(result, list) and result and result[0] is True:
        return True
    print("  ⚠️ не удалось записать состояние проверки истории для %s" % tm_id, flush=True)
    return False


def main():
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--min-value", type=int, default=600000,
                    help="от какой стоимости брать (по умолчанию 600000)")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--refresh", action="store_true",
                    help="перезапросить и тех, у кого история уже собрана")
    ap.add_argument("--stale-days", type=int, default=0,
                    help="перезапросить тех, чья история старше N дней "
                         "(дозой: сначала самые дорогие)")
    args = ap.parse_args()
    apply_ = os.environ.get("APPLY") == "1"
    if not (os.environ.get("SUPABASE_URL") and os.environ.get("SUPABASE_KEY")):
        raise SystemExit("нужны SUPABASE_URL и SUPABASE_KEY")

    # ⚠️ КОГО ОБХОДИТЬ — РЕШАЕТ БАЗА. Прежде скрипт читал `cards` целиком, а
    # для дозы по свежести ещё и всю `player_transfer` (67 392 строки
    # постранично) — и живой прогон ответил 504 Gateway Timeout, то есть доза
    # не работала вовсе. Теперь отбор свёрнут в `transfers_to_refresh`, и
    # оттуда приходит ровно доза.
    #
    # --refresh сохранён как был: «взять всех подряд, не глядя на свежесть».
    if args.refresh:
        rows = all_rows("cards", {
            "select": "id,name_en,transfermarkt_id,market_value_eur",
            "category": "eq.player", "active": "is.true",
            "transfermarkt_id": "not.is.null",
            "market_value_eur": "gte.%d" % args.min_value,
            "order": "market_value_eur.desc"})
    else:
        rows = sb("rpc/transfers_to_refresh", "POST", body={
            "p_min_value": args.min_value,
            "p_stale_days": args.stale_days,
            "p_limit": args.limit or 100000,
        })
        if rows is None:
            raise SystemExit("transfers_to_refresh не ответила — обход отменён")

    if args.limit:
        rows = rows[:args.limit]
    print("Игроков к обходу: %d (от %d €)  (APPLY=%s)"
          % (len(rows), args.min_value, "да" if apply_ else "нет — сухой прогон"),
          flush=True)

    written = empty = lost = refused = blocked = not_found = 0
    stopped_by_provider = False
    for i, card in enumerate(rows, 1):
        tm_id = str(card["transfermarkt_id"])
        payload = get_json(API % urllib.parse.quote(tm_id))
        http_status = get_json.last_status
        source_error = get_json.last_error

        if payload is None:
            lost += 1
            if http_status in (403, 429):
                blocked += 1
                state = "blocked"
                stopped_by_provider = True
            else:
                state = "failed"
            if apply_ and not record_refresh(
                tm_id, state, http_status=http_status, error=source_error or state
            ):
                refused += 1
            print("  ⚠️ %d/%d %s: %s (HTTP %s)" % (
                i, len(rows), tm_id, source_error or "source_unavailable",
                http_status if http_status is not None else "network"
            ), flush=True)
        else:
            moves = parse_transfers(payload)
            if http_status == 404:
                not_found += 1
                state = "not_found"
            elif not moves:
                empty += 1
                state = "no_transfers"
            else:
                state = "success"
                if apply_:
                    res = sb("rpc/apply_player_transfers", method="POST",
                             body={"p_tm_id": tm_id, "p_rows": moves})
                    if res is None:
                        refused += 1
                        state = "failed"
                    else:
                        row = res[0] if isinstance(res, list) and res else res
                        if not isinstance(row, dict) or "written" not in row:
                            refused += 1
                            state = "failed"
                        else:
                            written += int(row.get("written") or 0)
            if apply_ and not record_refresh(
                tm_id, state,
                transfer_count=len(moves) if state in ("success", "no_transfers") else None,
                http_status=http_status,
                error=None if state in ("success", "no_transfers", "not_found") else source_error or state,
            ):
                refused += 1

        if i % 25 == 0 or stopped_by_provider:
            print("  %d/%d, записей %d, пусто %d, 404 %d, потеряно %d, блокировок %d, отказов %d"
                  % (i, len(rows), written, empty, not_found, lost, blocked, refused),
                  flush=True)
        # A provider block is account/edge-wide evidence. Stop immediately; do
        # not send the remaining 149 requests and compound the block.
        if stopped_by_provider:
            break
        time.sleep(PAUSE)

    print("-" * 70)
    print("Записей истории : %d" % written)
    print("Без переходов   : %d (проверено; это не ошибка)" % empty)
    print("Профиль 404     : %d (проверено; отложено на срок обновления)" % not_found)
    if lost:
        print("⚠️ ИГРОКОВ НЕ ПРОВЕРЕНО: %d — повтор будет по backoff" % lost)
    if blocked:
        print("⛔ TRANSFERMARKT ОТКЛОНИЛ ЗАПРОСЫ (HTTP 403/429): %d; обход остановлен"
              % blocked)
    if refused:
        print("⚠️ ЗАПИСЬ/ЖУРНАЛ ОТКЛОНЕНЫ У %d — повторить" % refused)
    if stopped_by_provider:
        print("⚠️ Остальная доза оставлена в очереди; повторный запрос к заблокированному источнику не выполнялся.")
    if not apply_:
        print("\nСухой прогон. APPLY=1 — записать.")
    if apply_ and (lost or blocked or refused):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
