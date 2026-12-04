# -*- coding: utf-8 -*-
"""ПОЛНЫЙ состав клуба со стоимостью — одной страницей, а не по игроку.

ЗАЧЕМ. Составы у нас собирались из Викиданных, и это неполные заявки: замер
04.09.2026 — 1362 открытые строки на 294 клуба, полный состав у 42. Владелец
просит полные составы со всеми игроками и стоимостью.

Страница клуба на Transfermarkt отдаёт ВЕСЬ состав со стоимостями СРАЗУ:
замер на «Реале» (verein/418) — 27 строк состава, у каждой номер, позиция,
дата рождения, гражданство и цена. Один запрос на клуб вместо одного на
игрока.

⚠️ МОСТ — ИДЕНТИФИКАТОР, А НЕ ПОХОЖЕСТЬ ИМЁН. Идентификатор клуба берётся не
поиском по названию, а со страницы игрока, чей `transfermarkt_id` у нас уже
есть: профиль печатает свой клуб ссылкой `/verein/<id>`. Замер: Павлович
(574671) → «AC Milan» → verein/5. Сопоставление клубов по имени в этом проекте
уже связывало «Крузейро» с `cruz azul` и выдавало «Vitória S.C.» герб
бразильского EC Vitória.

⚠️ ТРАВМИРОВАННЫЕ ВЫПАДАЛИ ИЗ СОСТАВА МОЛЧА. У игрока с травмой внутри ссылки
на профиль стоит `<span class="verletzt-table">`, и разбор «текст до </a>»
такую строку не берёт вовсе. Замер на «Реале»: 21 имя из 27 — шесть
пропущенных, все травмированные. Снаружи это выглядело бы как «в клубе меньше
игроков», а не как поломка разбора. Поэтому имя берётся СО СНЯТИЕМ ТЕГОВ.

⚠️ ПУСТОЙ РАЗБОР НИЧЕГО НЕ СТИРАЕТ. `apply_club_roster` на пустом списке
возвращает (0,0): разбор, сломавшийся на смене вёрстки, иначе стёр бы составы
у всех клубов подряд. Пустота — это отказ источника, а не «в клубе никого нет».

⚠️ ИСТОЧНИК НАЗЫВАЕТСЯ. Состав и стоимости принадлежат Transfermarkt, их ToS
переиспользование ограничивают, и владелец принял это решение сознательно.
robots.txt сайта на 04.09.2026: `User-agent: * / Allow: /`. UA у нас свой, с
контактом: маскировать происхождение запроса нельзя.

⚠️ ЭМБЛЕМА КЛУБА ЗДЕСЬ НЕ ТРОГАЕТСЯ. Она в `football_club.crest_url` и
приходит с ESPN — у клуба один источник герба, так решил владелец.

ЗАПУСК (сухой по умолчанию; APPLY=1 пишет, по клубу на транзакцию):
    python docs/clubs_roster_transfermarkt.py --limit 5
    APPLY=1 python docs/clubs_roster_transfermarkt.py --limit 200
"""
import argparse
import html as htmlmod
import io
import json
import os
import re
import time
import urllib.parse
import urllib.request

CLUB_PAGE = "https://www.transfermarkt.com/x/startseite/verein/%s"
PLAYER_PAGE = "https://www.transfermarkt.com/x/profil/spieler/%s"
UA = ("SherlockScholesBot/1.0 "
      "(+https://github.com/Aloews/sherlock-scholes-; giafreec@gmail.com)")
PAUSE = 1.5
RETRIES = 3
PAGE = 1000

UNITS = {"bn": 10 ** 9, "m": 10 ** 6, "k": 10 ** 3}

# Строка состава: внешний <tr class="odd|even"> на игрока.
ROW_SPLIT = re.compile(r'<tr class="(?:odd|even)">')
# ⚠️ Имя берётся СО СНЯТИЕМ ТЕГОВ: у травмированного внутри ссылки живёт
# <span class="verletzt-table">, и «текст до </a>» его строку теряет.
NAME_RE = re.compile(r'/profil/spieler/(\d+)"\s*>(.*?)</a>', re.S)
VALUE_RE = re.compile(r'/marktwertverlauf/spieler/\d+"\s*>\s*([^<]+?)\s*</a>')
MONEY_RE = re.compile(r'(€|£|\$)\s*([\d.,]+)\s*(bn|m|k)\b', re.I)
NUM_RE = re.compile(r'rn_nummer>\s*(\d+)\s*<')
POS_RE = re.compile(r'rueckennummer[^"]*"\s+title="([^"]+)"')
DOB_RE = re.compile(r'>(\d{2})/(\d{2})/(\d{4})')
NAT_RE = re.compile(r'title="([^"]+)"[^>]*class="flaggenrahmen"')
# Клуб игрока — прямая ссылка в шапке профиля.
CLUB_OF_PLAYER_RE = re.compile(
    r'data-header__club"[^>]*>\s*<a[^>]*href="/[^"]*/startseite/verein/(\d+)')


def strip_tags(s):
    return htmlmod.unescape(re.sub(r"<[^>]+>", "", s or "")).replace("\xa0", " ").strip()


def parse_money(text):
    """«€15.00m» -> 15000000. Чужая валюта и прочерк -> None.

    ⚠️ Цена в фунтах, записанная в колонку евро, — тихая ошибка в 15 %, и
    выглядит она правдоподобно. Знак валюты проверяется, а не отбрасывается.
    """
    m = MONEY_RE.search(text or "")
    if not m or m.group(1) != "€":
        return None
    try:
        v = int(round(float(m.group(2).replace(",", "")) * UNITS[m.group(3).lower()]))
    except (ValueError, KeyError):
        return None
    return v if v > 0 else None


def parse_roster(page):
    """[{tm_player_id, name, shirt_number, position, born_on, nationality,
    market_value_eur}] со страницы клуба."""
    out = []
    for chunk in ROW_SPLIT.split(page or "")[1:]:
        m = NAME_RE.search(chunk)
        if not m:
            continue
        name = strip_tags(m.group(2))
        if not name:
            continue
        num = NUM_RE.search(chunk)
        pos = POS_RE.search(chunk)
        dob = DOB_RE.search(chunk)
        nat = NAT_RE.search(chunk)
        val = VALUE_RE.search(chunk)
        out.append({
            "tm_player_id": m.group(1),
            "name": name,
            "shirt_number": num.group(1) if num else "",
            "position": htmlmod.unescape(pos.group(1)) if pos else "",
            "born_on": "%s-%s-%s" % (dob.group(3), dob.group(2), dob.group(1)) if dob else "",
            "nationality": htmlmod.unescape(nat.group(1)) if nat else "",
            "market_value_eur": parse_money(val.group(1)) if val else None,
        })
    return out


def get(url):
    """Fetch one public profile/page and preserve response evidence.

    Anti-bot/rate-limit responses are not retried. They apply to the source
    edge, not to one club; the caller will stop the batch rather than multiply
    blocked requests.
    """
    get.last_status = None
    get.last_bytes = 0
    get.last_error = None
    for attempt in range(RETRIES):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Language": "en"})
            with urllib.request.urlopen(req, timeout=30) as fh:
                raw = fh.read()
                get.last_status = getattr(fh, "status", 200)
                get.last_bytes = len(raw)
                return raw.decode("utf-8", "replace")
        except urllib.error.HTTPError as exc:
            get.last_status = exc.code
            get.last_bytes = 0
            get.last_error = "http_%d" % exc.code
            if exc.code in (403, 429) or exc.code < 500 or attempt + 1 == RETRIES:
                return None
        except Exception as exc:                                 # noqa: BLE001
            get.last_error = type(exc).__name__
            if attempt + 1 == RETRIES:
                return None
        time.sleep(PAUSE * 3 * (attempt + 1))
    return None


get.last_status = None
get.last_bytes = 0
get.last_error = None


def classify_roster_bridge_failure():
    """Distinguish a real missing bridge from a failed voter-profile request."""
    status = get.last_status
    error = get.last_error
    response_bytes = get.last_bytes
    if status in (403, 429):
        return "provider_blocked"
    if status == 404 or (status == 200 and response_bytes > 0 and not error):
        return "no_bridge"
    if error or status is None or (status == 200 and response_bytes == 0) or (status and status >= 500):
        return "parse_empty"
    return "no_bridge"


def record_roster_state(club_key, status, roster_count=None, error=None):
    result = sb("rpc/record_club_roster_refresh", method="POST", body={
        "p_club_key": club_key,
        "p_status": status,
        "p_roster_count": roster_count,
        "p_http_status": get.last_status,
        "p_response_bytes": get.last_bytes,
        "p_error": error or get.last_error,
    })
    if result is True or (isinstance(result, list) and result and result[0] is True):
        return True
    print("  ⚠️ не удалось сохранить состояние ростера: %s" % club_key, flush=True)
    return False


def sb(path, method="GET", body=None, params=None):
    url = os.environ["SUPABASE_URL"].rstrip("/") + "/rest/v1/" + path
    if params:
        url += "?" + urllib.parse.urlencode(params)
    key = os.environ["SUPABASE_KEY"]
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={
        "apikey": key, "Authorization": "Bearer " + key,
        "Content-Type": "application/json", "Prefer": "return=minimal"})
    with urllib.request.urlopen(req, timeout=120) as fh:
        raw = fh.read()
    return json.loads(raw) if raw else []


def read_all(path, params):
    """Страницами: PostgREST режет ответ по db-max-rows, и одна страница на
    тысячу молча выглядит как «столько и есть»."""
    out, offset = [], 0
    while True:
        page = sb(path, params=dict(params, limit=PAGE, offset=offset))
        out.extend(page)
        if len(page) < PAGE:
            return out
        offset += PAGE


def clubs_to_do(limit):
    """Use a DB-backed due queue; do not restart at the same first 200 clubs."""
    rows = sb("rpc/club_rosters_to_refresh", method="POST", body={
        "p_limit": limit or 500,
    })
    if rows is None:
        raise SystemExit("club_rosters_to_refresh не ответила — обход отменён")
    return rows


VOTES_NEEDED = 2      # один голос — не мост, см. ниже
VOTERS_MAX = 5


def club_tm_id(club_key, known):
    """Идентификатор клуба на TM — ПО ГОЛОСОВАНИЮ игроков, а не по одному.

    ⚠️ ОДИН ИГРОК МОСТА НЕ ДАЁТ, И ЭТО ЗАМЕРЕНО. Состав у нас собран из
    Викиданных и местами устарел: у «Байерна» в club_squad стоял игрок,
    который на самом деле в «Аугсбурге», и мост по нему привёл на verein/167 —
    Аугсбург. Снаружи это выглядело нормально: 28 игроков, у 27 цена, сумма
    177.8 млн €. Числа правдоподобные, клуб чужой.

    Поэтому берётся до пяти игроков состава, и клуб считается найденным
    только если минимум двое указывают на ОДИН И ТОТ ЖЕ verein. Имена в
    сравнении не участвуют вовсе — голосуют идентификаторы.

    Возвращает (id, как_нашли, голоса) — голоса нужны вызывающему, чтобы
    проверить ростер (см. roster_confirms).
    """
    if known:
        return known, "из базы", {}
    rows = sb("club_squad", params={
        "select": "card_id,cards!inner(transfermarkt_id)",
        "club_key": "eq." + club_key, "left_at": "is.null",
        "cards.transfermarkt_id": "not.is.null", "limit": str(VOTERS_MAX)})
    if rows is None:
        raise SystemExit("club_squad не ответила для %s" % club_key)
    votes = {}
    for r in rows:
        tm = ((r.get("cards") or {}) or {}).get("transfermarkt_id")
        if not tm:
            continue
        page = get(PLAYER_PAGE % tm)
        if get.last_status in (403, 429):
            return None, "provider blocked HTTP %s" % get.last_status, votes
        time.sleep(PAUSE)
        m = CLUB_OF_PLAYER_RE.search(page or "")
        if m:
            votes.setdefault(m.group(1), []).append(tm)
        # Досрочный выход: как только у кого-то набралось нужное число голосов,
        # остальных не спрашиваем — бюджет вежливости конечен.
        best = max(votes.items(), key=lambda kv: len(kv[1])) if votes else None
        if best and len(best[1]) >= VOTES_NEEDED:
            return best[0], "голосов %d из %d" % (len(best[1]), len(votes)), votes
    if votes:
        top = max(votes.items(), key=lambda kv: len(kv[1]))
        return None, ("голосов не хватило: %s" %
                      ", ".join("verein/%s×%d" % (k, len(v)) for k, v in votes.items())), votes
    return None, "не найден", votes


def bridge_owner(tm_id, club_key, taken):
    """Кому уже принадлежит этот verein — или None, если он свободен.

    ⚠️ ОДИН verein — ОДИН КЛУБ, и это единственная улика, которая ловит
    «Страсбур → verein/631». Голосование там сработало ровно так, как
    написано: двое из пяти указали на один клуб. Просто оба уже играли за
    «Челси» — клубы одного владельца, игроки ходят между ними. Вторая улика
    (`roster_confirms`) на таком мосту подтверждает саму себя: голосовавшие
    в заявке «Челси», разумеется, есть.

    Имена здесь не сравниваются вовсе. Сопоставление имён живёт в SQL, а
    занятость идентификатора — это не сопоставление.
    """
    owner = taken.get(tm_id)
    return owner if owner and owner != club_key else None


def roster_confirms(rows, votes, tm_id):
    """Проверка моста ростером: те, кто за него голосовал, обязаны в нём быть.

    ⚠️ Это вторая, независимая улика, и она ничего не стоит — ростер уже
    выкачан. Сравниваются ИДЕНТИФИКАТОРЫ, не имена: игрок либо есть в составе
    клуба, либо нет.
    """
    if not votes:
        return True                    # мост взят из базы — голосов нет
    ids = {r["tm_player_id"] for r in rows}
    return any(v in ids for v in votes.get(tm_id, []))


def main():
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--limit", type=int, default=0, help="сколько клубов (0 — 500 в расписании)")
    ap.add_argument("--club", default=None, help="один club_key")
    args = ap.parse_args()
    apply_ = os.environ.get("APPLY") == "1"

    clubs = clubs_to_do(args.limit)
    if args.club:
        clubs = [c for c in clubs if c["club_key"] == args.club]

    # One Transfermarkt verein can belong to only one canonical club key.
    taken = {c["transfermarkt_id"]: c["club_key"]
             for c in read_all("football_club", {
                 "select": "club_key,transfermarkt_id",
                 "transfermarkt_id": "not.is.null",
                 "order": "club_key"
             })}
    print("Клубов в очереди: %d  (APPLY=%s)"
          % (len(clubs), "да" if apply_ else "нет — сухой прогон"), flush=True)

    bridged = players = priced = lost = no_id = rejected = stolen = 0
    blocked = write_failed = parse_empty = processed = 0
    consecutive_parse_empty = 0
    provider_blocked = False

    for i, c in enumerate(clubs, 1):
        club_key = c["club_key"]
        # Reset response metadata before a multi-request bridge lookup.
        get.last_status = None
        get.last_bytes = 0
        get.last_error = None
        tm_id, how, votes = club_tm_id(club_key, c.get("transfermarkt_id"))
        if not tm_id:
            state = classify_roster_bridge_failure()
            if state == "provider_blocked":
                blocked += 1
                provider_blocked = True
                if apply_:
                    record_roster_state(club_key, "provider_blocked", error=get.last_error or how)
                print("  ⛔ источник ограничил запросы при поиске моста; останавливаю пакет (%s)"
                      % club_key, flush=True)
                break
            if state == "parse_empty":
                lost += 1
                if apply_:
                    record_roster_state(club_key, "parse_empty", error=get.last_error or how)
                print("  ⚠️ %-24s временный сбой при поиске моста (%s; HTTP %s, bytes=%d)"
                      % (club_key[:24], get.last_error or how, get.last_status, get.last_bytes),
                      flush=True)
            else:
                no_id += 1
                if apply_:
                    record_roster_state(club_key, "no_bridge", error=how)
                print("  %-24s проверенного моста пока нет (%s)" % (club_key[:24], how), flush=True)
            continue

        owner = bridge_owner(tm_id, club_key, taken)
        if owner:
            stolen += 1
            if apply_:
                record_roster_state(club_key, "no_bridge", error="verein already assigned to " + owner)
            print("  %-24s verein/%-7s ОТВЕРГНУТ: это мост клуба «%s»"
                  % (club_key[:24], tm_id, owner), flush=True)
            continue

        page = get(CLUB_PAGE % tm_id)
        http_status = get.last_status
        response_bytes = get.last_bytes
        if page is None:
            lost += 1
            status = "provider_blocked" if http_status in (403, 429) else "parse_empty"
            if apply_:
                record_roster_state(club_key, status, error=get.last_error or status)
            print("  ⚠️ %-24s verein/%-7s HTTP %s, bytes=%d, error=%s"
                  % (club_key[:24], tm_id, http_status, response_bytes, get.last_error or "empty"),
                  flush=True)
            if http_status in (403, 429):
                blocked += 1
                provider_blocked = True
                break
            continue

        rows = parse_roster(page)
        if not rows:
            lost += 1
            parse_empty += 1
            consecutive_parse_empty += 1
            if apply_:
                record_roster_state(
                    club_key, "parse_empty", error="HTTP %s, body_bytes=%d, no roster rows parsed"
                    % (http_status, response_bytes)
                )
            print("  ⚠️ %-24s verein/%-7s парсер не нашёл строк (HTTP %s, bytes=%d)"
                  % (club_key[:24], tm_id, http_status, response_bytes), flush=True)
            # A run of empty parses usually means source markup changed. Stop
            # before marking hundreds of valid squads as empty.
            if consecutive_parse_empty >= 3:
                print("  ⛔ три пустых разбора подряд — вероятно изменилась вёрстка; пакет остановлен",
                      flush=True)
                break
            continue
        consecutive_parse_empty = 0

        if not roster_confirms(rows, votes, tm_id):
            rejected += 1
            if apply_:
                record_roster_state(club_key, "no_bridge", len(rows), error="roster did not confirm bridge voters")
            print("  %-24s verein/%-7s ОТВЕРГНУТ: голосовавших нет в составе"
                  % (club_key[:24], tm_id), flush=True)
            continue

        # Persist a newly discovered mapping only after an actual roster has
        # been fetched and independently confirmed. Never cache a failed page.
        if not c.get("transfermarkt_id"):
            if apply_:
                patch = sb("football_club", method="PATCH",
                           params={"club_key": "eq." + club_key},
                           body={"transfermarkt_id": tm_id})
                if patch is None:
                    write_failed += 1
                    record_roster_state(club_key, "write_failed", error="failed to persist club Transfermarkt ID")
                    continue
            bridged += 1
            taken[tm_id] = club_key

        priced_count = sum(1 for row in rows if row["market_value_eur"])
        total = sum(row["market_value_eur"] or 0 for row in rows)
        print("  %-24s verein/%-7s %2d игроков, %2d с ценой, %s € (%s)"
              % (club_key[:24], tm_id, len(rows), priced_count,
                 "{:,}".format(total), how), flush=True)
        players += len(rows)
        priced += priced_count

        if apply_:
            result = sb("rpc/apply_club_roster", method="POST",
                        body={"p_club_key": club_key, "p_rows": rows})
            value = (result[0] if isinstance(result, list) and result else result)
            if not isinstance(value, dict) or int(value.get("written") or 0) <= 0:
                write_failed += 1
                record_roster_state(club_key, "write_failed", error="apply_club_roster returned no written rows")
                print("      ⚠️ запись ростера не подтверждена", flush=True)
                continue
            if not record_roster_state(club_key, "success", len(rows)):
                write_failed += 1
                continue
            removed = int(value.get("removed") or 0)
            if removed:
                print("      выбыло из состава: %d" % removed, flush=True)
        processed += 1
        if i % 25 == 0:
            print("  %d/%d, обработано %d, игроков %d, пустых разборов %d, блокировок %d, отказов записи %d"
                  % (i, len(clubs), processed, players, lost, blocked, write_failed), flush=True)
        time.sleep(PAUSE)

    print("-" * 74)
    print("Клубов успешно обновлено             : %d" % processed)
    print("Мостов заведено (клуб → id на TM)    : %d" % bridged)
    print("Игроков в составах                   : %d, из них с ценой %d" % (players, priced))
    print("Клубов без моста                     : %d" % no_id)
    print("Мостов отвергнуто как чужие/неверные : %d" % (rejected + stolen))
    if lost:
        print("⚠️ Составов не разобрано/нет ответа  : %d" % lost)
    if blocked:
        print("⛔ Transfermarkt HTTP 403/429        : %d; пакет остановлен" % blocked)
    if write_failed:
        print("⚠️ Ошибок записи/подтверждения       : %d" % write_failed)
    if not apply_:
        print("\nСухой прогон. APPLY=1 — записать.")
    if apply_ and (lost or blocked or write_failed):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
