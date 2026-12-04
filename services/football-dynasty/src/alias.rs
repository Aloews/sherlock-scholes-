use std::collections::HashSet;

use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use sherlock_core::{GameMode, RoomMember, build_round_plan};

use crate::{auth::Identity, errors::ApiError, state::AppState};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/v1/alias/round-plan",
            post(alias_round_plan).layer(DefaultBodyLimit::max(64 * 1024)),
        )
        .route(
            "/api/v1/alias/start",
            post(alias_start).layer(DefaultBodyLimit::max(16 * 1024)),
        )
        .route("/api/v1/alias/rounds/{round_id}/end", post(alias_end_round))
        .route(
            "/api/v1/alias/rounds/{round_id}/activate",
            post(alias_activate_round),
        )
        .route(
            "/api/v1/alias/cards/{round_card_id}/decision",
            post(alias_decide_card),
        )
        .route(
            "/api/v1/alias/rounds/{round_id}/pause",
            post(alias_pause_round),
        )
        .route(
            "/api/v1/alias/rounds/{round_id}/resume",
            post(alias_resume_round),
        )
}

async fn set_alias_database_context(
    tx: &mut Transaction<'_, Postgres>,
    telegram_id: i64,
) -> Result<(), ApiError> {
    crate::fd_query!("SET LOCAL ROLE fd_runtime")
        .execute(&mut **tx)
        .await?;
    let _: String =
        crate::fd_query_scalar!(String, "SELECT set_config('fd.telegram_id', $1, true)")
            .bind(telegram_id.to_string())
            .fetch_one(&mut **tx)
            .await?;
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct AliasRoundPlanRequest {
    room_id: Uuid,
}

#[derive(Debug, Serialize)]
struct AliasPlannedRound {
    round_number: u32,
    team_id: String,
    explainer_id: Option<i64>,
}

async fn load_alias_round_plan(
    tx: &mut Transaction<'_, Postgres>,
    room_id: Uuid,
    host_id: i64,
) -> Result<(i32, Vec<AliasPlannedRound>), ApiError> {
    let room = sqlx::query_as::<_, (String, Value)>(
        "SELECT mode, settings
           FROM public.rooms
          WHERE id = $1
            AND host_id = $2
            AND status = 'waiting'
          FOR UPDATE",
    )
    .bind(room_id)
    .bind(host_id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(ApiError::not_found)?;

    let roster_locked: bool = sqlx::query_scalar(
        "SELECT public.alias_lock_room_plan($1)",
    )
    .bind(room_id)
    .fetch_one(&mut **tx)
    .await?;
    if !roster_locked {
        return Err(ApiError::not_found());
    }

    let mode = match room.0.as_str() {
        "team" => GameMode::Teams,
        "1v1" => GameMode::OneVsOne,
        _ => return Err(ApiError::bad_request("invalid_alias_round_plan")),
    };
    let total_rounds = match room.1.get("total_rounds") {
        None => 3,
        Some(value) => value
            .as_u64()
            .and_then(|rounds| u32::try_from(rounds).ok())
            .ok_or_else(|| ApiError::bad_request("invalid_alias_round_plan"))?,
    };
    let round_seconds = room
        .1
        .get("round_seconds")
        .and_then(Value::as_i64)
        .unwrap_or(60);
    let round_seconds = i32::try_from(round_seconds)
        .ok()
        .filter(|seconds| (1..=600).contains(seconds))
        .ok_or_else(|| ApiError::bad_request("invalid_alias_round_plan"))?;

    let team_ids = sqlx::query_scalar::<_, Uuid>(
        "SELECT id
           FROM public.teams
          WHERE room_id = $1
          ORDER BY created_at ASC, id ASC",
    )
    .bind(room_id)
    .fetch_all(&mut **tx)
    .await?;
    let teams: Vec<String> = team_ids.iter().map(ToString::to_string).collect();
    let known_teams: HashSet<String> = teams.iter().cloned().collect();

    let roster = sqlx::query_as::<_, (i64, Option<Uuid>, DateTime<Utc>)>(
        "SELECT player_id,
                team_id,
                COALESCE(joined_at, 'epoch'::timestamptz)
           FROM public.room_players
          WHERE room_id = $1
          ORDER BY joined_at NULLS FIRST, player_id ASC",
    )
    .bind(room_id)
    .fetch_all(&mut **tx)
    .await?;
    let members: Vec<RoomMember> = roster
        .into_iter()
        .map(|(player_id, team_id, joined_at)| RoomMember {
            player_id,
            team_id: team_id.map(|id| id.to_string()),
            joined_at: joined_at.to_rfc3339(),
        })
        .collect();

    let host_is_member = members.iter().any(|member| member.player_id == host_id);
    let assigned_to_unknown_team = members.iter().any(|member| {
        member
            .team_id
            .as_ref()
            .is_some_and(|team| !known_teams.contains(team))
    });
    let one_vs_one_has_two_assigned_players = mode != GameMode::OneVsOne
        || (teams.len() == 2
            && members.len() == 2
            && members.iter().all(|member| {
                member
                    .team_id
                    .as_ref()
                    .is_some_and(|team| known_teams.contains(team))
            })
            && members
                .iter()
                .filter_map(|member| member.team_id.as_ref())
                .collect::<HashSet<_>>()
                .len()
                == 2);

    if !host_is_member || assigned_to_unknown_team || !one_vs_one_has_two_assigned_players {
        return Err(ApiError::bad_request("invalid_alias_round_plan"));
    }

    let plan = build_round_plan(mode, &teams, &members, host_id, total_rounds)
        .map_err(|_| ApiError::bad_request("invalid_alias_round_plan"))?;
    Ok((
        round_seconds,
        plan.into_iter()
            .map(|round| AliasPlannedRound {
                round_number: round.round_number,
                team_id: round.team_id,
                explainer_id: round.explainer_id,
            })
            .collect(),
    ))
}

async fn alias_round_plan(
    State(state): State<AppState>,
    Extension(identity): Extension<Identity>,
    Json(request): Json<AliasRoundPlanRequest>,
) -> Result<Json<Vec<AliasPlannedRound>>, ApiError> {
    let mut tx = state.db.begin().await?;
    set_alias_database_context(&mut tx, identity.telegram_id).await?;
    let (_, plan) = load_alias_round_plan(&mut tx, request.room_id, identity.telegram_id).await?;
    tx.commit().await?;
    Ok(Json(plan))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct AliasStartRequest {
    room_id: Uuid,
}

#[derive(Debug, Serialize)]
struct AliasStartResponse {
    first_round_id: Uuid,
    total_rounds: usize,
}

#[derive(Debug, FromRow)]
struct AliasStartedRound {
    id: Uuid,
    round_number: i32,
    team_id: Uuid,
    explainer_id: Option<i64>,
    status: String,
    time_seconds: i32,
    started_at: Option<DateTime<Utc>>,
    ended_at: Option<DateTime<Utc>>,
}

async fn alias_start(
    State(state): State<AppState>,
    Extension(identity): Extension<Identity>,
    Json(request): Json<AliasStartRequest>,
) -> Result<Json<AliasStartResponse>, ApiError> {
    let mut tx = state.db.begin().await?;
    set_alias_database_context(&mut tx, identity.telegram_id).await?;
    let room_status = sqlx::query_scalar::<_, String>(
        "SELECT status
           FROM public.rooms
          WHERE id = $1 AND host_id = $2
          FOR UPDATE",
    )
    .bind(request.room_id)
    .bind(identity.telegram_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)?;

    if room_status != "waiting" {
        return Err(ApiError::conflict("alias_game_already_started"));
    }

    let (round_seconds, plan) =
        load_alias_round_plan(&mut tx, request.room_id, identity.telegram_id).await?;
    let existing = sqlx::query_as::<_, AliasStartedRound>(
        "SELECT id, round_number, team_id, explainer_id, status, time_seconds,
                started_at, ended_at
           FROM public.rounds
          WHERE room_id = $1
          ORDER BY round_number ASC
          FOR UPDATE",
    )
    .bind(request.room_id)
    .fetch_all(&mut *tx)
    .await?;

    if existing.is_empty() {
        let mut insert_rows = Vec::with_capacity(plan.len());
        for round in &plan {
            let team_id = Uuid::parse_str(&round.team_id).map_err(|_| ApiError::internal())?;
            let round_number = i32::try_from(round.round_number)
                .map_err(|_| ApiError::bad_request("invalid_alias_round_plan"))?;
            insert_rows.push((round_number, team_id, round.explainer_id));
        }
        let mut query = sqlx::QueryBuilder::<Postgres>::new(
            "INSERT INTO public.rounds \
             (room_id, team_id, explainer_id, round_number, status, time_seconds) ",
        );
        query.push_values(insert_rows.iter(), |mut row, values| {
            row.push_bind(request.room_id)
                .push_bind(values.1)
                .push_bind(values.2)
                .push_bind(values.0)
                .push_bind("pending")
                .push_bind(round_seconds);
        });
        query.build().execute(&mut *tx).await?;
    }

    let rounds = sqlx::query_as::<_, AliasStartedRound>(
        "SELECT id, round_number, team_id, explainer_id, status, time_seconds,
                started_at, ended_at
           FROM public.rounds
          WHERE room_id = $1
          ORDER BY round_number ASC
          FOR UPDATE",
    )
    .bind(request.room_id)
    .fetch_all(&mut *tx)
    .await?;

    if rounds.len() != plan.len()
        || rounds.iter().zip(&plan).any(|(actual, expected)| {
            let expected_team = Uuid::parse_str(&expected.team_id).ok();
            actual.round_number != expected.round_number as i32
                || Some(actual.team_id) != expected_team
                || actual.explainer_id != expected.explainer_id
                || actual.status != "pending"
                || actual.time_seconds != round_seconds
                || actual.started_at.is_some()
                || actual.ended_at.is_some()
        })
    {
        return Err(ApiError::conflict("alias_rounds_already_started"));
    }

    let first_round_id = rounds
        .first()
        .map(|round| round.id)
        .ok_or_else(|| ApiError::bad_request("invalid_alias_round_plan"))?;
    let total_rounds = rounds.len();
    tx.commit().await?;

    Ok(Json(AliasStartResponse {
        first_round_id,
        total_rounds,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct AliasRoundActivationRequest {}

#[derive(Debug, Serialize)]
struct AliasRoundActivationResponse {
    outcome: String,
    card_count: usize,
}

#[derive(Debug, FromRow)]
struct AliasRoundActivation {
    room_id: Uuid,
    round_number: i32,
    round_status: String,
    room_status: String,
    current_round_id: Option<Uuid>,
    mode: String,
    settings: Value,
}

async fn alias_activate_round(
    State(state): State<AppState>,
    Extension(identity): Extension<Identity>,
    Path(round_id): Path<Uuid>,
    headers: HeaderMap,
    Json(_request): Json<AliasRoundActivationRequest>,
) -> Result<Json<AliasRoundActivationResponse>, ApiError> {
    let init_data = headers
        .get("x-tg-init-data")
        .and_then(|value| value.to_str().ok())
        .ok_or_else(ApiError::unauthorized)?;

    let mut tx = state.db.begin().await?;
    set_alias_database_context(&mut tx, identity.telegram_id).await?;
    let round = sqlx::query_as::<_, AliasRoundActivation>(
        "SELECT r.room_id,
                r.round_number,
                r.status AS round_status,
                ro.status AS room_status,
                ro.current_round_id,
                ro.mode,
                ro.settings
           FROM public.rounds AS r
           JOIN public.rooms AS ro ON ro.id = r.room_id
          WHERE r.id = $1
          FOR UPDATE OF ro, r",
    )
    .bind(round_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)?;

    let member = sqlx::query_scalar::<_, i64>(
        "SELECT player_id
           FROM public.room_players
          WHERE room_id = $1 AND player_id = $2
          FOR KEY SHARE",
    )
    .bind(round.room_id)
    .bind(identity.telegram_id)
    .fetch_optional(&mut *tx)
    .await?;
    if member.is_none() {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "room_membership_required",
        ));
    }

    let recovering_active_without_cards = if round.round_status == "active" {
        if round.current_round_id != Some(round_id) {
            return Err(ApiError::conflict("alias_round_not_current"));
        }
        let existing_card_count: i64 =
            sqlx::query_scalar("SELECT count(*) FROM public.round_cards WHERE round_id = $1")
                .bind(round_id)
                .fetch_one(&mut *tx)
                .await?;
        if existing_card_count > 0 {
            tx.commit().await?;
            return Ok(Json(AliasRoundActivationResponse {
                outcome: "already_active".into(),
                card_count: usize::try_from(existing_card_count).unwrap_or(0),
            }));
        }
        true
    } else {
        false
    };
    if round.round_status != "pending" && !recovering_active_without_cards {
        return Err(ApiError::conflict("alias_round_not_pending"));
    }

    let is_recovering_claim =
        round.room_status == "playing" && round.current_round_id == Some(round_id);
    if !is_recovering_claim {
        match (round.room_status.as_str(), round.current_round_id) {
            ("waiting", None) if round.round_number == 1 => {}
            ("playing", Some(previous_round_id)) => {
                let previous = sqlx::query_as::<_, (i32, String)>(
                    "SELECT round_number, status
                       FROM public.rounds
                      WHERE id = $1 AND room_id = $2
                      FOR UPDATE",
                )
                .bind(previous_round_id)
                .bind(round.room_id)
                .fetch_optional(&mut *tx)
                .await?;
                let Some((previous_number, previous_status)) = previous else {
                    return Err(ApiError::conflict("alias_previous_round_missing"));
                };
                if previous_status != "completed"
                    || previous_number.checked_add(1) != Some(round.round_number)
                {
                    return Err(ApiError::conflict("alias_round_sequence_invalid"));
                }
            }
            _ => return Err(ApiError::conflict("alias_round_sequence_invalid")),
        }
    }

    let card_count = if round.mode == "1v1" {
        100_i64
    } else {
        round
            .settings
            .get("cards_per_round")
            .and_then(Value::as_i64)
            .unwrap_or(5)
    };
    let card_count = i32::try_from(card_count)
        .ok()
        .filter(|count| (1..=100).contains(count))
        .ok_or_else(|| ApiError::bad_request("invalid_alias_card_count"))?;

    let filter = match round.settings.get("deck") {
        Some(value) if value.is_object() => value.clone(),
        _ => {
            let mut filter = serde_json::Map::new();
            if let Some(categories) = round.settings.get("categories") {
                filter.insert("categories".into(), categories.clone());
            }
            Value::Object(filter)
        }
    };
    let card_ids =
        sqlx::query_scalar::<_, Uuid>("SELECT id FROM public.pick_random_cards($1, $2, $3)")
            .bind(filter)
            .bind(card_count)
            .bind(init_data)
            .fetch_all(&mut *tx)
            .await?;
    if card_ids.is_empty() {
        return Err(ApiError::bad_request("no_cards_for_room_deck"));
    }

    // Pending rounds may contain leftovers from the former multi-request
    // activation path. Replace those rows before the atomic deal.
    sqlx::query("DELETE FROM public.round_cards WHERE round_id = $1")
        .bind(round_id)
        .execute(&mut *tx)
        .await?;

    let mut insert = sqlx::QueryBuilder::<Postgres>::new(
        "INSERT INTO public.round_cards (round_id, card_id, card_order, status) ",
    );
    insert.push_values(card_ids.iter().enumerate(), |mut row, (index, card_id)| {
        row.push_bind(round_id)
            .push_bind(*card_id)
            .push_bind((index + 1) as i32)
            .push_bind("pending");
    });
    insert.build().execute(&mut *tx).await?;

    sqlx::query(
        "UPDATE public.rooms
            SET status = 'playing',
                current_round_id = $2,
                started_at = COALESCE(started_at, now())
          WHERE id = $1",
    )
    .bind(round.room_id)
    .bind(round_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE public.rounds
            SET status = 'active', started_at = COALESCE(started_at, now())
          WHERE id = $1 AND status IN ('pending', 'active')",
    )
    .bind(round_id)
    .execute(&mut *tx)
    .await?;

    let dealt_count = card_ids.len();
    tx.commit().await?;
    Ok(Json(AliasRoundActivationResponse {
        outcome: "activated".into(),
        card_count: dealt_count,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct AliasCardDecisionRequest {
    status: String,
}

#[derive(Debug, Serialize)]
struct AliasCardDecisionResponse {
    outcome: String,
    status: String,
}

#[derive(Debug, FromRow)]
struct AliasCardDecision {
    room_id: Uuid,
    round_id: Uuid,
    room_status: String,
    current_round_id: Option<Uuid>,
    round_status: String,
    explainer_id: Option<i64>,
    card_status: String,
    decided_at: Option<DateTime<Utc>>,
}

async fn alias_decide_card(
    State(state): State<AppState>,
    Extension(identity): Extension<Identity>,
    Path(round_card_id): Path<Uuid>,
    Json(request): Json<AliasCardDecisionRequest>,
) -> Result<Json<AliasCardDecisionResponse>, ApiError> {
    let requested_status = match request.status.as_str() {
        "correct" | "skipped" => request.status,
        _ => return Err(ApiError::bad_request("invalid_alias_card_decision")),
    };

    let mut tx = state.db.begin().await?;
    set_alias_database_context(&mut tx, identity.telegram_id).await?;
    let card = sqlx::query_as::<_, AliasCardDecision>(
        "SELECT ro.id AS room_id,
                r.id AS round_id,
                ro.status AS room_status,
                ro.current_round_id,
                r.status AS round_status,
                r.explainer_id,
                rc.status AS card_status,
                rc.decided_at
           FROM public.round_cards AS rc
           JOIN public.rounds AS r ON r.id = rc.round_id
           JOIN public.rooms AS ro ON ro.id = r.room_id
          WHERE rc.id = $1
          FOR UPDATE OF ro, r, rc",
    )
    .bind(round_card_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)?;

    let member = sqlx::query_scalar::<_, i64>(
        "SELECT player_id
           FROM public.room_players
          WHERE room_id = $1 AND player_id = $2
          FOR KEY SHARE",
    )
    .bind(card.room_id)
    .bind(identity.telegram_id)
    .fetch_optional(&mut *tx)
    .await?;
    if member.is_none() {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "room_membership_required",
        ));
    }
    if card.explainer_id != Some(identity.telegram_id) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "alias_explainer_required",
        ));
    }
    if card.room_status != "playing"
        || card.current_round_id != Some(card.round_id)
        || card.round_status != "active"
    {
        return Err(ApiError::conflict("alias_round_not_active"));
    }

    if card.card_status == requested_status {
        if card.decided_at.is_none() {
            sqlx::query(
                "UPDATE public.round_cards
                    SET decided_at = now()
                  WHERE id = $1 AND decided_at IS NULL",
            )
            .bind(round_card_id)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        return Ok(Json(AliasCardDecisionResponse {
            outcome: "already_decided".into(),
            status: requested_status,
        }));
    }
    if card.card_status != "pending" {
        return Err(ApiError::conflict("alias_card_already_decided"));
    }

    sqlx::query(
        "UPDATE public.round_cards
            SET status = $2, decided_at = now()
          WHERE id = $1 AND status = 'pending'",
    )
    .bind(round_card_id)
    .bind(&requested_status)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    Ok(Json(AliasCardDecisionResponse {
        outcome: "decided".into(),
        status: requested_status,
    }))
}

#[derive(Debug, Serialize)]
struct AliasRoundEndResponse {
    outcome: String,
    next_round_id: Option<Uuid>,
}

#[derive(Debug, FromRow)]
struct AliasRoundClaim {
    room_id: Uuid,
    team_id: Uuid,
    round_number: i32,
}

#[derive(Debug, Serialize, FromRow)]
struct AliasRoundPauseState {
    paused_at: Option<DateTime<Utc>>,
    paused_ms: i32,
}

#[derive(Debug, FromRow)]
struct AliasRoundPauseContext {
    explainer_id: Option<i64>,
    round_status: String,
    paused_at: Option<DateTime<Utc>>,
    paused_ms: i32,
    room_status: String,
    current_round_id: Option<Uuid>,
}

async fn alias_end_round(
    State(state): State<AppState>,
    Extension(identity): Extension<Identity>,
    Path(round_id): Path<Uuid>,
) -> Result<Json<AliasRoundEndResponse>, ApiError> {
    let mut tx = state.db.begin().await?;
    set_alias_database_context(&mut tx, identity.telegram_id).await?;
    let (round_status, room_status, current_round_id) =
        sqlx::query_as::<_, (String, String, Option<Uuid>)>(
            "SELECT r.status, ro.status, ro.current_round_id
               FROM public.rounds AS r
               JOIN public.rooms AS ro ON ro.id = r.room_id
              WHERE r.id = $1
              FOR UPDATE OF ro, r",
        )
        .bind(round_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(ApiError::not_found)?;

    let member_id: Option<i64> = sqlx::query_scalar(
        "SELECT rp.player_id
           FROM public.room_players AS rp
          WHERE rp.room_id = (
                SELECT room_id FROM public.rounds WHERE id = $1
          ) AND rp.player_id = $2
          FOR KEY SHARE",
    )
    .bind(round_id)
    .bind(identity.telegram_id)
    .fetch_optional(&mut *tx)
    .await?;
    if member_id.is_none() {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "room_membership_required",
        ));
    }

    if round_status == "completed" {
        tx.commit().await?;
        return Ok(Json(AliasRoundEndResponse {
            outcome: "already_ended".into(),
            next_round_id: None,
        }));
    }
    if round_status != "active" || room_status != "playing" || current_round_id != Some(round_id) {
        return Err(ApiError::conflict("alias_round_not_current"));
    }

    let claimed = sqlx::query_as::<_, AliasRoundClaim>(
        "UPDATE public.rounds
            SET status = 'completed', ended_at = now()
          WHERE id = $1 AND status = 'active'
        RETURNING room_id, team_id, round_number",
    )
    .bind(round_id)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(claimed) = claimed else {
        tx.commit().await?;
        return Ok(Json(AliasRoundEndResponse {
            outcome: "already_ended".into(),
            next_round_id: None,
        }));
    };

    let correct_cards: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM public.round_cards WHERE round_id = $1 AND status = 'correct'",
    )
    .bind(round_id)
    .fetch_one(&mut *tx)
    .await?;
    let points = i32::try_from(correct_cards).map_err(|_| ApiError::internal())?;

    sqlx::query(
        "INSERT INTO public.scores (room_id, team_id, round_id, points)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (team_id, round_id) DO UPDATE SET points = EXCLUDED.points",
    )
    .bind(claimed.room_id)
    .bind(claimed.team_id)
    .bind(round_id)
    .bind(points)
    .execute(&mut *tx)
    .await?;

    let next_round_id = match claimed.round_number.checked_add(1) {
        Some(next_number) => {
            sqlx::query_scalar::<_, Uuid>(
                "SELECT id FROM public.rounds
                  WHERE room_id = $1 AND round_number = $2 AND status = 'pending'
                  LIMIT 1",
            )
            .bind(claimed.room_id)
            .bind(next_number)
            .fetch_optional(&mut *tx)
            .await?
        }
        None => None,
    };

    let outcome = if next_round_id.is_some() {
        "next_round"
    } else {
        sqlx::query(
            "UPDATE public.rooms
                SET status = 'finished', ended_at = now()
              WHERE id = $1 AND status <> 'finished'",
        )
        .bind(claimed.room_id)
        .execute(&mut *tx)
        .await?;
        "game_end"
    };

    tx.commit().await?;
    Ok(Json(AliasRoundEndResponse {
        outcome: outcome.into(),
        next_round_id,
    }))
}

async fn alias_pause_round(
    State(state): State<AppState>,
    Extension(identity): Extension<Identity>,
    Path(round_id): Path<Uuid>,
) -> Result<Json<AliasRoundPauseState>, ApiError> {
    let mut tx = state.db.begin().await?;
    set_alias_database_context(&mut tx, identity.telegram_id).await?;

    let round = sqlx::query_as::<_, AliasRoundPauseContext>(
        "SELECT r.explainer_id,
                r.status AS round_status,
                r.paused_at,
                r.paused_ms,
                ro.status AS room_status,
                ro.current_round_id
           FROM public.rounds AS r
           JOIN public.rooms AS ro ON ro.id = r.room_id
          WHERE r.id = $1
          FOR UPDATE OF ro, r",
    )
    .bind(round_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)?;

    if round.explainer_id != Some(identity.telegram_id) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "only_explainer_may_pause",
        ));
    }

    let max_pause_ms = i32::try_from(sherlock_core::MAX_ROUND_PAUSE_MS).unwrap_or(i32::MAX);
    let updated = if round.round_status == "active"
        && round.room_status == "playing"
        && round.current_round_id == Some(round_id)
        && round.paused_at.is_none()
        && round.paused_ms < max_pause_ms
    {
        sqlx::query_as::<_, AliasRoundPauseState>(
            "UPDATE public.rounds
                SET paused_at = now()
              WHERE id = $1 AND explainer_id = $2 AND status = 'active'
                AND paused_at IS NULL AND paused_ms < $3
            RETURNING paused_at, paused_ms",
        )
        .bind(round_id)
        .bind(identity.telegram_id)
        .bind(max_pause_ms)
        .fetch_optional(&mut *tx)
        .await?
    } else {
        None
    };

    let current = updated.unwrap_or(AliasRoundPauseState {
        paused_at: round.paused_at,
        paused_ms: round.paused_ms,
    });
    tx.commit().await?;
    Ok(Json(current))
}

async fn alias_resume_round(
    State(state): State<AppState>,
    Extension(identity): Extension<Identity>,
    Path(round_id): Path<Uuid>,
) -> Result<Json<AliasRoundPauseState>, ApiError> {
    let mut tx = state.db.begin().await?;
    set_alias_database_context(&mut tx, identity.telegram_id).await?;

    let round = sqlx::query_as::<_, AliasRoundPauseContext>(
        "SELECT r.explainer_id,
                r.status AS round_status,
                r.paused_at,
                r.paused_ms,
                ro.status AS room_status,
                ro.current_round_id
           FROM public.rounds AS r
           JOIN public.rooms AS ro ON ro.id = r.room_id
          WHERE r.id = $1
          FOR UPDATE OF ro, r",
    )
    .bind(round_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)?;

    if round.explainer_id != Some(identity.telegram_id) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "only_explainer_may_resume",
        ));
    }

    let max_pause_ms = i32::try_from(sherlock_core::MAX_ROUND_PAUSE_MS).unwrap_or(i32::MAX);
    let updated = if round.round_status == "active"
        && round.room_status == "playing"
        && round.current_round_id == Some(round_id)
        && round.paused_at.is_some()
    {
        sqlx::query_as::<_, AliasRoundPauseState>(
            "UPDATE public.rounds
                SET paused_ms = LEAST(
                        $2,
                        paused_ms + (extract(epoch from (now() - paused_at)) * 1000)::integer
                    ),
                    paused_at = NULL
              WHERE id = $1 AND explainer_id = $3
                AND status = 'active' AND paused_at IS NOT NULL
            RETURNING paused_at, paused_ms",
        )
        .bind(round_id)
        .bind(max_pause_ms)
        .bind(identity.telegram_id)
        .fetch_optional(&mut *tx)
        .await?
    } else {
        None
    };

    let current = updated.unwrap_or(AliasRoundPauseState {
        paused_at: round.paused_at,
        paused_ms: round.paused_ms,
    });
    tx.commit().await?;
    Ok(Json(current))
}
