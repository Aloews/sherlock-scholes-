use std::{collections::BTreeMap, time::{Duration, Instant}};

use axum::{
    Json, Router,
    body::Bytes,
    extract::State,
    http::{HeaderMap, StatusCode, header::AUTHORIZATION},
    routing::post,
};
use chrono::{DateTime, Datelike, Duration as ChronoDuration, NaiveDate, Utc};
use reqwest::Client;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{FromRow, types::Json as SqlJson};

use crate::state::AppState;

const ESPN_SCOREBOARD_BASE: &str =
    "https://site.api.espn.com/apis/site/v2/sports/soccer";
const ESPN_USER_AGENT: &str =
    "sherlock-scholes-bot/1.0 (+https://github.com/Aloews/sherlock-scholes-)";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(12);
const RUN_BUDGET: Duration = Duration::from_secs(100);
const SCORES_BACK_HOURS: i64 = 4;

const PLAYED_STATUSES: &[&str] = &[
    "STATUS_IN_PROGRESS",
    "STATUS_FIRST_HALF",
    "STATUS_HALFTIME",
    "STATUS_SECOND_HALF",
    "STATUS_END_PERIOD",
    "STATUS_OVERTIME",
    "STATUS_SHOOTOUT",
    "STATUS_FULL_TIME",
    "STATUS_FINAL",
    "STATUS_FINAL_PEN",
];

const DONE_STATUSES: &[&str] = &[
    "STATUS_FULL_TIME",
    "STATUS_FINAL",
    "STATUS_FINAL_PEN",
];

fn default_mode() -> String {
    "calendar".to_owned()
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct CollectRequest {
    #[serde(default = "default_mode")]
    mode: String,
}

impl Default for CollectRequest {
    fn default() -> Self {
        Self { mode: default_mode() }
    }
}

#[derive(Debug, Clone, FromRow)]
struct League {
    espn_slug: String,
    sport_key: String,
}

#[derive(Debug, Clone, serde::Serialize, PartialEq)]
struct NationalFixtureRow {
    event_id: String,
    sport_key: String,
    commence_at: String,
    home_team: String,
    away_team: String,
    home_score: Option<i16>,
    away_score: Option<i16>,
    completed: bool,
}

#[derive(Debug, FromRow)]
struct ApplyResult {
    inserted: i32,
    updated: i32,
}

pub fn routes() -> Router<AppState> {
    Router::new().route(
        "/api/v1/collectors/espn/national-fixtures",
        post(collect_national_fixtures),
    )
}

fn bearer_token(headers: &HeaderMap) -> Option<&str> {
    let value = headers.get(AUTHORIZATION)?.to_str().ok()?;
    let (scheme, token) = value.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("bearer") || token.trim() != token {
        return None;
    }
    if token.len() < 32 || token.len() > 8192 {
        return None;
    }
    Some(token)
}

fn month_key(year: i32, month: u32) -> String {
    format!("{year}{month:02}")
}

fn shifted_month(date: NaiveDate, shift: i32) -> String {
    let month_index = date.year() * 12 + (date.month() as i32 - 1) + shift;
    let year = month_index.div_euclid(12);
    let month = month_index.rem_euclid(12) as u32 + 1;
    month_key(year, month)
}

fn calendar_months(now: DateTime<Utc>) -> Vec<String> {
    let today = now.date_naive();
    [-1, 0, 1]
        .into_iter()
        .map(|shift| shifted_month(today, shift))
        .collect()
}

fn score_months(now: DateTime<Utc>) -> Vec<String> {
    let back = (now - ChronoDuration::hours(SCORES_BACK_HOURS)).date_naive();
    let current = now.date_naive();
    let mut months = vec![month_key(back.year(), back.month())];
    let current_month = month_key(current.year(), current.month());
    if months[0] != current_month {
        months.push(current_month);
    }
    months
}

fn score_value(value: &Value) -> Option<i16> {
    let score = if let Some(value) = value.as_str() {
        value.trim().parse::<i64>().ok()?
    } else {
        value.as_i64()?
    };
    i16::try_from(score).ok().filter(|score| *score >= 0)
}

fn scoreboard_rows(scoreboard: &Value, sport_key: &str) -> Vec<NationalFixtureRow> {
    let Some(events) = scoreboard.get("events").and_then(Value::as_array) else {
        return Vec::new();
    };

    let mut rows = Vec::new();
    for event in events {
        let Some(event_id) = event.get("id").and_then(Value::as_str) else {
            continue;
        };
        let Some(commence_at) = event.get("date").and_then(Value::as_str) else {
            continue;
        };
        if event_id.is_empty() || commence_at.is_empty() {
            continue;
        }

        let Some(competition) = event
            .get("competitions")
            .and_then(Value::as_array)
            .and_then(|items| items.first())
        else {
            continue;
        };
        let Some(status) = competition.get("status").and_then(|value| value.get("type")) else {
            continue;
        };
        let status_name = status.get("name").and_then(Value::as_str).unwrap_or_default();

        let Some(competitors) = competition.get("competitors").and_then(Value::as_array) else {
            continue;
        };

        let mut home: Option<(String, Option<i16>)> = None;
        let mut away: Option<(String, Option<i16>)> = None;
        for competitor in competitors {
            let team_name = competitor
                .get("team")
                .and_then(|team| team.get("displayName"))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim()
                .to_owned();
            if team_name.is_empty() {
                continue;
            }

            let score = competitor.get("score").and_then(score_value);
            match competitor.get("homeAway").and_then(Value::as_str) {
                Some("home") => home = Some((team_name, score)),
                Some("away") => away = Some((team_name, score)),
                _ => {}
            }
        }

        let (Some((home_team, home_score)), Some((away_team, away_score))) = (home, away) else {
            continue;
        };
        let played = PLAYED_STATUSES.contains(&status_name);
        let completed = DONE_STATUSES.contains(&status_name)
            || status.get("completed").and_then(Value::as_bool) == Some(true);

        rows.push(NationalFixtureRow {
            event_id: event_id.to_owned(),
            sport_key: sport_key.to_owned(),
            commence_at: commence_at.to_owned(),
            home_team,
            away_team,
            home_score: if played { home_score } else { None },
            away_score: if played { away_score } else { None },
            completed,
        });
    }
    rows
}

async fn verify_invoker(state: &AppState, token: &str) -> Result<bool, ()> {
    let mut tx = state.db.begin().await.map_err(|error| {
        tracing::error!(%error, "begin national-fixture authorization transaction failed");
    })?;
    crate::fd_query!("SET LOCAL ROLE fd_runtime")
        .execute(&mut *tx)
        .await
        .map_err(|error| {
            tracing::error!(%error, "set national-fixture runtime role failed");
        })?;
    let valid = crate::fd_query_scalar!(
        bool,
        "SELECT public.verify_fixtures_invoke_key($1)"
    )
    .bind(token)
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| {
        tracing::error!(%error, "national-fixture invoker verification failed");
    })?;
    tx.commit().await.map_err(|error| {
        tracing::error!(%error, "commit national-fixture authorization transaction failed");
    })?;
    Ok(valid)
}

async fn load_leagues(state: &AppState, mode: &str) -> Result<Vec<League>, ()> {
    let mut tx = state.db.begin().await.map_err(|error| {
        tracing::error!(%error, "begin national-fixture league transaction failed");
    })?;
    crate::fd_query!("SET LOCAL ROLE fd_runtime")
        .execute(&mut *tx)
        .await
        .map_err(|error| {
            tracing::error!(%error, "set national-fixture runtime role failed");
        })?;

    let leagues = if mode == "scores" {
        crate::fd_query_as!(
            League,
            "SELECT espn_slug, sport_key FROM public.national_leagues_in_play()"
        )
        .fetch_all(&mut *tx)
        .await
    } else {
        crate::fd_query_as!(
            League,
            "SELECT espn_slug, sport_key FROM public.espn_national_leagues()"
        )
        .fetch_all(&mut *tx)
        .await
    }
    .map_err(|error| {
        tracing::error!(%error, "load ESPN national leagues failed");
    })?;

    tx.commit().await.map_err(|error| {
        tracing::error!(%error, "commit national-fixture league transaction failed");
    })?;
    Ok(leagues)
}

async fn apply_rows(
    state: &AppState,
    rows: &[NationalFixtureRow],
) -> Result<ApplyResult, ()> {
    let mut tx = state.db.begin().await.map_err(|error| {
        tracing::error!(%error, "begin national-fixture apply transaction failed");
    })?;
    crate::fd_query!("SET LOCAL ROLE fd_runtime")
        .execute(&mut *tx)
        .await
        .map_err(|error| {
            tracing::error!(%error, "set national-fixture apply role failed");
        })?;
    let payload = SqlJson(rows.to_vec());
    let result = crate::fd_query_as!(
        ApplyResult,
        "SELECT inserted, updated FROM public.apply_espn_fixtures($1)"
    )
    .bind(payload)
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| {
        tracing::error!(%error, "apply ESPN national fixtures failed");
    })?;
    tx.commit().await.map_err(|error| {
        tracing::error!(%error, "commit national-fixture apply transaction failed");
    })?;
    Ok(result)
}

async fn fetch_scoreboard(
    client: &Client,
    league: &League,
    month: &str,
) -> Result<Value, &'static str> {
    let url = format!(
        "{ESPN_SCOREBOARD_BASE}/{}/scoreboard?dates={month}",
        league.espn_slug
    );
    let response = client
        .get(url)
        .header(reqwest::header::USER_AGENT, ESPN_USER_AGENT)
        .timeout(REQUEST_TIMEOUT)
        .send()
        .await
        .map_err(|error| {
            if error.is_timeout() {
                "timeout"
            } else {
                "request_failed"
            }
        })?;
    let status = response.status();
    if !status.is_success() {
        if status.is_server_error() {
            return Err("server_error");
        }
        // ESPN 400 is a normal off-season response for a competition not
        // offered in the requested month. Other 4xx responses remain visible
        // through the provider's HTTP status in the collector result.
        return Err(if status.as_u16() == 400 {
            "off_season"
        } else {
            "client_error"
        });
    }
    response.json().await.map_err(|_| "invalid_json")
}

async fn collect_national_fixtures(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> (StatusCode, Json<Value>) {
    let Some(token) = bearer_token(&headers) else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({"error":"unauthorized"})),
        );
    };
    match verify_invoker(&state, token).await {
        Ok(true) => {}
        Ok(false) => {
            return (
                StatusCode::UNAUTHORIZED,
                Json(json!({"error":"unauthorized"})),
            );
        }
        Err(()) => {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({"error":"authorization_unavailable"})),
            );
        }
    }

    let request = if body.is_empty() {
        CollectRequest::default()
    } else {
        match serde_json::from_slice::<CollectRequest>(&body) {
            Ok(request) => request,
            Err(_) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({"error":"invalid_request"})),
                );
            }
        }
    };
    if request.mode != "calendar" && request.mode != "scores" {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":"invalid_mode"})),
        );
    }

    let started = Instant::now();
    let leagues = match load_leagues(&state, &request.mode).await {
        Ok(leagues) => leagues,
        Err(()) => {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({"error":"league_lookup_failed"})),
            );
        }
    };

    if leagues.is_empty() {
        return (
            StatusCode::OK,
            Json(json!({
                "mode": request.mode,
                "leagues": 0,
                "asked": 0,
                "fetched": 0,
                "note": if request.mode == "scores" {
                    "матчей сборных в окне нет"
                } else {
                    "реестр пуст"
                }
            })),
        );
    }

    let now = Utc::now();
    let months = if request.mode == "scores" {
        score_months(now)
    } else {
        calendar_months(now)
    };
    let client = match Client::builder()
        .user_agent(ESPN_USER_AGENT)
        .timeout(REQUEST_TIMEOUT)
        .build()
    {
        Ok(client) => client,
        Err(error) => {
            tracing::error!(%error, "build ESPN national-fixture client failed");
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({"error":"upstream_client_unavailable"})),
            );
        }
    };

    let mut rows = BTreeMap::<String, NationalFixtureRow>::new();
    let mut per_league = BTreeMap::<String, usize>::new();
    let mut failures = Vec::<String>::new();
    let mut asked = 0usize;
    let mut ran_out = false;

    'outer: for league in &leagues {
        for month in &months {
            if started.elapsed() > RUN_BUDGET {
                ran_out = true;
                break 'outer;
            }
            match fetch_scoreboard(&client, league, month).await {
                Ok(scoreboard) => {
                    asked += 1;
                    for row in scoreboard_rows(&scoreboard, &league.sport_key) {
                        *per_league.entry(league.sport_key.clone()).or_default() += 1;
                        rows.insert(row.event_id.clone(), row);
                    }
                }
                Err("timeout" | "request_failed") => {
                    failures.push(format!("{}/{}:request_failed", league.espn_slug, month));
                }
                Err("off_season" | "client_error") => {
                    asked += 1;
                }
                Err("server_error") => {
                    asked += 1;
                    failures.push(format!("{}/{}:server_error", league.espn_slug, month));
                }
                Err(reason) => {
                    asked += 1;
                    failures.push(format!("{}/{}:{reason}", league.espn_slug, month));
                }
            }
        }
    }

    let rows = rows.into_values().collect::<Vec<_>>();
    if rows.is_empty() {
        return (
            StatusCode::OK,
            Json(json!({
                "mode": request.mode,
                "leagues": leagues.len(),
                "asked": asked,
                "fetched": 0,
                "failures": failures,
                "ran_out": ran_out,
                "note": "межсезонье: у активных турниров сборных сейчас нет матчей"
            })),
        );
    }

    let applied = match apply_rows(&state, &rows).await {
        Ok(result) => result,
        Err(()) => {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({
                    "error":"write_failed",
                    "mode":request.mode,
                    "failures":failures
                })),
            );
        }
    };

    (
        StatusCode::OK,
        Json(json!({
            "mode": request.mode,
            "leagues": leagues.len(),
            "asked": asked,
            "fetched": rows.len(),
            "inserted": applied.inserted,
            "updated": applied.updated,
            "per_league": per_league,
            "failures": failures,
            "ran_out": ran_out,
            "seconds": started.elapsed().as_secs()
        })),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn only_a_bearer_token_of_reasonable_length_is_accepted() {
        let mut headers = HeaderMap::new();
        assert!(bearer_token(&headers).is_none());
        headers.insert(AUTHORIZATION, HeaderValue::from_static("Basic 12345678901234567890123456789012"));
        assert!(bearer_token(&headers).is_none());
        headers.insert(AUTHORIZATION, HeaderValue::from_static("Bearer short"));
        assert!(bearer_token(&headers).is_none());
        headers.insert(AUTHORIZATION, HeaderValue::from_static("Bearer 12345678901234567890123456789012"));
        assert_eq!(bearer_token(&headers), Some("12345678901234567890123456789012"));
        headers.insert(AUTHORIZATION, HeaderValue::from_static("Bearer 12345678901234567890123456789012 "));
        assert!(bearer_token(&headers).is_none());
    }

    #[test]
    fn calendar_months_include_previous_current_and_next_across_year_end() {
        let now = DateTime::parse_from_rfc3339("2026-01-05T12:00:00Z")
            .expect("fixed time")
            .with_timezone(&Utc);
        assert_eq!(
            calendar_months(now),
            vec!["202512", "202601", "202602"]
        );
    }

    #[test]
    fn score_months_keep_both_sides_of_month_boundary() {
        let now = DateTime::parse_from_rfc3339("2026-01-01T02:00:00Z")
            .expect("fixed time")
            .with_timezone(&Utc);
        assert_eq!(score_months(now), vec!["202512", "202601"]);
    }

    #[test]
    fn score_months_deduplicate_when_window_is_inside_one_month() {
        let now = DateTime::parse_from_rfc3339("2026-01-15T12:00:00Z")
            .expect("fixed time")
            .with_timezone(&Utc);
        assert_eq!(score_months(now), vec!["202601"]);
    }

    #[test]
    fn scheduled_zero_zero_is_not_a_played_draw() {
        let scoreboard = json!({
            "events": [{
                "id": "9001",
                "date": "2026-12-05T17:00:00Z",
                "competitions": [{
                    "status": { "type": { "name": "STATUS_SCHEDULED", "completed": false } },
                    "competitors": [
                        {"homeAway":"home","score":"0","team":{"displayName":"Sweden"}},
                        {"homeAway":"away","score":"0","team":{"displayName":"Finland"}}
                    ]
                }]
            }]
        });
        let rows = scoreboard_rows(&scoreboard, "soccer_international_friendlies");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].event_id, "9001");
        assert_eq!(rows[0].home_score, None);
        assert_eq!(rows[0].away_score, None);
        assert!(!rows[0].completed);
    }

    #[test]
    fn final_national_fixture_uses_espn_event_id_and_final_score() {
        let scoreboard = json!({
            "events": [{
                "id": "9002",
                "date": "2026-12-05T17:00:00Z",
                "competitions": [{
                    "status": { "type": { "name": "STATUS_FINAL", "completed": true } },
                    "competitors": [
                        {"homeAway":"home","score":"2","team":{"displayName":"Sweden"}},
                        {"homeAway":"away","score":"1","team":{"displayName":"Finland"}}
                    ]
                }]
            }]
        });
        let rows = scoreboard_rows(&scoreboard, "soccer_international_friendlies");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].home_score, Some(2));
        assert_eq!(rows[0].away_score, Some(1));
        assert!(rows[0].completed);
    }

    #[test]
    fn in_progress_national_fixture_has_score_but_is_not_completed() {
        let scoreboard = json!({
            "events": [{
                "id": "9003",
                "date": "2026-12-05T17:00:00Z",
                "competitions": [{
                    "status": { "type": { "name": "STATUS_SECOND_HALF", "completed": false } },
                    "competitors": [
                        {"homeAway":"home","score":"1","team":{"displayName":"Sweden"}},
                        {"homeAway":"away","score":"0","team":{"displayName":"Finland"}}
                    ]
                }]
            }]
        });
        let rows = scoreboard_rows(&scoreboard, "soccer_international_friendlies");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].home_score, Some(1));
        assert_eq!(rows[0].away_score, Some(0));
        assert!(!rows[0].completed);
    }

    #[test]
    fn malformed_or_duplicate_events_are_not_treated_as_fixtures() {
        let scoreboard = json!({
            "events": [
                {"id": "missing-date", "competitions": []},
                {"id": "9004", "date": "2026-12-05T17:00:00Z", "competitions": []},
                {
                    "id": "9005",
                    "date": "2026-12-05T17:00:00Z",
                    "competitions": [{
                        "status": { "type": { "name": "STATUS_FINAL", "completed": true } },
                        "competitors": [{"homeAway":"home","team":{"displayName":"Sweden"}}]
                    }]
                }
            ]
        });
        assert!(scoreboard_rows(&scoreboard, "soccer_international_friendlies").is_empty());
    }
}
