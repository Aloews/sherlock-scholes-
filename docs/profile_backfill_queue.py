#!/usr/bin/env python3
"""Auditable worker for profile_backfill_jobs; requires the matching SQL migration."""
import argparse
import json
import os
import re
import subprocess
import sys
import urllib.parse
import urllib.request
import urllib.error
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# One source-wide circuit breaker per worker run. Once Transfermarkt has
# explicitly returned 403/429 or a bot challenge, don't send the next 99 jobs
# back into the same blocked edge. Continue with the independent Soccer Wiki
# fallback and let the persistent queue retry Transfermarkt in a later run.
TRANSFERMARKT_BLOCKED_THIS_RUN = False


def transfermarkt_source_blocked(output):
    folded = str(output or "").casefold()
    return bool(re.search(
        r"blocked_http|transient_rate_limited|"
        r"(?:http|status)[ =:_-]*(?:403|429)|"
        r"\b(?:403|429)\b|access_denied|rate_limited|robot_check|human_verification",
        folded,
    ))


def usable_photo(url):
    if not url:
        return False
    parsed = urllib.parse.urlparse(str(url))
    if parsed.scheme.lower() not in {"http", "https"} or not parsed.netloc:
        return False
    path = parsed.path
    return not re.search(r"/(default|dummy)[^/]*\.[a-z]+$", path, re.I)


COUNTRY_CODE_EQUIVALENTS = {
    "ES": {"ESP"}, "BR": {"BRA"}, "AR": {"ARG"}, "MX": {"MEX"},
    "PT": {"POR"}, "TR": {"TUR"}, "UY": {"URU"}, "FR": {"FRA"},
    "IT": {"ITA"}, "DK": {"DEN"}, "RS": {"SRB", "SCG"},
    "ME": {"MNE"}, "CZ": {"CZE"}, "CM": {"CMR"}, "IS": {"ISL"},
    "CH": {"SUI"}, "SK": {"SVK"}, "BE": {"BEL"}, "CO": {"COL"},
    "GB": {"ENG", "WAL", "SCO", "NIR", "GBR"}, "GN": {"GUI"},
    "CL": {"CHI"}, "DE": {"GER"}, "HR": {"CRO"}, "PL": {"POL"},
    "RU": {"RUS"}, "SN": {"SEN"}, "IE": {"IRL"}, "NG": {"NGA"},
    "ML": {"MLI"}, "NL": {"NED"}, "NO": {"NOR"}, "SE": {"SWE"},
    "FI": {"FIN"}, "UA": {"UKR"}, "AT": {"AUT"}, "RO": {"ROU"},
    "BG": {"BUL"}, "SI": {"SVN"}, "MK": {"MKD"}, "BA": {"BIH"},
    "AL": {"ALB"}, "GR": {"GRE"}, "US": {"USA"}, "CA": {"CAN"},
    "AU": {"AUS"}, "NZ": {"NZL"}, "ZA": {"RSA"}, "EG": {"EGY"},
    "MA": {"MAR"}, "DZ": {"ALG"}, "TN": {"TUN"}, "CI": {"CIV"},
    "CD": {"COD"}, "GH": {"GHA"}, "BF": {"BFA"}, "PE": {"PER"},
    "EC": {"ECU"}, "PY": {"PAR"}, "VE": {"VEN"}, "CR": {"CRC"},
    "HN": {"HON"}, "SV": {"SLV"}, "JM": {"JAM"}, "TT": {"TRI"},
    "IL": {"ISR"}, "IR": {"IRN"}, "SA": {"KSA"}, "QA": {"QAT"},
    "AE": {"UAE"}, "CN": {"CHN"}, "KR": {"KOR"}, "IN": {"IND"},
    "ID": {"IDN"}, "TH": {"THA"}, "MY": {"MAS"}, "SG": {"SGP"},
    "KZ": {"KAZ"}, "GE": {"GEO"}, "AM": {"ARM"}, "AZ": {"AZE"},
}


def normalized_name_tokens(value):
    normalized = unicodedata.normalize("NFKD", str(value or ""))
    normalized = "".join(ch for ch in normalized if not unicodedata.combining(ch))
    return set(re.findall(r"[a-z0-9]+", normalized.casefold()))


def profile_matches_card(card, profile):
    card_country = str(card.get("country") or "").strip().upper()
    profile_country = str(profile.get("nation_code") or "").strip().upper()
    expected_codes = COUNTRY_CODE_EQUIVALENTS.get(card_country)
    if expected_codes and profile_country and profile_country not in expected_codes:
        return False

    card_born = str(card.get("born_on") or "")[:10]
    profile_born = str(profile.get("born_on") or "")[:10]
    birth_match = bool(card_born and profile_born and card_born == profile_born)
    if card_born and profile_born and card_born != profile_born:
        return False

    profile_names = (profile.get("full_name"), profile.get("name"))
    card_names = (card.get("name_en"), card.get("name"))
    for card_name in card_names:
        card_tokens = normalized_name_tokens(card_name)
        if not card_tokens:
            continue
        for profile_name in profile_names:
            profile_tokens = normalized_name_tokens(profile_name)
            if not profile_tokens:
                continue
            if card_tokens == profile_tokens:
                return True
            if len(card_tokens) >= 2 and card_tokens.issubset(profile_tokens):
                return True
            # Soccer Wiki can prepend a family name (e.g. "Júnior Neymar")
            # while the card uses a mononym. A shared token plus an exact
            # birth date is strong evidence; without the date, reject namesakes.
            if birth_match and card_tokens.intersection(profile_tokens):
                return True
    return False


def classify_result(exit_code, output, verified):
    folded = output.casefold()
    # A successful read-after-write check is authoritative: an earlier source
    # may have failed after another fallback already persisted a valid photo.
    if verified:
        return "succeeded"
    if exit_code != 0 or any(marker in folded for marker in (
        "профилей потеряно", "игроков потеряно", "потеряно пачек",
        "запись отклонена у",
    )):
        return "retry"

    # A zero-photo result is not genuine absence when all regional hosts failed
    # to respond or reported throttling/temporary access errors. Keep the task
    # retryable so a transient source outage cannot strand the card in no_data.
    regional = re.search(r"regional portrait requests?:\s*([^\n]+)", folded)
    if regional and re.search(
        r"no_response|timeout|connection[_ ]?(?:error|reset)|"
        r"http[_ ]?(?:403|429|5\d\d)|\b(?:403|429|5\d\d)\b|robot|blocked",
        regional.group(1),
    ):
        return "retry"

    # A successful process is not proof that the write landed. If a source
    # reported data but read-after-write cannot see it, retry rather than
    # silently classifying a write/filter bug as a genuine data gap.
    if re.search(r"(?:портретов найдено|фото найдено)\s*:\s*[1-9]\d*", folded):
        return "retry"
    if re.search(r"строк статистики\s*:\s*[1-9]\d*", folded):
        return "retry"

    # Mark no_data only when the collector explicitly reports zero source rows.
    if re.search(r"(?:портретов найдено|фото найдено)\s*:\s*0(?:\D|$)", folded):
        return "no_data"
    if re.search(r"строк статистики\s*:\s*0(?:\D|$)", folded):
        return "no_data"
    return "retry"


def image_reachable(url):
    if not usable_photo(url):
        return False
    request = urllib.request.Request(str(url), headers={
        "User-Agent": "SherlockScholes/1.0 (+https://github.com/Aloews/sherlock-scholes-)",
        "Range": "bytes=0-1023",
    })
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            content_type = response.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
            response.read(1024)
            return response.status < 400 and content_type.startswith("image/")
    except (urllib.error.URLError, TimeoutError, ValueError):
        return False


def redact_http_error_detail(detail, secrets=()):
    """Remove credentials from upstream diagnostics before they reach Actions logs."""
    detail = str(detail or "")
    detail = re.sub(
        r"(?i)([\"']?authorization[\"']?\s*[:=]\s*[\"']?(?:bearer\s+)?)[^,\s\"']+",
        r"\1[REDACTED]",
        detail,
    )
    detail = re.sub(
        r"(?i)([\"']?(?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|supabase[_-]?key)[\"']?\s*[:=]\s*[\"']?)[^,\s\"']+",
        r"\1[REDACTED]",
        detail,
    )
    detail = re.sub(r"(?i)(service_role|sb_secret)_[A-Za-z0-9_-]{8,}", "[REDACTED]", detail)
    for secret in secrets:
        if secret:
            detail = detail.replace(secret, "[REDACTED]")
    return " ".join(detail.split())[:2500]


def request(path, params=None, method="GET", body=None):
    base=os.environ["SUPABASE_URL"].rstrip("/"); key=os.environ["SUPABASE_KEY"]
    url=base+"/rest/v1/"+path
    if params: url += "?"+urllib.parse.urlencode(params,doseq=True)
    data=json.dumps(body).encode() if body is not None else None
    req=urllib.request.Request(url,data=data,method=method,headers={
      "apikey":key,"Authorization":"Bearer "+key,"Content-Type":"application/json","Prefer":"return=representation"})
    try:
        with urllib.request.urlopen(req,timeout=90) as response:
            raw=response.read()
    except urllib.error.HTTPError as exc:
        # Include the upstream PostgREST/Postgres diagnostic, but never echo
        # credentials or authorization headers into Actions logs.
        try:
            detail = exc.read(4096).decode("utf-8", errors="replace")
        except Exception:
            detail = ""
        detail = redact_http_error_detail(
            detail, (key, os.environ.get("SUPABASE_KEY", ""))
        )
        raise RuntimeError(
            f"Supabase HTTP {exc.code} for {method} {path}: "
            f"{detail or exc.reason}"
        ) from None
    except urllib.error.URLError as exc:
        raise RuntimeError(f"Supabase network error for {method} {path}: {exc.reason}") from None
    return json.loads(raw) if raw else []


def rpc(name,payload):
    return request("rpc/"+name,method="POST",body=payload)


def repair_zero_attempt_pending_jobs(limit=500):
    """Make legacy pending jobs claimable without resetting their attempts or status."""
    rows=request("profile_backfill_jobs",{
        "select":"id",
        "status":"eq.pending",
        "attempts":"eq.0",
        "max_attempts":"eq.0",
        "task_type":"in.(photo_qid,photo_tm,photo_sw,season_stats)",
        "limit":str(limit),
    })
    if not rows:
        return 0
    ids=[]
    for row in rows:
        job_id=row.get("id")
        if not str(job_id).isdigit():
            raise RuntimeError("profile backfill repair returned a non-numeric job id")
        ids.append(str(job_id))
    # Re-check the eligibility predicate on UPDATE as well as SELECT. A
    # scheduled worker may claim a row between these requests; without the
    # compare-and-set filters this repair could touch a row whose state changed.
    updated=request("profile_backfill_jobs",{
        "id":"in.("+",".join(ids)+")",
        "status":"eq.pending",
        "attempts":"eq.0",
        "max_attempts":"eq.0",
        "select":"id",
    },method="PATCH",body={"max_attempts":3})
    if len(updated)!=len(ids):
        raise RuntimeError(f"profile backfill repair expected {len(ids)} rows, updated {len(updated)}")
    return len(updated)


def fail_exhausted_pending_jobs(limit=500):
    """Normalize legacy pending rows whose retry budget is already exhausted."""
    page_size=500
    last_id=0
    repaired=0
    while repaired < limit:
        pending=request("profile_backfill_jobs",{
            "select":"id,attempts,max_attempts",
            "status":"eq.pending",
            "attempts":"gt.0",
            "task_type":"in.(photo_qid,photo_tm,photo_sw,season_stats)",
            "id":"gt."+str(last_id),
            "order":"id.asc",
            "limit":str(page_size),
        })
        if not pending:
            break
        exhausted={}
        for row in pending:
            try:
                job_id=int(row["id"])
            except (KeyError,TypeError,ValueError):
                raise RuntimeError("pending profile backfill row is missing a valid id")
            try:
                attempts=int(row["attempts"])
                max_attempts=int(row["max_attempts"])
            except (KeyError,TypeError,ValueError):
                raise RuntimeError("pending profile backfill row is missing valid retry counters")
            if job_id <= last_id:
                raise RuntimeError("pending profile backfill pagination returned a non-increasing job id")
            last_id=job_id
            if max_attempts > 0 and attempts >= max_attempts:
                exhausted.setdefault((attempts,max_attempts),[]).append(job_id)
        for (attempts,max_attempts), ids in exhausted.items():
            ids=ids[:max(0,limit-repaired)]
            if not ids:
                continue
            updated=request("profile_backfill_jobs",{
                "id":"in.("+",".join(str(job_id) for job_id in ids)+")",
                "status":"eq.pending",
                "attempts":"eq."+str(attempts),
                "max_attempts":"eq."+str(max_attempts),
                "select":"id",
            },method="PATCH",body={"status":"failed"})
            if len(updated)!=len(ids):
                raise RuntimeError(
                    f"exhausted pending repair expected {len(ids)} rows, updated {len(updated)}"
                )
            repaired += len(updated)
            if repaired >= limit:
                return repaired
        if len(pending) < page_size:
            break
    return repaired


def has_claimable_backfill_work(page_size=500):
    """Return whether a running task or retry-budget-eligible pending task exists."""
    running=request("profile_backfill_jobs",{
        "select":"id",
        "status":"eq.running",
        "limit":"1",
    })
    if running:
        return True

    # PostgREST filters compare a column to a literal, not to another column.
    # Page pending tasks and compare attempts with each row's own max_attempts.
    # This avoids letting exhausted-but-still-pending legacy rows block refills.
    last_id=0
    while True:
        pending=request("profile_backfill_jobs",{
            "select":"id,attempts,max_attempts",
            "status":"eq.pending",
            "id":"gt."+str(last_id),
            "order":"id.asc",
            "limit":str(page_size),
        })
        for row in pending:
            try:
                job_id=int(row["id"])
            except (KeyError,TypeError,ValueError):
                raise RuntimeError("pending profile backfill row is missing a valid id")
            try:
                attempts=int(row["attempts"])
                max_attempts=int(row["max_attempts"])
            except (KeyError,TypeError,ValueError):
                raise RuntimeError("pending profile backfill row is missing valid retry counters")
            if job_id <= last_id:
                raise RuntimeError("pending profile backfill pagination returned a non-increasing job id")
            last_id=job_id
            if attempts < max_attempts:
                return True
        if len(pending) < page_size:
            return False


def enqueue_if_queue_empty(limit):
    """Refill only when no running or retry-budget-eligible pending task exists."""
    if has_claimable_backfill_work():
        print("Skip queue refill: claimable/running work already exists; drain it first.")
        return 0
    return rpc("enqueue_profile_backfill_jobs",{"p_limit":limit})


def verify(job):
    if job["task_type"] in ("photo_tm","photo_qid","photo_sw"):
        rows=request("cards",{"select":"id,photo_url","id":"eq."+job["card_id"],"limit":"1"})
        return bool(rows and image_reachable(rows[0].get("photo_url")))
    rows=request("player_season_stat",{"select":"tm_player_id","tm_player_id":"eq."+str(job["transfermarkt_id"]),"limit":"1"})
    return bool(rows)


def run_collector(job):
    task=job["task_type"]
    if task=="photo_sw":
        cards=request("cards",{"select":"id,name,name_en,country,photo_url,born_on","id":"eq."+job["card_id"],"limit":"1"})
        if not cards:
            return "Фото найдено: 0\\nPlayer card not found",0
        card=cards[0]
        source=request("soccerwiki_player",{
            "select":"name,full_name,photo_url,nation_code,born_on",
            "card_id":"eq."+job["card_id"],"order":"pid.asc"
        })
        candidates=[row for row in source
                    if usable_photo(row.get("photo_url")) and profile_matches_card(card,row)]
        if not candidates:
            return "Фото найдено: 0\\nNo identity-verified Soccer Wiki photo matches card",0
        url=next((row.get("photo_url") for row in candidates
                  if image_reachable(row.get("photo_url"))),None)
        if not url:
            return "ПРОФИЛЕЙ ПОТЕРЯНО: matching Soccer Wiki photo URLs are unreachable",1
        request("cards",params={"id":"eq."+job["card_id"],"or":"(photo_url.is.null,photo_url.eq.)"},
                method="PATCH",body={"photo_url":url})
        rows=request("cards",{"select":"id,photo_url","id":"eq."+job["card_id"],"limit":"1"})
        if rows and rows[0].get("photo_url")==url and image_reachable(rows[0].get("photo_url")):
            return "Фото найдено: 1\\nЗаписано: 1\\nИсточник: Soccer Wiki",0
        if rows and usable_photo(rows[0].get("photo_url")) and image_reachable(rows[0].get("photo_url")):
            return "Фото найдено: 1\\nКарточка уже содержит доступное фото",0
        return "Фото найдено: 1\\nRead-after-write verification failed",0
    if task == "photo_qid":
        # One queue item owns one source. Do not repeat Transfermarkt and
        # Soccer Wiki here: separate photo_tm/photo_sw jobs provide fallbacks
        # and keep transient failures independently retryable.
        command = [sys.executable, "docs/cards_photo_from_qid.py",
                   "--only-card-id", str(job["card_id"])]
        result = subprocess.run(command, cwd=ROOT, env=dict(os.environ, APPLY="1"),
            text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=360)
        output = result.stdout[-12000:]
        if result.returncode == 0 and re.search(r"фото найдено\s*:\s*[1-9]\d*", output.casefold()):
            return output + "\nИсточник: Wikidata", 0
        return output, result.returncode

    if task == "photo_tm":
        global TRANSFERMARKT_BLOCKED_THIS_RUN
        # Wikidata is handled by photo_qid. Re-running it for every Transfermarkt
        # job multiplied source requests. A 403/429 is source-wide evidence, so
        # open a per-run circuit and use Soccer Wiki directly for remaining jobs.
        if TRANSFERMARKT_BLOCKED_THIS_RUN:
            tm_output = (
                "Transfermarkt skipped: source circuit open after a previous "
                "HTTP 403/429 or bot challenge in this worker run."
            )
            tm_exit = 1
        else:
            command = [sys.executable, "docs/cards_photo_transfermarkt.py",
                       "--only", str(job["transfermarkt_id"])]
            result = subprocess.run(command, cwd=ROOT, env=dict(os.environ, APPLY="1"),
                text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=360)
            tm_output = result.stdout[-12000:]
            tm_exit = result.returncode
            if transfermarkt_source_blocked(tm_output):
                TRANSFERMARKT_BLOCKED_THIS_RUN = True
                tm_output += "\nTransfermarkt source circuit opened; no more TM requests this run."

        if tm_exit == 0 and (
            re.search(r"portraits found\s*:\s*[1-9]\d*", tm_output.casefold())
            or re.search(r"портретов найдено\s*:\s*[1-9]\d*", tm_output.casefold())
        ):
            return tm_output + "\nИсточник: Transfermarkt", 0

        sw_output, sw_exit = run_collector({**job, "task_type": "photo_sw"})
        combined = ("Transfermarkt attempt:\n" + tm_output
                    + "\nSoccer Wiki fallback:\n" + sw_output)[-12000:]
        if ("Источник: Soccer Wiki" in sw_output
                or "Карточка уже содержит доступное фото" in sw_output):
            return combined, 0
        # When Transfermarkt is blocked, a negative Soccer Wiki result does not
        # prove that no portrait exists. Preserve the job as retryable/no-data
        # is forbidden until both sources were actually queried.
        if TRANSFERMARKT_BLOCKED_THIS_RUN:
            return combined, 1
        if tm_exit != 0:
            return combined, tm_exit
        if sw_exit != 0:
            return combined, sw_exit
        tm_zero = bool(re.search(
            r"(?:portraits found|портретов найдено)\s*:\s*0(?:\D|$)",
            tm_output.casefold()
        ))
        if tm_zero:
            return combined, 0
        return combined, 1

    if task=="season_stats":
        command=[sys.executable,"docs/players_stats_transfermarkt.py","--only",str(job["transfermarkt_id"]),"--include-unvalued"]
    else:
        raise ValueError("Unsupported task type: "+str(task))
    result=subprocess.run(command,cwd=ROOT,env=dict(os.environ,APPLY="1"),text=True,
      stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=360)
    output=result.stdout[-12000:]
    return output,result.returncode


def finish(job_id,verified,no_data=False,error=None):
    return rpc("finish_profile_backfill_job",{"p_job_id":job_id,"p_verified":verified,"p_no_data":no_data,"p_error":error})


def final_job_results(results):
    """Return the last observed status for each job, preserving anonymous test rows."""
    latest = {}
    anonymous = []
    for index, item in enumerate(results):
        job_id = item.get("job_id")
        if job_id is None:
            anonymous.append((index, item))
        else:
            latest[job_id] = item
    return list(latest.values()) + [item for _, item in anonymous]


def result_exit_code(results):
    """Fail only when a job reaches terminal failure; pending retries are expected."""
    final_results = final_job_results(results)
    return 1 if any(item.get("status") == "failed" for item in final_results) else 0


def rpc_status(value):
    while isinstance(value, list):
        if not value:
            return ""
        value = value[0]
    if isinstance(value, dict):
        for key in ("finish_profile_backfill_job", "status", "result"):
            if key in value:
                return rpc_status(value[key])
    return str(value)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--enqueue-only",action="store_true")
    parser.add_argument("--enqueue-limit",type=int,default=10)
    parser.add_argument("--batch-size",type=int,default=10)
    parser.add_argument("--max-jobs",type=int,default=100)
    parser.add_argument("--report",default="profile-backfill-result.jsonl")
    args=parser.parse_args()
    if not os.environ.get("SUPABASE_URL") or not os.environ.get("SUPABASE_KEY"):
        parser.error("SUPABASE_URL and SUPABASE_KEY are required")
    if not 1 <= args.enqueue_limit <= 1000:
        parser.error("--enqueue-limit must be between 1 and 1000")
    if not 1 <= args.batch_size <= 20 or not 1 <= args.max_jobs <= 500:
        parser.error("--batch-size must be 1..20 and --max-jobs must be 1..500")
    repaired=repair_zero_attempt_pending_jobs()
    if repaired:
        print("Re-enabled pending jobs with zero retry budget:",repaired)
    exhausted=fail_exhausted_pending_jobs()
    if exhausted:
        print("Normalized pending jobs with exhausted retry budgets to failed:",exhausted)
    enqueued=enqueue_if_queue_empty(args.enqueue_limit)
    print("New jobs enqueued:",enqueued)
    if args.enqueue_only: return 0
    results=[]; processed=0
    while processed<args.max_jobs:
        jobs=rpc("claim_profile_backfill_jobs",{"p_limit":min(args.batch_size,args.max_jobs-processed),"p_lease_minutes":45})
        if not jobs: break
        for job in jobs:
            result={"job_id":job["id"],"card_id":job["card_id"],"task_type":job["task_type"],"status":"failed"}
            try:
                if verify(job):
                    result["status"]="succeeded"; finish(job["id"],True)
                else:
                    output,exit_code=run_collector(job)
                    result["collector_tail"]=output[-1000:]
                    status=classify_result(exit_code,output,verify(job))
                    if status=="retry": raise RuntimeError("collector failed: "+output[-2500:])
                    if status=="succeeded":
                        result["status"]="succeeded"; finish(job["id"],True)
                    else:
                        result["status"]="no_data"; finish(job["id"],False,no_data=True,error=output[-1000:])
            except Exception as exc:
                result["error"]=str(exc)[:2000]
                try: result["status"]=rpc_status(finish(job["id"],False,error=result["error"]))
                except Exception as finish_exc: result["finish_error"]=str(finish_exc)[:500]
            results.append(result); processed+=1
            print(json.dumps(result,ensure_ascii=False))
    with open(args.report,"w",encoding="utf-8") as handle:
        for item in results: handle.write(json.dumps(item,ensure_ascii=False)+"\n")
    final_results=final_job_results(results)
    summary={"processed":processed,"unique_jobs":len(final_results),
      "succeeded":sum(x["status"]=="succeeded" for x in final_results),
      "no_data":sum(x["status"]=="no_data" for x in final_results),
      "retry_or_failed":sum(x["status"] in ("pending","failed") for x in final_results),
      "report":args.report}
    print(json.dumps(summary,ensure_ascii=False))
    return result_exit_code(results)


if __name__=="__main__": raise SystemExit(main())
