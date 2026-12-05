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
            "/api/v1/alias/rooms",
            post(alias_create_room).layer(DefaultBodyLimit::max(64 * 1024)),
        )
        .route(
            "/api/v1/alias/rooms/join",
            post(alias_join_room).layer(DefaultBodyLimit::max(16 * 1024)),
        )
        .route(
            "/api/v1/alias/rooms/{room_id}/leave",
            post(alias_leave_room),
        )
        .route(
            "/api/v1/alias/rooms/{room_id}/deck-filter",
            post(alias_set_room_deck_filter).layer(DefaultBodyLimit::max(64 * 1024)),
        )
        .route(
            "/api/v1/alias/rooms/{room_id}/reconcile-finished",
            post(alias_reconcile_finished_room),
        )
        .route(
            "/api/v1/alias/room-players/{room_player_id}/team",
            post(alias_assign_room_team),
        )
        .route(
            "/api/v1/alias/invites/pending",
            post(alias_pending_invites),
        )
        .route(
            "/api/v1/alias/rooms/{room_id}/invites",
            post(alias_invite_room_player),
        )
        .route(
            "/api/v1/alias/rooms/{room_id}/invites/decline",
            post(alias_decline_room_invite),
        )
        .route(
            "/api/v1/alias/rooms/{room_id}/club-fans",
            post(alias_club_fans_to_invite),
        )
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
struct AliasCreateRoomRequest {
    mode: String,
    #[serde(default)]
    settings: Value,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct AliasJoinRoomRequest {
    code: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct AliasAssignRoomTeamRequest {
    team_id: Uuid,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct AliasSetRoomDeckFilterRequest {
    filter: Value,
}

fn map_alias_lobby_error(error: sqlx::Error) -> ApiError {
    let code = error
        .as_database_error()
        .map(|database_error| database_error.message().to_owned());
    match code.as_deref() {
        Some("TELEGRAM_AUTH_REQUIRED") => ApiError::unauthorized(),
        Some("ROOM_NOT_WAITING" | "ROOM_NOT_FOUND" | "ROOM_MEMBER_NOT_FOUND") => {
            ApiError::new(StatusCode::NOT_FOUND, "ROOM_NOT_FOUND_OR_STARTED")
        }
        Some("ROOM_FULL_1V1") => ApiError::conflict("ROOM_FULL_1V1"),
        Some("ROOM_ALREADY_STARTED") => ApiError::conflict("room_already_started"),
        Some("ONLY_HOST_MAY_SET_DECK") => {
            ApiError::new(StatusCode::FORBIDDEN, "only_host_may_set_deck")
        }
        Some("INVALID_ROOM_MODE") => ApiError::bad_request("invalid_room_mode"),
        Some("INVALID_ROOM_CODE") => ApiError::bad_request("invalid_room_code"),
        Some("INVALID_ROOM_TEAM") => ApiError::bad_request("invalid_room_team"),
        Some("TELEGRAM_PLAYER_NOT_FOUND") => {
            ApiError::new(StatusCode::CONFLICT, "telegram_player_not_found")
        }
        _ => ApiError::from(error),
    }
}

async fn alias_create_room(
    State(state): State<AppState>,
    Extension(identity): Extension<Identity>,
    Json(request): Json<AliasCreateRoomRequest>,
) -> Result<Json<Value>, ApiError> {
    if request.mode != "team" && request.mode != "1v1" {
        return Err(ApiError::bad_request("invalid_room_mode"));
    }
    if !request.settings.is_object() {
        return Err(ApiError::bad_request("invalid_room_settings"));
    }

    let mut tx = state.db.begin().await?;
    set_alias_database_context(&mut tx, identity.telegram_id).await?;
    let room = sqlx::query_scalar::<_, Value>("SELECT public.alias_create_room($1, $2)")
        .bind(&request.mode)
        .bind(request.settings)
        .fetch_one(&mut *tx)
        .await
        .map_err(map_alias_lobby_error)?;
    tx.commit().await?;
    Ok(Json(room))
}

async fn alias_join_room(
    State(state): State<AppState>,
    Extension(identity): Extension<Identity>,
    Json(request): Json<AliasJoinRoomRequest>,
) -> Result<Json<Value>, ApiError> {
    let code = request.code.trim().to_ascii_uppercase();
    if code.len() != 6
        || !code
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit())
    {
        return Err(ApiError::bad_request("invalid_room_code"));
    }

    let mut tx = state.db.begin().await?;
    set_alias_database_context(&mut tx, identity.telegram_id).await?;
    let room = sqlx::query_scalar::<_, Value>("SELECT public.alias_join_room($1)")
        .bind(code)
        .fetch_one(&mut *tx)
        .await
        .map_err(map_alias_lobby_error)?;
    tx.commit().await?;
    Ok(Json(room))
}

async fn alias_leave_room(
    State(state): State<AppState>,
    Extension(identity): Extension<Identity>,
    Path(room_id): Path<Uuid>,
) -> Result<Json<bool>, ApiError> {
    let mut tx = state.db.begin().await?;
    set_alias_database_context(&mut tx, identity.telegram_id).await?;
    let left = sqlx::query_scalar::<_, bool>("SELECT public.alias_leave_room($1)")
        .bind(room_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(map_alias_lobby_error)?;
    tx.commit().await?;
    Ok(Json(left))
}

async fn alias_assign_room_team(
    State(state): State<AppState>,
    Extension(identity): Extension<Identity>,
    Path(room_player_id): Path<Uuid>,
    Json(request): Json<AliasAssignRoomTeamRequest>,
) -> Result<Json<bool>, ApiError> {
    let mut tx = state.db.begin().await?;
    set_alias_database_context(&mut tx, identity.telegram_id).await?;
    let assigned = sqlx::query_scalar::<_, bool>("SELECT public.alias_assign_room_team($1, $2)")
        .bind(room_player_id)
        .bind(request.team_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(map_alias_lobby_error)?;
    tx.commit().await?;
    Ok(Json(assigned))
}

async fn alias_set_room_deck_filter(
    State(state): State<AppState>,
    Extension(identity): Extension<Identity>,
    Path(room_id): Path<Uuid>,
    Json(request): Json<AliasSetRoomDeckFilterRequest>,
) -> Result<Json<Value>, ApiError> {
    if !request.filter.is_object() {
        return Err(ApiError::bad_request("invalid_room_deck_filter"));
    }
    let mut tx = state.db.begin().await?;
    set_alias_database_context(&mut tx, identity.telegram_id).await?;
    let settings =
        sqlx::query_scalar::<_, Value>("SELECT public.alias_set_room_deck_filter($1, $2)")
            .bind(room_id)
            .bind(request.filter)
            .fetch_one(&mut *tx)
            .await
            .map_err(map_alias_lobby_error)?;
    tx.commit().await?;
    Ok(Json(settings))
}

async fn alias_reconcile_finished_room(
    State(state): State<AppState>,
    Extension(identity): Extension<Identity>,
    Path(room_id): Path<Uuid>,
) -> Result<Json<bool>, ApiError> {
    let mut tx = state.db.begin().await?;
    set_alias_database_context(&mut tx, identity.telegram_id).await?;

    let status: String = sqlx::query_scalar(
        "SELECT status
           FROM public.rooms
          WHERE id = $1
          FOR UPDATE",
    )
    .bind(room_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)?;

    let member_locked: bool = sqlx::query_scalar("SELECT public.alias_lock_room_member($1)")
        .bind(room_id)
        .fetch_one(&mut *tx)
        .await?;
    if !member_locked {
        return Err(ApiError::not_found());
    }

    if status == "finished" {
        tx.commit().await?;
        return Ok(Json(true));
    }
    if status != "playing" {
        return Err(ApiError::conflict("alias_room_not_playing"));
    }

    let (round_count, unfinished_count): (i64, i64) = sqlx::query_as(
        "SELECT count(*),
                count(*) FILTER (WHERE status <> 'completed')
           FROM public.rounds
          WHERE room_id = $1",
    )
    .bind(room_id)
    .fetch_one(&mut *tx)
    .await?;

    if round_count == 0 || unfinished_count > 0 {
        return Err(ApiError::conflict("alias_rounds_not_complete"));
    }

    sqlx::query(
        "UPDATE public.rooms
            SET status = 'finished',
                ended_at = COALESCE(ended_at, now())
          WHERE id = $1
            AND status = 'playing'",
    )
    .bind(room_id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(true))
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

    let roster_locked: bool = sqlx::query_scalar("SELECT public.alias_lock_room_plan($1)")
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

    let member_locked: bool = sqlx::query_scalar("SELECT public.alias_lock_room_member($1)")
        .bind(round.room_id)
        .fetch_one(&mut *tx)
        .await?;
    if !member_locked {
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

    let member_locked: bool = sqlx::query_scalar("SELECT public.alias_lock_room_member($1)")
        .bind(card.room_id)
        .fetch_one(&mut *tx)
        .await?;
    if !member_locked {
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
    room_id: Uuid,
    explainer_id: Option<i64>,
    round_status: String,
    paused_at: Option<DateTime<Utc>>,
    paused_ms: i32,
    room_status: String,
    current_round_id: Option<Uuid>,
}

const ALIAS_NON_EXPLAINER_END_GRACE_MS: i64 = 4_000;

async fn alias_end_round(
    State(state): State<AppState>,
    Extension(identity): Extension<Identity>,
    Path(round_id): Path<Uuid>,
) -> Result<Json<AliasRoundEndResponse>, ApiError> {
    let mut tx = state.db.begin().await?;
    set_alias_database_context(&mut tx, identity.telegram_id).await?;
    let max_pause_ms = i32::try_from(sherlock_core::MAX_ROUND_PAUSE_MS).unwrap_or(i32::MAX);
    let (
        room_id,
        round_status,
        room_status,
        current_round_id,
        explainer_id,
        fallback_deadline_elapsed,
    ) = sqlx::query_as::<_, (Uuid, String, String, Option<Uuid>, Option<i64>, bool)>(
        "SELECT r.room_id,
                r.status,
                ro.status,
                ro.current_round_id,
                r.explainer_id,
                CASE
                  WHEN r.started_at IS NULL THEN false
                  ELSE statement_timestamp() >=
                    r.started_at
                    + make_interval(secs => r.time_seconds::double precision)
                    + LEAST(GREATEST(r.paused_ms, 0), $2)::double precision
                      * interval '1 millisecond'
                    + CASE
                        WHEN r.paused_at IS NULL THEN interval '0 seconds'
                        ELSE LEAST(
                          GREATEST(statement_timestamp() - r.paused_at, interval '0 seconds'),
                          GREATEST($2 - LEAST(GREATEST(r.paused_ms, 0), $2), 0)::double precision
                            * interval '1 millisecond'
                        )
                      END
                    + ($3::double precision * interval '1 millisecond')
                END AS fallback_deadline_elapsed
           FROM public.rounds AS r
           JOIN public.rooms AS ro ON ro.id = r.room_id
          WHERE r.id = $1
          FOR UPDATE OF ro, r",
    )
    .bind(round_id)
    .bind(max_pause_ms)
    .bind(ALIAS_NON_EXPLAINER_END_GRACE_MS)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)?;

    let member_locked: bool = sqlx::query_scalar("SELECT public.alias_lock_room_member($1)")
        .bind(room_id)
        .fetch_one(&mut *tx)
        .await?;
    if !member_locked {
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
    // The explainer may finish the round early (for example after all cards
    // are decided). Other room members are only the recovery runner: they may
    // claim the round after its server-calculated deadline and the same
    // four-second minimum grace used by the browser watchdog.
    if explainer_id != Some(identity.telegram_id) && !fallback_deadline_elapsed {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "only_explainer_may_end_before_deadline",
        ));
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
        "SELECT r.room_id,
                r.explainer_id,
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

    let member_locked: bool = sqlx::query_scalar("SELECT public.alias_lock_room_member($1)")
        .bind(round.room_id)
        .fetch_one(&mut *tx)
        .await?;
    if !member_locked {
        return Err(ApiError::not_found());
    }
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
        "SELECT r.room_id,
                r.explainer_id,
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

    let member_locked: bool = sqlx::query_scalar("SELECT public.alias_lock_room_member($1)")
        .bind(round.room_id)
        .fetch_one(&mut *tx)
        .await?;
    if !member_locked {
        return Err(ApiError::not_found());
    }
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

fn raw_alias_init_data(headers: &HeaderMap) -> Result<&str, ApiError> {
    headers
        .get("x-tg-init-data")
        .and_then(|value| value.to_str().ok())
        .filter(|value| !value.is_empty() && value.len() <= 8192)
        .ok_or_else(ApiError::unauthorized)
}

#[derive(Debug, Serialize, FromRow)]
struct AliasPendingInvite {
    room_id: Uuid,
    code: String,
    from_id: i64,
    first_name: String,
    last_name: Option<String>,
    avatar_url: Option<String>,
    players: i32,
    created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct AliasInviteRoomRequest {
    to_id: i64,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct AliasClubFansRequest {
    #[serde(default)]
    limit: Option<i32>,
}

#[derive(Debug, Serialize, FromRow)]
struct AliasClubFan {
    club_key: String,
    club: String,
    player_id: i64,
    first_name: String,
    last_name: Option<String>,
    avatar_url: Option<String>,
}

async fn alias_pending_invites(
    State(state): State<AppState>,
    Extension(identity): Extension<Identity>,
    headers: HeaderMap,
) -> Result<Json<Vec<AliasPendingInvite>>, ApiError> {
    let init_data = raw_alias_init_data(&headers)?;
    let mut tx = state.db.begin().await?;
    set_alias_database_context(&mut tx, identity.telegram_id).await?;
    let invites = sqlx::query_as::<_, AliasPendingInvite>(
        "SELECT room_id, code, from_id, first_name, last_name, avatar_url, players, created_at
           FROM public.pending_room_invites($1)",
    )
    .bind(init_data)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(invites))
}

async fn alias_invite_room_player(
    State(state): State<AppState>,
    Extension(identity): Extension<Identity>,
    headers: HeaderMap,
    Path(room_id): Path<Uuid>,
    Json(request): Json<AliasInviteRoomRequest>,
) -> Result<Json<bool>, ApiError> {
    if request.to_id <= 0 {
        return Err(ApiError::bad_request("invalid_invitee"));
    }
    let init_data = raw_alias_init_data(&headers)?;
    let mut tx = state.db.begin().await?;
    set_alias_database_context(&mut tx, identity.telegram_id).await?;
    let invited = sqlx::query_scalar::<_, bool>(
        "SELECT public.invite_to_room($1, $2, $3)",
    )
    .bind(init_data)
    .bind(room_id)
    .bind(request.to_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(invited))
}

async fn alias_decline_room_invite(
    State(state): State<AppState>,
    Extension(identity): Extension<Identity>,
    headers: HeaderMap,
    Path(room_id): Path<Uuid>,
) -> Result<Json<bool>, ApiError> {
    let init_data = raw_alias_init_data(&headers)?;
    let mut tx = state.db.begin().await?;
    set_alias_database_context(&mut tx, identity.telegram_id).await?;
    let declined = sqlx::query_scalar::<_, bool>(
        "SELECT public.decline_room_invite($1, $2)",
    )
    .bind(init_data)
    .bind(room_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(declined))
}

async fn alias_club_fans_to_invite(
    State(state): State<AppState>,
    Extension(identity): Extension<Identity>,
    headers: HeaderMap,
    Path(room_id): Path<Uuid>,
    Json(request): Json<AliasClubFansRequest>,
) -> Result<Json<Vec<AliasClubFan>>, ApiError> {
    let init_data = raw_alias_init_data(&headers)?;
    let limit = request.limit.unwrap_or(20).clamp(1, 50);
    let mut tx = state.db.begin().await?;
    set_alias_database_context(&mut tx, identity.telegram_id).await?;
    let fans = sqlx::query_as::<_, AliasClubFan>(
        "SELECT club_key, club, player_id, first_name, last_name, avatar_url
           FROM public.club_fans_to_invite($1, $2, $3)",
    )
    .bind(init_data)
    .bind(room_id)
    .bind(limit)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(fans))
}
