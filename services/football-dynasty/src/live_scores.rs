use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use reqwest::{Client, StatusCode as UpstreamStatus};
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::{FromRow, types::Json as SqlJson};
use std::time::Duration;

use crate::state::AppState;

const ESPN_SCOREBOARD_BASE: &str =
    "https://site.api.espn.com/apis/site/v2/sports/soccer";
const ESPN_USER_AGENT: &str =
    "sherlock-scholes-bot/1.0 (+https://github.com/Aloews/sherlock-scholes-)";
const UPSTREAM_TIMEOUT: Duration = Duration::from_secs(20);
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
];

#[derive(Debug, Clone, FromRow)]
struct League {
    sport_key: String,
    espn_slug: String,
    matches: i32,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
struct ScoreRow {
    sport_key: String,
    home: String,
    away: String,
    home_score: i16,
    away_score: i16,
    completed: bool,
    commence_at: String,
}

#[derive(Debug, FromRow)]
struct ApplyResult {
    written: i32,
    ambiguous: i32,
    unmatched: i32,
    seen: i32,
}

pub fn routes() -> axum::Router<AppState> {
    axum::Router::new().route(
        "/api/v1/collectors/espn/live-scores",
        axum::routing::post(collect_live_scores),
    )
}

fn bearer_token(headers: &HeaderMap) -> Option<&str> {
    let value = headers.get(axum::http::header::AUTHORIZATION)?.to_str().ok()?;
    let (scheme, token) = value.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("bearer") || token.trim() != token {
        return None;
    }
    if token.len() < 32 || token.len() > 8192 {
        return None;
    }
    Some(token)
}

fn parse_score(value: &Value) -> Option<i16> {
    if let Some(text) = value.as_str() {
        return text.trim().parse::<i16>().ok().filter(|score| *score >= 0);
    }
    if let Some(score) = value.as_i64() {
        return i16::try_from(score).ok().filter(|score| *score >= 0);
    }
    value.as_f64()
        .filter(|score| score.is_finite() && *score >= 0.0 && *score <= i16::MAX as f64)
        .map(|score| score as i16)
}

fn scoreboard_rows(scoreboard: &Value, sport_key: &str) -> Vec<ScoreRow> {
    let Some(events) = scoreboard.get("events").and_then(Value::as_array) else {
        return Vec::new();
    };

    let mut result = Vec::new();
    for event in events {
        let Some(competition) = event
            .get("competitions")
            .and_then(Value::as_array)
            .and_then(|items| items.first())
        else {
            continue;
        };
        let Some(status) = competition
            .get("status")
            .and_then(|status| status.get("type"))
        else {
            continue;
        };
        let Some(status_name) = status.get("name").and_then(Value::as_str) else {
            continue;
        };
        if !PLAYED_STATUSES.contains(&status_name) {
            // ESPN returns a scheduled fixture as 0-0. That is not a played
            // score and must never mutate a prediction/settlement row.
            continue;
        }

        let Some(competitors) = competition.get("competitors").and_then(Value::as_array) else {
            continue;
        };
        let mut home: Option<(&str, i16)> = None;
        let mut away: Option<(&str, i16)> = None;
        for competitor in competitors {
            let team_name = competitor
                .get("team")
                .and_then(|team| team.get("displayName"))
                .and_then(Value::as_str)
                .unwrap_or_default();
            if team_name.trim().is_empty() {
                continue;
            }
            let Some(score) = competitor.get("score").and_then(parse_score) else {
                continue;
            };
            match competitor.get("homeAway").and_then(Value::as_str) {
                Some("home") => home = Some((team_name, score)),
                Some("away") => away = Some((team_name, score)),
                _ => {}
            }
        }
        let (Some((home_name, home_score)), Some((away_name, away_score))) = (home, away) else {
            continue;
        };
        let Some(commence_at) = event.get("date").and_then(Value::as_str) else {
            continue;
        };
        if commence_at.trim().is_empty() {
            continue;
        }

        result.push(ScoreRow {
            sport_key: sport_key.to_owned(),
            home: home_name.to_owned(),
            away: away_name.to_owned(),
            home_score,
            away_score,
            completed: status.get("completed").and_then(Value::as_bool) == Some(true),
            commence_at: commence_at.to_owned(),
        });
    }
    result
}

async fn fetch_scoreboard(client: &Client, league: &League) -> Result<Value, String> {
    let url = format!("{ESPN_SCOREBOARD_BASE}/{}/scoreboard", league.espn_slug);
    let response = client
        .get(&url)
        .header("User-Agent", ESPN_USER_AGENT)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status()));
    }
    response
        .json::<Value>()
        .await
        .map_err(|error| format!("invalid JSON: {error}"))
}

async fn verify_invoker(state: &AppState, token: &str) -> Result<bool, ()> {
    let mut tx = state.db.begin().await.map_err(|error| {
        tracing::error!(%error, "begin live-score authorization transaction failed");
    })?;
    crate::fd_query!("SET LOCAL ROLE fd_runtime")
        .execute(&mut *tx)
        .await
        .map_err(|error| {
            tracing::error!(%error, "set live-score runtime role failed");
        })?;
    let valid = crate::fd_query_scalar!(
        bool,
        "SELECT public.verify_fixtures_invoke_key($1)"
    )
    .bind(token)
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| {
        tracing::error!(%error, "live-score invoker verification failed");
    })?;
    tx.commit().await.map_err(|error| {
        tracing::error!(%error, "commit live-score authorization transaction failed");
    })?;
    Ok(valid)
}

async fn collect_leagues(state: &AppState) -> Result<Vec<League>, ()> {
    let mut tx = state.db.begin().await.map_err(|error| {
        tracing::error!(%error, "begin live-score league transaction failed");
    })?;
    crate::fd_query!("SET LOCAL ROLE fd_runtime")
        .execute(&mut *tx)
        .await
        .map_err(|error| {
            tracing::error!(%error, "set live-score runtime role failed");
        })?;
    let leagues = crate::fd_query_as!(
        League,
        "SELECT sport_key, espn_slug, matches FROM public.espn_leagues_in_play()"
    )
    .fetch_all(&mut *tx)
    .await
    .map_err(|error| {
        tracing::error!(%error, "load ESPN leagues in play failed");
    })?;
    tx.commit().await.map_err(|error| {
        tracing::error!(%error, "commit live-score league transaction failed");
    })?;
    Ok(leagues)
}

async fn apply_rows(state: &AppState, rows: &[ScoreRow]) -> Result<ApplyResult, ()> {
    let mut tx = state.db.begin().await.map_err(|error| {
        tracing::error!(%error, "begin live-score apply transaction failed");
    })?;
    crate::fd_query!("SET LOCAL ROLE fd_runtime")
        .execute(&mut *tx)
        .await
        .map_err(|error| {
            tracing::error!(%error, "set live-score runtime role failed");
        })?;
    let payload = SqlJson(rows);
    let result = crate::fd_query_as!(
        ApplyResult,
        "SELECT written, ambiguous, unmatched, seen FROM public.apply_espn_scores($1)"
    )
    .bind(payload)
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| {
        tracing::error!(%error, "apply ESPN scores transaction failed");
    })?;
    tx.commit().await.map_err(|error| {
        tracing::error!(%error, "commit ESPN scores transaction failed");
    })?;
    Ok(result)
}

async fn collect_live_scores(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, StatusCode> {
    let token = bearer_token(&headers).ok_or(StatusCode::UNAUTHORIZED)?;
    match verify_invoker(&state, token).await {
        Ok(true) => {}
        Ok(false) => return Err(StatusCode::UNAUTHORIZED),
        Err(()) => return Err(StatusCode::SERVICE_UNAVAILABLE),
    }

    let leagues = collect_leagues(&state)
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    if leagues.is_empty() {
        return Ok(Json(json!({
            "leagues": 0,
            "written": 0,
            "note": "матчей в окне нет"
        })));
    }

    let client = Client::builder()
        .user_agent(ESPN_USER_AGENT)
        .timeout(UPSTREAM_TIMEOUT)
        .build()
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;

    let mut rows = Vec::new();
    let mut failures = Vec::new();
    for league in &leagues {
        match fetch_scoreboard(&client, league).await {
            Ok(scoreboard) => rows.extend(scoreboard_rows(&scoreboard, &league.sport_key)),
            Err(error) => {
                let detail = error.chars().take(40).collect::<String>();
                failures.push(format!("{}:{detail}", league.espn_slug));
            }
        }
    }

    if rows.is_empty() {
        return Ok(Json(json!({
            "leagues": leagues.len(),
            "written": 0,
            "failures": failures,
            "note": "лиги в игре есть, счёта ещё нет"
        })));
    }

    let applied = apply_rows(&state, &rows)
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;

    Ok(Json(json!({
        "leagues": leagues.len(),
        "fetched": rows.len(),
        "written": applied.written,
        "ambiguous": applied.ambiguous,
        "unmatched": applied.unmatched,
        "seen": applied.seen,
        "failures": failures
    })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::{HeaderValue, header::AUTHORIZATION};
    use serde_json::json;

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
    }

    #[test]
    fn scheduled_zero_zero_is_not_a_score() {
        let payload = json!({
            "events":[{
                "date":"2026-12-04T20:00Z",
                "competitions":[{
                    "status":{"type":{"name":"STATUS_SCHEDULED","completed":false}},
                    "competitors":[
                        {"homeAway":"home","score":"0","team":{"displayName":"Home FC"}},
                        {"homeAway":"away","score":"0","team":{"displayName":"Away FC"}}
                    ]
                }]
            }]
        });
        assert!(scoreboard_rows(&payload, "soccer_england_premier_league").is_empty());
    }

    #[test]
    fn played_zero_zero_and_completion_are_preserved() {
        let payload = json!({
            "events":[{
                "date":"2026-12-04T20:00Z",
                "competitions":[{
                    "status":{"type":{"name":"STATUS_FINAL","completed":true}},
                    "competitors":[
                        {"homeAway":"home","score":"0","team":{"displayName":"Home FC"}},
                        {"homeAway":"away","score":"0","team":{"displayName":"Away FC"}}
                    ]
                }]
            }]
        });
        let rows = scoreboard_rows(&payload, "soccer_england_premier_league");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].home_score, 0);
        assert_eq!(rows[0].away_score, 0);
        assert!(rows[0].completed);
    }

    #[test]
    fn active_match_score_and_unknown_completion_are_kept() {
        let payload = json!({
            "events":[{
                "id":"event-1",
                "date":"2026-12-04T20:00Z",
                "competitions":[{
                    "status":{"type":{"name":"STATUS_SECOND_HALF","completed":false}},
                    "competitors":[
                        {"homeAway":"home","score":"2","team":{"displayName":"Home FC"}},
                        {"homeAway":"away","score":"1","team":{"displayName":"Away FC"}}
                    ]
                }]
            }]
        });
        let rows = scoreboard_rows(&payload, "soccer_england_premier_league");
        assert_eq!(rows, vec![ScoreRow {
            sport_key: "soccer_england_premier_league".to_owned(),
            home: "Home FC".to_owned(),
            away: "Away FC".to_owned(),
            home_score: 2,
            away_score: 1,
            completed: false,
            commence_at: "2026-12-04T20:00Z".to_owned(),
        }]);
    }

    #[test]
    fn malformed_payloads_and_overflow_scores_are_discarded() {
        assert!(scoreboard_rows(&json!({"foo": []}), "key").is_empty());
        let payload = json!({
            "events":[{
                "date":"2026-12-04T20:00Z",
                "competitions":[{
                    "status":{"type":{"name":"STATUS_FINAL","completed":true}},
                    "competitors":[
                        {"homeAway":"home","score":"999999","team":{"displayName":"Home FC"}},
                        {"homeAway":"away","score":"1","team":{"displayName":"Away FC"}}
                    ]
                }]
            }]
        });
        assert!(scoreboard_rows(&payload, "key").is_empty());
    }
}
