use std::sync::Arc;

use async_trait::async_trait;
use axum::{
    body::Body,
    http::{Request, StatusCode, header},
};
use football_dynasty::{
    auth::{IdentityVerifier, PostgresIdentityVerifier, VerifyError},
    http,
    state::AppState,
};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use sqlx::{PgPool, postgres::PgPoolOptions};
use tower::ServiceExt;
use uuid::Uuid;

struct FixedVerifier(i64);

#[async_trait]
impl IdentityVerifier for FixedVerifier {
    async fn verify(&self, init_data: &str) -> Result<i64, VerifyError> {
        if matches!(
            init_data,
            "valid-test-init-data" | "valid-test-other-data" | "valid-test-nonmember-data"
        ) {
            Ok(self.0)
        } else {
            Err(VerifyError::Invalid)
        }
    }
}

async fn call_at(
    app: axum::Router,
    uri: &str,
    body: Value,
    init_data: Option<&str>,
) -> (StatusCode, Value) {
    let mut request = Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(value) = init_data {
        request = request.header("x-tg-init-data", value);
    }
    let response = app
        .oneshot(request.body(Body::from(body.to_string())).expect("request"))
        .await
        .expect("response");
    let status = response.status();
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("body")
        .to_bytes();
    let value = serde_json::from_slice(&bytes)
        .unwrap_or_else(|_| json!({"body": String::from_utf8_lossy(&bytes).to_string()}));
    (status, value)
}

fn database_app(identity: i64) -> (axum::Router, PgPool) {
    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL for ignored PostgreSQL tests");
    let db = PgPoolOptions::new()
        .max_connections(2)
        .connect_lazy(&url)
        .expect("database URL");
    let state = AppState {
        db: db.clone(),
        verifier: Arc::new(FixedVerifier(identity)),
    };
    (
        http::router(state, "http://localhost:5173".parse().expect("origin")),
        db,
    )
}

fn database_app_with_postgres_identity_verifier() -> (axum::Router, PgPool) {
    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL for ignored PostgreSQL tests");
    let db = PgPoolOptions::new()
        .max_connections(2)
        .connect_lazy(&url)
        .expect("database URL");
    let state = AppState {
        verifier: Arc::new(PostgresIdentityVerifier::new(db.clone())),
        db: db.clone(),
    };
    (
        http::router(state, "http://localhost:5173".parse().expect("origin")),
        db,
    )
}

#[tokio::test]
#[ignore = "requires the isolated alias lifecycle PostgreSQL fixture"]
async fn rust_middleware_uses_the_database_telegram_identity_verifier() {
    // The isolated fixture substitutes a deterministic verifier function for
    // Supabase's production initData validator. This still exercises the same
    // PostgresIdentityVerifier transaction, fd_runtime role switch and
    // middleware path instead of the FixedVerifier used by handler tests.
    let (app, db) = database_app_with_postgres_identity_verifier();

    let (created_status, created) = call_at(
        app.clone(),
        "/api/v1/alias/rooms",
        json!({"mode":"team","settings":{"total_rounds":1,"cards_per_round":5}}),
        Some("valid-explainer"),
    )
    .await;
    assert_eq!(created_status, StatusCode::OK, "{created}");
    let room_id = Uuid::parse_str(created["id"].as_str().expect("room id")).expect("UUID");
    let host_id: i64 = sqlx::query_scalar("SELECT host_id FROM public.rooms WHERE id = $1")
        .bind(room_id)
        .fetch_one(&db)
        .await
        .expect("room created using verified identity");
    assert_eq!(host_id, 7);

    let (invalid_status, _) = call_at(
        app,
        "/api/v1/alias/rooms",
        json!({"mode":"team","settings":{}}),
        Some("not-valid-init-data"),
    )
    .await;
    assert_eq!(invalid_status, StatusCode::UNAUTHORIZED);

    let (missing_status, _) = call_at(
        database_app_with_postgres_identity_verifier().0,
        "/api/v1/alias/rooms",
        json!({"mode":"team","settings":{}}),
        None,
    )
    .await;
    assert_eq!(missing_status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
#[ignore = "requires the isolated alias lifecycle PostgreSQL fixture"]
async fn alias_runtime_role_is_scoped_to_verified_room_membership() {
    let room_a = Uuid::new_v4();
    let room_b = Uuid::new_v4();
    let team_a = Uuid::new_v4();
    let team_b = Uuid::new_v4();
    let (_, db) = database_app(7);

    sqlx::query(
        "INSERT INTO public.rooms (id, host_id, status, mode)
         VALUES ($1, 7, 'waiting', 'team'), ($2, 9, 'waiting', 'team')",
    )
    .bind(room_a)
    .bind(room_b)
    .execute(&db)
    .await
    .expect("rooms");

    sqlx::query(
        "INSERT INTO public.teams (id, room_id) VALUES ($1, $3), ($2, $4)",
    )
    .bind(team_a)
    .bind(team_b)
    .bind(room_a)
    .bind(room_b)
    .execute(&db)
    .await
    .expect("teams");

    sqlx::query(
        "INSERT INTO public.room_players (room_id, player_id, team_id)
         VALUES ($1, 7, $3), ($1, 8, $3), ($2, 9, $4)",
    )
    .bind(room_a)
    .bind(room_b)
    .bind(team_a)
    .bind(team_b)
    .execute(&db)
    .await
    .expect("room membership");

    let mut tx = db.begin().await.expect("transaction");
    sqlx::query("SET LOCAL ROLE fd_runtime")
        .execute(&mut *tx)
        .await
        .expect("restricted database role");
    sqlx::query("SELECT set_config('fd.telegram_id', '7', true)")
        .execute(&mut *tx)
        .await
        .expect("verified Telegram identity");

    let visible_rooms: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM public.rooms WHERE id IN ($1, $2) ORDER BY id",
    )
    .bind(room_a)
    .bind(room_b)
    .fetch_all(&mut *tx)
    .await
    .expect("room RLS");
    assert_eq!(visible_rooms, vec![room_a]);

    let (can_update_teams, can_update_room_players): (bool, bool) =
        sqlx::query_as(
            "SELECT has_table_privilege(current_user, 'public.teams', 'UPDATE'),
                    has_table_privilege(current_user, 'public.room_players', 'UPDATE')",
        )
        .fetch_one(&mut *tx)
        .await
        .expect("least-privilege table grants");
    assert!(!can_update_teams);
    assert!(!can_update_room_players);

    let host_lock: bool = sqlx::query_scalar(
        "SELECT public.alias_lock_room_plan($1)",
    )
    .bind(room_a)
    .fetch_one(&mut *tx)
    .await
    .expect("host-only roster lock");
    assert!(host_lock);

    let other_room_lock: bool = sqlx::query_scalar(
        "SELECT public.alias_lock_room_plan($1)",
    )
    .bind(room_b)
    .fetch_one(&mut *tx)
    .await
    .expect("non-host roster lock");
    assert!(!other_room_lock);

    let caller_member_lock: bool = sqlx::query_scalar(
        "SELECT public.alias_lock_room_member($1)",
    )
    .bind(room_a)
    .fetch_one(&mut *tx)
    .await
    .expect("caller membership lock");
    assert!(caller_member_lock);

    let hidden_member_lock: bool = sqlx::query_scalar(
        "SELECT public.alias_lock_room_member($1)",
    )
    .bind(room_b)
    .fetch_one(&mut *tx)
    .await
    .expect("non-member lock");
    assert!(!hidden_member_lock);

    let visible_roster: Vec<i64> = sqlx::query_scalar(
        "SELECT player_id FROM public.room_players WHERE room_id = $1 ORDER BY player_id",
    )
    .bind(room_a)
    .fetch_all(&mut *tx)
    .await
    .expect("room roster RLS");
    assert_eq!(visible_roster, vec![7, 8]);

    sqlx::query("SELECT set_config('fd.telegram_id', '9', true)")
        .execute(&mut *tx)
        .await
        .expect("switch verified identity");
    let second_host_lock: bool = sqlx::query_scalar(
        "SELECT public.alias_lock_room_plan($1)",
    )
    .bind(room_b)
    .fetch_one(&mut *tx)
    .await
    .expect("second host roster lock");
    assert!(second_host_lock);

    let second_member_lock: bool = sqlx::query_scalar(
        "SELECT public.alias_lock_room_member($1)",
    )
    .bind(room_b)
    .fetch_one(&mut *tx)
    .await
    .expect("second member lock");
    assert!(second_member_lock);

    let other_identity_rooms: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM public.rooms WHERE id IN ($1, $2) ORDER BY id",
    )
    .bind(room_a)
    .bind(room_b)
    .fetch_all(&mut *tx)
    .await
    .expect("second room RLS");
    assert_eq!(other_identity_rooms, vec![room_b]);

    tx.commit().await.expect("commit");
}

#[tokio::test]
#[ignore = "requires the isolated alias lifecycle PostgreSQL fixture"]
async fn lobby_mutations_use_verified_telegram_identity_and_preserve_team_and_1v1_flows() {
    let (app, db) = database_app(7);

    // Caller-supplied identity is rejected; the authenticated Telegram verifier
    // remains the only source of the host/player ID.
    let (spoof_status, _) = call_at(
        app.clone(),
        "/api/v1/alias/rooms",
        json!({"mode":"team","host_id":8,"settings":{}}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(spoof_status, StatusCode::UNPROCESSABLE_ENTITY);

    let (create_status, created) = call_at(
        app.clone(),
        "/api/v1/alias/rooms",
        json!({
            "mode":"team",
            "settings":{"total_rounds":3,"cards_per_round":5,"round_seconds":60}
        }),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(create_status, StatusCode::OK, "{created}");
    let team_room_id = Uuid::parse_str(created["id"].as_str().expect("room id")).expect("UUID");
    let team_code = created["code"].as_str().expect("room code").trim().to_owned();
    assert_eq!(team_code.len(), 6);

    let (host_id, room_status): (i64, String) =
        sqlx::query_as("SELECT host_id, status FROM public.rooms WHERE id = $1")
            .bind(team_room_id)
            .fetch_one(&db)
            .await
            .expect("created room");
    assert_eq!(host_id, 7);
    assert_eq!(room_status, "waiting");

    // A different verified Telegram identity joins using only the room code.
    let guest_app = database_app(8).0;
    let (join_status, joined) = call_at(
        guest_app.clone(),
        "/api/v1/alias/rooms/join",
        json!({"code":team_code.to_ascii_lowercase()}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(join_status, StatusCode::OK, "{joined}");
    assert_eq!(joined["id"], created["id"]);

    let guest_member_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM public.room_players WHERE room_id = $1 AND player_id = 8",
    )
    .bind(team_room_id)
    .fetch_one(&db)
    .await
    .expect("guest membership");
    let team_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM public.teams WHERE room_id = $1 ORDER BY created_at, id LIMIT 1",
    )
    .bind(team_room_id)
    .fetch_one(&db)
    .await
    .expect("created team");

    let (assign_status, assigned) = call_at(
        guest_app.clone(),
        &format!("/api/v1/alias/room-players/{guest_member_id}/team"),
        json!({"team_id":team_id}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(assign_status, StatusCode::OK, "{assigned}");
    assert_eq!(assigned, json!(true));

    let host_app = database_app(7).0;
    let (deck_status, deck_settings) = call_at(
        host_app.clone(),
        &format!("/api/v1/alias/rooms/{team_room_id}/deck-filter"),
        json!({"filter":{"categories":["player"],"lang":"ru","fame_min":90}}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(deck_status, StatusCode::OK, "{deck_settings}");
    assert_eq!(deck_settings["deck"]["categories"], json!(["player"]));
    assert_eq!(deck_settings["deck"]["fame_min"], json!(90));
    assert!(deck_settings["deck"].get("lang").is_none());

    let (leave_host_status, leave_host) = call_at(
        host_app.clone(),
        &format!("/api/v1/alias/rooms/{team_room_id}/leave"),
        json!({}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(leave_host_status, StatusCode::OK, "{leave_host}");
    assert_eq!(leave_host, json!(true));
    let new_host_id: i64 = sqlx::query_scalar(
        "SELECT host_id FROM public.rooms WHERE id = $1",
    )
    .bind(team_room_id)
    .fetch_one(&db)
    .await
    .expect("host transferred");
    assert_eq!(new_host_id, 8);

    // The remaining member inherits host-only controls in the same commit.
    let (new_host_deck_status, new_host_deck) = call_at(
        guest_app.clone(),
        &format!("/api/v1/alias/rooms/{team_room_id}/deck-filter"),
        json!({"filter":{"categories":["coach"],"fame_min":80}}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(new_host_deck_status, StatusCode::OK, "{new_host_deck}");
    assert_eq!(new_host_deck["deck"]["fame_min"], json!(80));

    let (leave_guest_status, leave_guest) = call_at(
        guest_app.clone(),
        &format!("/api/v1/alias/rooms/{team_room_id}/leave"),
        json!({}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(leave_guest_status, StatusCode::OK, "{leave_guest}");
    assert_eq!(leave_guest, json!(true));
    let guest_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM public.room_players WHERE room_id = $1 AND player_id = 8",
    )
    .bind(team_room_id)
    .fetch_one(&db)
    .await
    .expect("guest removed");
    assert_eq!(guest_count, 0);

    let team_room_status: String =
        sqlx::query_scalar("SELECT status FROM public.rooms WHERE id = $1")
            .bind(team_room_id)
            .fetch_one(&db)
            .await
            .expect("team room closed after last member left");
    assert_eq!(team_room_status, "finished");

    // The same server-owned flow preserves 1v1 capacity and per-player teams.
    let (one_status, one_created) = call_at(
        host_app.clone(),
        "/api/v1/alias/rooms",
        json!({"mode":"1v1","settings":{"total_rounds":5,"cards_per_round":100}}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(one_status, StatusCode::OK, "{one_created}");
    let one_room_id =
        Uuid::parse_str(one_created["id"].as_str().expect("1v1 room id")).expect("UUID");
    let one_code = one_created["code"].as_str().expect("1v1 code").trim().to_owned();

    let (one_join_status, one_joined) = call_at(
        guest_app.clone(),
        "/api/v1/alias/rooms/join",
        json!({"code":one_code}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(one_join_status, StatusCode::OK, "{one_joined}");

    let (third_join_status, _) = call_at(
        database_app(9).0,
        "/api/v1/alias/rooms/join",
        json!({"code":one_code}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(third_join_status, StatusCode::CONFLICT);

    let (host_one_leave_status, host_one_leave) = call_at(
        host_app.clone(),
        &format!("/api/v1/alias/rooms/{one_room_id}/leave"),
        json!({}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(host_one_leave_status, StatusCode::OK, "{host_one_leave}");
    assert_eq!(host_one_leave, json!(true));
    let one_new_host: i64 = sqlx::query_scalar(
        "SELECT host_id FROM public.rooms WHERE id = $1",
    )
    .bind(one_room_id)
    .fetch_one(&db)
    .await
    .expect("1v1 host transferred");
    assert_eq!(one_new_host, 8);

    let (one_leave_status, one_leave) = call_at(
        guest_app.clone(),
        &format!("/api/v1/alias/rooms/{one_room_id}/leave"),
        json!({}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(one_leave_status, StatusCode::OK, "{one_leave}");
    assert_eq!(one_leave, json!(true));
    let one_room_status: String =
        sqlx::query_scalar("SELECT status FROM public.rooms WHERE id = $1")
            .bind(one_room_id)
            .fetch_one(&db)
            .await
            .expect("1v1 room closed after last member left");
    assert_eq!(one_room_status, "finished");

    // A prepared 1v1 game has round rows that reference both teams.
    // Leaving now must be a conflict, not a failed team DELETE / HTTP 500.
    let (active_create_status, active_created) = call_at(
        host_app.clone(),
        "/api/v1/alias/rooms",
        json!({"mode":"1v1","settings":{"total_rounds":1,"cards_per_round":100}}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(active_create_status, StatusCode::OK, "{active_created}");
    let active_room_id =
        Uuid::parse_str(active_created["id"].as_str().expect("active 1v1 room id"))
            .expect("UUID");
    let active_code = active_created["code"].as_str().expect("active 1v1 code").to_owned();

    let (active_join_status, active_joined) = call_at(
        guest_app.clone(),
        "/api/v1/alias/rooms/join",
        json!({"code":active_code}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(active_join_status, StatusCode::OK, "{active_joined}");

    let (start_status, started) = call_at(
        host_app.clone(),
        "/api/v1/alias/start",
        json!({"room_id":active_room_id}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(start_status, StatusCode::OK, "{started}");

    let (blocked_leave_status, blocked_leave) = call_at(
        guest_app.clone(),
        &format!("/api/v1/alias/rooms/{active_room_id}/leave"),
        json!({}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(blocked_leave_status, StatusCode::CONFLICT, "{blocked_leave}");
    assert_eq!(blocked_leave["error"], json!("room_already_started"));

    let (active_member_count, active_team_count): (i64, i64) = sqlx::query_as(
        "SELECT
           (SELECT count(*) FROM public.room_players WHERE room_id = $1),
           (SELECT count(*) FROM public.teams WHERE room_id = $1)",
    )
    .bind(active_room_id)
    .fetch_one(&db)
    .await
    .expect("started 1v1 membership and teams remain intact");
    assert_eq!(active_member_count, 2);
    assert_eq!(active_team_count, 2);

    // After the complete game is finalized, members can leave. Historical
    // teams stay because completed rounds and scores still reference them.
    sqlx::query(
        "UPDATE public.rounds SET status = 'completed', ended_at = now() WHERE room_id = $1",
    )
    .bind(active_room_id)
    .execute(&db)
    .await
    .expect("finalize fixture rounds");
    sqlx::query("UPDATE public.rooms SET status = 'finished', ended_at = now() WHERE id = $1")
        .bind(active_room_id)
        .execute(&db)
        .await
        .expect("finish fixture 1v1 room");

    let (finished_leave_status, finished_leave) = call_at(
        guest_app.clone(),
        &format!("/api/v1/alias/rooms/{active_room_id}/leave"),
        json!({}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(finished_leave_status, StatusCode::OK, "{finished_leave}");
    assert_eq!(finished_leave, json!(true));

    let (finished_member_count, finished_team_count): (i64, i64) = sqlx::query_as(
        "SELECT
           (SELECT count(*) FROM public.room_players WHERE room_id = $1),
           (SELECT count(*) FROM public.teams WHERE room_id = $1)",
    )
    .bind(active_room_id)
    .fetch_one(&db)
    .await
    .expect("finished room membership and historical teams");
    assert_eq!(finished_member_count, 1);
    assert_eq!(finished_team_count, 2);

    // The browser roles can still read lobby state for realtime, but cannot
    // mutate it or call either of the legacy identity-parameterized RPCs.
    let (anon_room_insert, anon_player_delete): (bool, bool) = sqlx::query_as(
        "SELECT has_table_privilege('anon','public.rooms','INSERT'),
                has_table_privilege('anon','public.room_players','DELETE')",
    )
    .fetch_one(&db)
    .await
    .expect("anonymous ACL");
    assert!(!anon_room_insert);
    assert!(!anon_player_delete);
}

#[tokio::test]
#[ignore = "requires the isolated alias lifecycle PostgreSQL fixture"]
async fn reconcile_finished_room_requires_membership_and_all_rounds_complete() {
    let (host_app, db) = database_app(7);
    let outsider_app = database_app(9).0;

    let (create_status, created) = call_at(
        host_app.clone(),
        "/api/v1/alias/rooms",
        json!({"mode":"team","settings":{"total_rounds":1,"cards_per_round":5,"round_seconds":60}}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(create_status, StatusCode::OK, "{created}");
    let room_id = Uuid::parse_str(created["id"].as_str().expect("room id")).expect("UUID");
    let team_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM public.teams WHERE room_id = $1 ORDER BY created_at, id LIMIT 1",
    )
    .bind(room_id)
    .fetch_one(&db)
    .await
    .expect("room team");
    let completed_round_id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO public.rounds
           (id, room_id, team_id, round_number, status, explainer_id, time_seconds, ended_at)
         VALUES ($1, $2, $3, 1, 'completed', 7, 60, now())",
    )
    .bind(completed_round_id)
    .bind(room_id)
    .bind(team_id)
    .execute(&db)
    .await
    .expect("completed round");
    sqlx::query(
        "UPDATE public.rooms
            SET status = 'playing', current_round_id = $2, started_at = now()
          WHERE id = $1",
    )
    .bind(room_id)
    .bind(completed_round_id)
    .execute(&db)
    .await
    .expect("stalled playing room");

    let endpoint = format!("/api/v1/alias/rooms/{room_id}/reconcile-finished");
    let (finish_status, finished) = call_at(
        host_app.clone(),
        &endpoint,
        json!({}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(finish_status, StatusCode::OK, "{finished}");
    assert_eq!(finished, json!(true));
    let state: String = sqlx::query_scalar("SELECT status FROM public.rooms WHERE id = $1")
        .bind(room_id)
        .fetch_one(&db)
        .await
        .expect("finished room");
    assert_eq!(state, "finished");

    let (repeat_status, repeated) = call_at(
        host_app.clone(),
        &endpoint,
        json!({}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(repeat_status, StatusCode::OK, "{repeated}");
    assert_eq!(repeated, json!(true));

    // A non-member must not be able to close the same room.
    let other_room = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO public.rooms (id, host_id, status, mode, code)
         VALUES ($1, 7, 'playing', 'team', 'QWERTY')",
    )
    .bind(other_room)
    .execute(&db)
    .await
    .expect("other room");
    let other_team: Uuid = sqlx::query_scalar(
        "INSERT INTO public.teams (room_id, name) VALUES ($1, 'Team A') RETURNING id",
    )
    .bind(other_room)
    .fetch_one(&db)
    .await
    .expect("other room team");
    sqlx::query(
        "INSERT INTO public.room_players (room_id, player_id, team_id)
         VALUES ($1, 7, $2)",
    )
    .bind(other_room)
    .bind(other_team)
    .execute(&db)
    .await
    .expect("other room host membership");
    let other_round = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO public.rounds (id, room_id, team_id, round_number, status, time_seconds)
         VALUES ($1, $2, $3, 1, 'completed', 60)",
    )
    .bind(other_round)
    .bind(other_room)
    .bind(other_team)
    .execute(&db)
    .await
    .expect("other room completed round");
    sqlx::query("UPDATE public.rooms SET current_round_id = $2 WHERE id = $1")
        .bind(other_room)
        .bind(other_round)
        .execute(&db)
        .await
        .expect("other room current round");

    let (outsider_status, _) = call_at(
        outsider_app,
        &format!("/api/v1/alias/rooms/{other_room}/reconcile-finished"),
        json!({}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(outsider_status, StatusCode::NOT_FOUND);
    let outsider_room_state: String =
        sqlx::query_scalar("SELECT status FROM public.rooms WHERE id = $1")
            .bind(other_room)
            .fetch_one(&db)
            .await
            .expect("outsider room state");
    assert_eq!(outsider_room_state, "playing");

    // A member cannot use reconciliation to skip a pending round.
    let pending_room = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO public.rooms (id, host_id, status, mode, code)
         VALUES ($1, 7, 'playing', 'team', 'ASDFGH')",
    )
    .bind(pending_room)
    .execute(&db)
    .await
    .expect("pending room");
    let pending_team: Uuid = sqlx::query_scalar(
        "INSERT INTO public.teams (room_id, name) VALUES ($1, 'Team A') RETURNING id",
    )
    .bind(pending_room)
    .fetch_one(&db)
    .await
    .expect("pending room team");
    sqlx::query(
        "INSERT INTO public.room_players (room_id, player_id, team_id)
         VALUES ($1, 7, $2)",
    )
    .bind(pending_room)
    .bind(pending_team)
    .execute(&db)
    .await
    .expect("pending room host membership");
    let pending_round = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO public.rounds (id, room_id, team_id, round_number, status, time_seconds)
         VALUES ($1, $2, $3, 1, 'pending', 60)",
    )
    .bind(pending_round)
    .bind(pending_room)
    .bind(pending_team)
    .execute(&db)
    .await
    .expect("pending round");
    sqlx::query("UPDATE public.rooms SET current_round_id = $2 WHERE id = $1")
        .bind(pending_room)
        .bind(pending_round)
        .execute(&db)
        .await
        .expect("pending room current round");

    let (pending_status, _) = call_at(
        host_app,
        &format!("/api/v1/alias/rooms/{pending_room}/reconcile-finished"),
        json!({}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(pending_status, StatusCode::CONFLICT);
    let pending_room_state: String =
        sqlx::query_scalar("SELECT status FROM public.rooms WHERE id = $1")
            .bind(pending_room)
            .fetch_one(&db)
            .await
            .expect("pending room state");
    assert_eq!(pending_room_state, "playing");
}

#[tokio::test]
#[ignore = "requires the isolated alias lifecycle PostgreSQL fixture"]
async fn end_round_requires_room_membership_and_is_idempotent() {
    let room_id = Uuid::new_v4();
    let round_id = Uuid::new_v4();
    let next_round_id = Uuid::new_v4();
    let team_id = Uuid::new_v4();
    let (app, db) = database_app(7);

    sqlx::query("INSERT INTO public.rooms (id, status) VALUES ($1, 'playing')")
        .bind(room_id)
        .execute(&db)
        .await
        .expect("room");
    sqlx::query("INSERT INTO public.teams (id, room_id) VALUES ($1, $2)")
        .bind(team_id)
        .bind(room_id)
        .execute(&db)
        .await
        .expect("team");
    sqlx::query(
        "INSERT INTO public.rounds (id, room_id, team_id, round_number, status, explainer_id)
         VALUES ($1, $2, $3, 1, 'active', 7), ($4, $2, $3, 2, 'pending', 8)",
    )
    .bind(round_id)
    .bind(room_id)
    .bind(team_id)
    .bind(next_round_id)
    .execute(&db)
    .await
    .expect("rounds");
    sqlx::query("UPDATE public.rooms SET current_round_id = $2 WHERE id = $1")
        .bind(room_id)
        .bind(round_id)
        .execute(&db)
        .await
        .expect("room current round");
    let card_id = Uuid::new_v4();
    sqlx::query("INSERT INTO public.cards (id) VALUES ($1)")
        .bind(card_id)
        .execute(&db)
        .await
        .expect("round card source");
    sqlx::query("INSERT INTO public.room_players (room_id, player_id) VALUES ($1, 7)")
        .bind(room_id)
        .execute(&db)
        .await
        .expect("room player");
    sqlx::query(
        "INSERT INTO public.round_cards (id, round_id, card_id, status)
         VALUES ($1, $2, $3, 'correct')",
    )
    .bind(Uuid::new_v4())
    .bind(round_id)
    .bind(card_id)
    .execute(&db)
    .await
    .expect("card");

    let uri = format!("/api/v1/alias/rounds/{round_id}/end");
    let (denied, _) = call_at(
        database_app(8).0,
        &uri,
        json!({}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(denied, StatusCode::NOT_FOUND);

    // A room member who is not the explainer cannot force an early round end.
    sqlx::query("INSERT INTO public.room_players (room_id, player_id) VALUES ($1, 8)")
        .bind(room_id)
        .execute(&db)
        .await
        .expect("second room member");
    let (early_status, _) = call_at(
        database_app(8).0,
        &uri,
        json!({}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(early_status, StatusCode::FORBIDDEN);

    let (status, body) = call_at(app.clone(), &uri, json!({}), Some("valid-test-init-data")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["outcome"], "next_round");
    assert_eq!(body["next_round_id"], next_round_id.to_string());

    let (again_status, again) = call_at(app, &uri, json!({}), Some("valid-test-init-data")).await;
    assert_eq!(again_status, StatusCode::OK);
    assert_eq!(again["outcome"], "already_ended");

    let points: i32 = sqlx::query_scalar("SELECT points FROM public.scores WHERE round_id = $1")
        .bind(round_id)
        .fetch_one(&db)
        .await
        .expect("score");
    assert_eq!(points, 1);

    // The fallback runner remains available after the server-side deadline
    // and grace period when the explainer has disappeared.
    let fallback_room_id = Uuid::new_v4();
    let fallback_round_id = Uuid::new_v4();
    let fallback_team_id = Uuid::new_v4();
    sqlx::query("INSERT INTO public.rooms (id, status) VALUES ($1, 'playing')")
        .bind(fallback_room_id)
        .execute(&db)
        .await
        .expect("fallback room");
    sqlx::query("INSERT INTO public.teams (id, room_id) VALUES ($1, $2)")
        .bind(fallback_team_id)
        .bind(fallback_room_id)
        .execute(&db)
        .await
        .expect("fallback team");
    sqlx::query(
        "INSERT INTO public.room_players (room_id, player_id) VALUES ($1, 7), ($1, 8)",
    )
    .bind(fallback_room_id)
    .execute(&db)
    .await
    .expect("fallback members");
    sqlx::query(
        "INSERT INTO public.rounds (
           id, room_id, team_id, round_number, status, explainer_id, time_seconds, started_at
         ) VALUES ($1, $2, $3, 1, 'active', 7, 60, now() - interval '70 seconds')",
    )
    .bind(fallback_round_id)
    .bind(fallback_room_id)
    .bind(fallback_team_id)
    .execute(&db)
    .await
    .expect("expired fallback round");
    sqlx::query("UPDATE public.rooms SET current_round_id = $2 WHERE id = $1")
        .bind(fallback_room_id)
        .bind(fallback_round_id)
        .execute(&db)
        .await
        .expect("fallback current round");

    let fallback_uri = format!("/api/v1/alias/rounds/{fallback_round_id}/end");
    let (fallback_status, fallback_body) = call_at(
        database_app(8).0,
        &fallback_uri,
        json!({}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(fallback_status, StatusCode::OK, "{fallback_body}");
    assert_eq!(fallback_body["outcome"], "game_end");
    let fallback_room_status: String =
        sqlx::query_scalar("SELECT status FROM public.rooms WHERE id = $1")
            .bind(fallback_room_id)
            .fetch_one(&db)
            .await
            .expect("fallback room status");
    assert_eq!(fallback_room_status, "finished");
}

#[tokio::test]
#[ignore = "requires the isolated alias lifecycle PostgreSQL fixture"]
async fn voice_pause_and_resume_are_explainer_scoped_and_idempotent() {
    let room_id = Uuid::new_v4();
    let round_id = Uuid::new_v4();
    let team_id = Uuid::new_v4();
    let (app, db) = database_app(7);
    sqlx::query("INSERT INTO public.rooms (id, status) VALUES ($1, 'playing')")
        .bind(room_id)
        .execute(&db)
        .await
        .expect("room");
    sqlx::query("INSERT INTO public.teams (id, room_id) VALUES ($1, $2)")
        .bind(team_id)
        .bind(room_id)
        .execute(&db)
        .await
        .expect("team");
    sqlx::query(
        "INSERT INTO public.rounds (id, room_id, team_id, round_number, status, explainer_id)
         VALUES ($1, $2, $3, 1, 'active', 7)",
    )
    .bind(round_id)
    .bind(room_id)
    .bind(team_id)
    .execute(&db)
    .await
    .expect("round");
    sqlx::query("UPDATE public.rooms SET current_round_id = $2 WHERE id = $1")
        .bind(room_id)
        .bind(round_id)
        .execute(&db)
        .await
        .expect("room current round");
    sqlx::query("INSERT INTO public.room_players (room_id, player_id) VALUES ($1, 7)")
        .bind(room_id)
        .execute(&db)
        .await
        .expect("explainer membership");

    let pause_uri = format!("/api/v1/alias/rounds/{round_id}/pause");
    let resume_uri = format!("/api/v1/alias/rounds/{round_id}/resume");
    let (denied, _) = call_at(
        database_app(8).0,
        &pause_uri,
        json!({}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(denied, StatusCode::NOT_FOUND);

    // A member is still forbidden from pausing or resuming another player's
    // round; room membership alone does not grant explainer authority.
    sqlx::query("INSERT INTO public.room_players (room_id, player_id) VALUES ($1, 8)")
        .bind(room_id)
        .execute(&db)
        .await
        .expect("second room member");
    let (member_pause_denied, _) = call_at(
        database_app(8).0,
        &pause_uri,
        json!({}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(member_pause_denied, StatusCode::FORBIDDEN);
    let (member_resume_denied, _) = call_at(
        database_app(8).0,
        &resume_uri,
        json!({}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(member_resume_denied, StatusCode::FORBIDDEN);

    let (status, first) = call_at(
        app.clone(),
        &pause_uri,
        json!({}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(first["paused_at"].is_string());

    let (again_status, again) = call_at(
        app.clone(),
        &pause_uri,
        json!({}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(again_status, StatusCode::OK);
    assert_eq!(again["paused_at"], first["paused_at"]);

    let (resume_status, resumed) =
        call_at(app, &resume_uri, json!({}), Some("valid-test-init-data")).await;
    assert_eq!(resume_status, StatusCode::OK);
    assert!(resumed["paused_at"].is_null());
    assert!(resumed["paused_ms"].as_i64().unwrap_or(-1) >= 0);
}

#[tokio::test]
#[ignore = "requires the isolated alias lifecycle PostgreSQL fixture"]
async fn round_plan_uses_the_authenticated_host_and_database_roster() {
    let room_id = Uuid::new_v4();
    let team_a = Uuid::from_u128(1);
    let team_b = Uuid::from_u128(2);
    let (app, db) = database_app(7);

    sqlx::query(
        "INSERT INTO public.rooms (id, host_id, status, mode, settings)
         VALUES ($1, 7, 'waiting', 'team', $2)",
    )
    .bind(room_id)
    .bind(json!({"total_rounds": 2}))
    .execute(&db)
    .await
    .expect("room");
    sqlx::query(
        "INSERT INTO public.teams (id, room_id)
         VALUES ($1, $3), ($2, $3)",
    )
    .bind(team_a)
    .bind(team_b)
    .bind(room_id)
    .execute(&db)
    .await
    .expect("teams");
    sqlx::query(
        "INSERT INTO public.room_players (room_id, player_id, team_id, joined_at)
         VALUES ($1, 7, $2, '2026-01-01T10:00:00Z'),
                ($1, 8, $3, '2026-01-02T10:00:00Z')",
    )
    .bind(room_id)
    .bind(team_a)
    .bind(team_b)
    .execute(&db)
    .await
    .expect("room roster");

    let uri = "/api/v1/alias/round-plan";
    let (status, plan) = call_at(
        app,
        uri,
        json!({"room_id": room_id}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(plan.as_array().map(Vec::len), Some(4));
    assert_eq!(plan[0]["team_id"], team_a.to_string());
    assert_eq!(plan[0]["explainer_id"], 7);
    assert_eq!(plan[1]["team_id"], team_b.to_string());
    assert_eq!(plan[1]["explainer_id"], 8);
    assert_eq!(plan[2]["round_number"], 3);

    let (forbidden, _) = call_at(
        database_app(8).0,
        uri,
        json!({"room_id": room_id}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(forbidden, StatusCode::NOT_FOUND);

    let (forged, _) = call_at(
        database_app(7).0,
        uri,
        json!({
            "room_id": room_id,
            "teams": ["attacker-controlled"],
            "members": [{"player_id": 7, "team_id": "attacker-controlled"}]
        }),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(forged, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
#[ignore = "requires the isolated alias lifecycle PostgreSQL fixture"]
async fn one_vs_one_round_plan_places_the_authenticated_host_team_first() {
    let room_id = Uuid::new_v4();
    let team_a = Uuid::from_u128(3);
    let team_b = Uuid::from_u128(4);
    let (app, db) = database_app(7);

    sqlx::query(
        "INSERT INTO public.rooms (id, host_id, status, mode, settings)
         VALUES ($1, 7, 'waiting', '1v1', $2)",
    )
    .bind(room_id)
    .bind(json!({"total_rounds": 1}))
    .execute(&db)
    .await
    .expect("room");
    sqlx::query(
        "INSERT INTO public.teams (id, room_id)
         VALUES ($1, $3), ($2, $3)",
    )
    .bind(team_a)
    .bind(team_b)
    .bind(room_id)
    .execute(&db)
    .await
    .expect("teams");
    sqlx::query(
        "INSERT INTO public.room_players (room_id, player_id, team_id, joined_at)
         VALUES ($1, 7, $3, '2026-01-02T10:00:00Z'),
                ($1, 8, $2, '2026-01-01T10:00:00Z')",
    )
    .bind(room_id)
    .bind(team_a)
    .bind(team_b)
    .execute(&db)
    .await
    .expect("room roster");

    let (status, plan) = call_at(
        app,
        "/api/v1/alias/round-plan",
        json!({"room_id": room_id}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(plan[0]["team_id"], team_b.to_string());
    assert_eq!(plan[0]["explainer_id"], 7);
    assert_eq!(plan[1]["team_id"], team_a.to_string());
    assert_eq!(plan[1]["explainer_id"], 8);
}

#[tokio::test]
#[ignore = "requires the isolated alias lifecycle PostgreSQL fixture"]
async fn start_game_creates_rounds_atomically_and_replays_without_duplicates() {
    let room_id = Uuid::new_v4();
    let team_a = Uuid::new_v4();
    let team_b = Uuid::new_v4();
    let (app, db) = database_app(7);

    sqlx::query(
        "INSERT INTO public.rooms (id, host_id, status, mode, settings)
         VALUES ($1, 7, 'waiting', 'team', $2)",
    )
    .bind(room_id)
    .bind(json!({"total_rounds": 2, "round_seconds": 45}))
    .execute(&db)
    .await
    .expect("room");
    sqlx::query("INSERT INTO public.teams (id, room_id) VALUES ($1, $3), ($2, $3)")
        .bind(team_a)
        .bind(team_b)
        .bind(room_id)
        .execute(&db)
        .await
        .expect("teams");
    sqlx::query(
        "INSERT INTO public.room_players (room_id, player_id, team_id, joined_at)
         VALUES ($1, 7, $2, '2026-01-01T10:00:00Z'),
                ($1, 8, $3, '2026-01-02T10:00:00Z')",
    )
    .bind(room_id)
    .bind(team_a)
    .bind(team_b)
    .execute(&db)
    .await
    .expect("roster");

    let (denied, _) = call_at(
        database_app(8).0,
        "/api/v1/alias/start",
        json!({"room_id": room_id}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(denied, StatusCode::NOT_FOUND);

    let (status, first) = call_at(
        app.clone(),
        "/api/v1/alias/start",
        json!({"room_id": room_id}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(first["total_rounds"], 4);
    let first_round_id = first["first_round_id"].as_str().expect("first round id");

    let (replay_status, replay) = call_at(
        app,
        "/api/v1/alias/start",
        json!({"room_id": room_id}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(replay_status, StatusCode::OK);
    assert_eq!(replay["first_round_id"], first_round_id);
    assert_eq!(replay["total_rounds"], 4);

    let rows: Vec<(Uuid, i32, i32, String)> = sqlx::query_as(
        "SELECT id, round_number, time_seconds, status
           FROM public.rounds WHERE room_id = $1 ORDER BY round_number",
    )
    .bind(room_id)
    .fetch_all(&db)
    .await
    .expect("round rows");
    assert_eq!(rows.len(), 4);
    assert_eq!(rows[0].0.to_string(), first_round_id);
    assert_eq!(
        rows.iter().map(|row| row.1).collect::<Vec<_>>(),
        vec![1, 2, 3, 4]
    );
    assert!(rows.iter().all(|row| row.2 == 45 && row.3 == "pending"));
}

#[tokio::test]
#[ignore = "requires the isolated alias lifecycle PostgreSQL fixture"]
async fn start_game_rejects_incomplete_one_vs_one_rosters() {
    let room_id = Uuid::new_v4();
    let team_a = Uuid::new_v4();
    let team_b = Uuid::new_v4();
    let (app, db) = database_app(7);

    sqlx::query(
        "INSERT INTO public.rooms (id, host_id, status, mode, settings)
         VALUES ($1, 7, 'waiting', '1v1', $2)",
    )
    .bind(room_id)
    .bind(json!({"total_rounds": 1, "round_seconds": 60}))
    .execute(&db)
    .await
    .expect("room");
    sqlx::query("INSERT INTO public.teams (id, room_id) VALUES ($1, $3), ($2, $3)")
        .bind(team_a)
        .bind(team_b)
        .bind(room_id)
        .execute(&db)
        .await
        .expect("teams");
    sqlx::query("INSERT INTO public.room_players (room_id, player_id, team_id) VALUES ($1, 7, $2)")
        .bind(room_id)
        .bind(team_a)
        .execute(&db)
        .await
        .expect("host roster");

    let (status, _) = call_at(
        app,
        "/api/v1/alias/start",
        json!({"room_id": room_id}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM public.rounds WHERE room_id = $1")
        .bind(room_id)
        .fetch_one(&db)
        .await
        .expect("round count");
    assert_eq!(count, 0);
}

#[tokio::test]
#[ignore = "requires the isolated alias lifecycle PostgreSQL fixture"]
async fn round_activation_is_atomic_authenticated_and_concurrent_safe() {
    let room_id = Uuid::new_v4();
    let round_id = Uuid::new_v4();
    let team_id = Uuid::new_v4();
    let card_a = Uuid::new_v4();
    let card_b = Uuid::new_v4();
    let inactive_card = Uuid::new_v4();
    let (app, db) = database_app(7);

    sqlx::query(
        "INSERT INTO public.rooms (id, host_id, status, mode, settings)
         VALUES ($1, 7, 'waiting', 'team', $2)",
    )
    .bind(room_id)
    .bind(json!({"cards_per_round": 2, "deck": {"categories": ["player"], "test_scope": "concurrent"}}))
    .execute(&db)
    .await
    .expect("room");
    sqlx::query("INSERT INTO public.teams (id, room_id) VALUES ($1, $2)")
        .bind(team_id)
        .bind(room_id)
        .execute(&db)
        .await
        .expect("team");
    sqlx::query("INSERT INTO public.room_players (room_id, player_id, team_id) VALUES ($1, 7, $2)")
        .bind(room_id)
        .bind(team_id)
        .execute(&db)
        .await
        .expect("member");
    sqlx::query(
        "INSERT INTO public.rounds (id, room_id, team_id, round_number, status, explainer_id)
         VALUES ($1, $2, $3, 1, 'pending', 7)",
    )
    .bind(round_id)
    .bind(room_id)
    .bind(team_id)
    .execute(&db)
    .await
    .expect("round");
    sqlx::query("INSERT INTO public.cards (id, active, test_scope) VALUES ($1, true, 'concurrent'), ($2, true, 'concurrent'), ($3, false, 'concurrent')")
        .bind(card_a)
        .bind(card_b)
        .bind(inactive_card)
        .execute(&db)
        .await
        .expect("cards");

    let uri = format!("/api/v1/alias/rounds/{round_id}/activate");
    let (denied, _) = call_at(
        database_app(8).0,
        &uri,
        json!({}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(denied, StatusCode::NOT_FOUND);

    let (first, second) = tokio::join!(
        call_at(app.clone(), &uri, json!({}), Some("valid-test-init-data")),
        call_at(app, &uri, json!({}), Some("valid-test-init-data")),
    );
    assert_eq!(first.0, StatusCode::OK);
    assert_eq!(second.0, StatusCode::OK);
    let outcomes = [
        first.1["outcome"].as_str().expect("first outcome"),
        second.1["outcome"].as_str().expect("second outcome"),
    ];
    assert!(outcomes.contains(&"activated"));
    assert!(outcomes.contains(&"already_active"));
    assert_eq!(first.1["card_count"], 2);
    assert_eq!(second.1["card_count"], 2);

    let room_state: (String, Option<Uuid>) =
        sqlx::query_as("SELECT status, current_round_id FROM public.rooms WHERE id = $1")
            .bind(room_id)
            .fetch_one(&db)
            .await
            .expect("room state");
    assert_eq!(room_state.0, "playing");
    assert_eq!(room_state.1, Some(round_id));

    let round_status: String = sqlx::query_scalar("SELECT status FROM public.rounds WHERE id = $1")
        .bind(round_id)
        .fetch_one(&db)
        .await
        .expect("round status");
    assert_eq!(round_status, "active");

    let dealt: Vec<(Uuid, i32, String)> = sqlx::query_as(
        "SELECT card_id, card_order, status
           FROM public.round_cards
          WHERE round_id = $1
          ORDER BY card_order",
    )
    .bind(round_id)
    .fetch_all(&db)
    .await
    .expect("dealt cards");
    assert_eq!(dealt.len(), 2);
    assert_eq!(
        dealt.iter().map(|row| row.1).collect::<Vec<_>>(),
        vec![1, 2]
    );
    assert!(dealt.iter().all(|row| row.2 == "pending"));
    assert!(dealt.iter().all(|row| row.0 != inactive_card));
}

#[tokio::test]
#[ignore = "requires the isolated alias lifecycle PostgreSQL fixture"]
async fn round_activation_recovers_a_claimed_but_not_dealt_round() {
    let room_id = Uuid::new_v4();
    let round_id = Uuid::new_v4();
    let team_id = Uuid::new_v4();
    let old_card = Uuid::new_v4();
    let new_card = Uuid::new_v4();
    let (app, db) = database_app(7);

    sqlx::query(
        "INSERT INTO public.rooms (id, host_id, status, mode, settings)
         VALUES ($1, 7, 'playing', 'team', $2)",
    )
    .bind(room_id)
    .bind(json!({"cards_per_round": 5, "deck": {"test_scope": "recovery"}}))
    .execute(&db)
    .await
    .expect("room");
    sqlx::query("INSERT INTO public.teams (id, room_id) VALUES ($1, $2)")
        .bind(team_id)
        .bind(room_id)
        .execute(&db)
        .await
        .expect("team");
    sqlx::query("INSERT INTO public.room_players (room_id, player_id) VALUES ($1, 7)")
        .bind(room_id)
        .execute(&db)
        .await
        .expect("member");
    sqlx::query(
        "INSERT INTO public.rounds (id, room_id, team_id, round_number, status, explainer_id)
         VALUES ($1, $2, $3, 1, 'pending', 7)",
    )
    .bind(round_id)
    .bind(room_id)
    .bind(team_id)
    .execute(&db)
    .await
    .expect("round");
    sqlx::query("UPDATE public.rooms SET current_round_id = $2 WHERE id = $1")
        .bind(room_id)
        .bind(round_id)
        .execute(&db)
        .await
        .expect("room current round");
    sqlx::query("INSERT INTO public.cards (id, active) VALUES ($1, false)")
        .bind(old_card)
        .execute(&db)
        .await
        .expect("stale card source");
    sqlx::query("INSERT INTO public.round_cards (round_id, card_id, card_order, status) VALUES ($1, $2, 1, 'pending')")
        .bind(round_id)
        .bind(old_card)
        .execute(&db)
        .await
        .expect("stale partial card");
    sqlx::query("INSERT INTO public.cards (id, active, test_scope) VALUES ($1, true, 'recovery')")
        .bind(new_card)
        .execute(&db)
        .await
        .expect("new card");

    let uri = format!("/api/v1/alias/rounds/{round_id}/activate");
    let (status, response) = call_at(app, &uri, json!({}), Some("valid-test-init-data")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(response["outcome"], "activated");

    let dealt: Vec<Uuid> =
        sqlx::query_scalar("SELECT card_id FROM public.round_cards WHERE round_id = $1")
            .bind(round_id)
            .fetch_all(&db)
            .await
            .expect("dealt cards");
    assert!(
        !dealt.contains(&old_card),
        "stale partial cards must be removed before recovery"
    );
    assert!(
        dealt.contains(&new_card),
        "the recovery must deal an active card from the current deck"
    );
}

#[tokio::test]
#[ignore = "requires the isolated alias lifecycle PostgreSQL fixture"]
async fn round_activation_recovers_an_active_round_with_no_dealt_cards() {
    let room_id = Uuid::new_v4();
    let round_id = Uuid::new_v4();
    let team_id = Uuid::new_v4();
    let card_id = Uuid::new_v4();
    let (app, db) = database_app(7);

    sqlx::query(
        "INSERT INTO public.rooms (id, host_id, status, mode, settings)
         VALUES ($1, 7, 'playing', 'team', $2)",
    )
    .bind(room_id)
    .bind(json!({"cards_per_round": 1, "deck": {"test_scope": "active-empty"}}))
    .execute(&db)
    .await
    .expect("room");
    sqlx::query("INSERT INTO public.teams (id, room_id) VALUES ($1, $2)")
        .bind(team_id)
        .bind(room_id)
        .execute(&db)
        .await
        .expect("team");
    sqlx::query("INSERT INTO public.room_players (room_id, player_id) VALUES ($1, 7)")
        .bind(room_id)
        .execute(&db)
        .await
        .expect("member");
    sqlx::query(
        "INSERT INTO public.rounds (id, room_id, team_id, round_number, status, explainer_id)
         VALUES ($1, $2, $3, 1, 'active', 7)",
    )
    .bind(round_id)
    .bind(room_id)
    .bind(team_id)
    .execute(&db)
    .await
    .expect("round");
    sqlx::query("UPDATE public.rooms SET current_round_id = $2 WHERE id = $1")
        .bind(room_id)
        .bind(round_id)
        .execute(&db)
        .await
        .expect("room current round");
    sqlx::query(
        "INSERT INTO public.cards (id, active, test_scope) VALUES ($1, true, 'active-empty')",
    )
    .bind(card_id)
    .execute(&db)
    .await
    .expect("card");

    let uri = format!("/api/v1/alias/rounds/{round_id}/activate");
    let (status, response) = call_at(app, &uri, json!({}), Some("valid-test-init-data")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(response["outcome"], "activated");
    assert_eq!(response["card_count"], 1);

    let dealt: Vec<Uuid> =
        sqlx::query_scalar("SELECT card_id FROM public.round_cards WHERE round_id = $1")
            .bind(round_id)
            .fetch_all(&db)
            .await
            .expect("dealt cards");
    assert_eq!(dealt, vec![card_id]);
}

#[tokio::test]
#[ignore = "requires the isolated alias lifecycle PostgreSQL fixture"]
async fn card_decision_is_explainer_scoped_and_idempotent() {
    let room_id = Uuid::new_v4();
    let round_id = Uuid::new_v4();
    let round_card_id = Uuid::new_v4();
    let team_id = Uuid::new_v4();
    let card_id = Uuid::new_v4();
    let (app, db) = database_app(7);

    sqlx::query(
        "INSERT INTO public.rooms (id, host_id, status, mode)
         VALUES ($1, 7, 'playing', 'team')",
    )
    .bind(room_id)
    .execute(&db)
    .await
    .expect("room");
    sqlx::query("INSERT INTO public.teams (id, room_id) VALUES ($1, $2)")
        .bind(team_id)
        .bind(room_id)
        .execute(&db)
        .await
        .expect("team");
    sqlx::query("INSERT INTO public.room_players (room_id, player_id, team_id) VALUES ($1, 7, $2), ($1, 8, $2)")
        .bind(room_id)
        .bind(team_id)
        .execute(&db)
        .await
        .expect("members");
    sqlx::query(
        "INSERT INTO public.rounds (id, room_id, team_id, round_number, status, explainer_id)
         VALUES ($1, $2, $3, 1, 'active', 7)",
    )
    .bind(round_id)
    .bind(room_id)
    .bind(team_id)
    .execute(&db)
    .await
    .expect("round");
    sqlx::query("UPDATE public.rooms SET current_round_id = $2 WHERE id = $1")
        .bind(room_id)
        .bind(round_id)
        .execute(&db)
        .await
        .expect("room current round");
    sqlx::query("INSERT INTO public.cards (id) VALUES ($1)")
        .bind(card_id)
        .execute(&db)
        .await
        .expect("card source");
    sqlx::query(
        "INSERT INTO public.round_cards (id, round_id, card_id, card_order, status)
         VALUES ($1, $2, $3, 1, 'pending')",
    )
    .bind(round_card_id)
    .bind(round_id)
    .bind(card_id)
    .execute(&db)
    .await
    .expect("round card");

    let uri = format!("/api/v1/alias/cards/{round_card_id}/decision");
    let (non_explainer_status, _) = call_at(
        database_app(8).0,
        &uri,
        json!({"status": "correct"}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(non_explainer_status, StatusCode::FORBIDDEN);

    let (non_member_status, _) = call_at(
        database_app(9).0,
        &uri,
        json!({"status": "correct"}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(non_member_status, StatusCode::NOT_FOUND);

    let (status, response) = call_at(
        app.clone(),
        &uri,
        json!({"status": "correct"}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(response["outcome"], "decided");
    assert_eq!(response["status"], "correct");

    let (replay_status, replay) = call_at(
        app.clone(),
        &uri,
        json!({"status": "correct"}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(replay_status, StatusCode::OK);
    assert_eq!(replay["outcome"], "already_decided");

    let (conflict_status, _) = call_at(
        app.clone(),
        &uri,
        json!({"status": "skipped"}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(conflict_status, StatusCode::CONFLICT);

    let (invalid_status, _) = call_at(
        app,
        &uri,
        json!({"status": "wrong"}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(invalid_status, StatusCode::BAD_REQUEST);

    let persisted: (String, Option<String>) =
        sqlx::query_as("SELECT status, decided_at::text FROM public.round_cards WHERE id = $1")
            .bind(round_card_id)
            .fetch_one(&db)
            .await
            .expect("decision");
    assert_eq!(persisted.0, "correct");
    assert!(persisted.1.is_some());
}

#[tokio::test]
#[ignore = "requires the isolated alias lifecycle PostgreSQL fixture"]
async fn room_invites_use_the_authenticated_rust_runtime_and_keep_the_existing_contract() {
    let room_id = Uuid::new_v4();
    let (host_app, db) = database_app(7);
    sqlx::query(
        "INSERT INTO public.rooms (id, code, host_id, status)
         VALUES ($1, 'AB12CD', 7, 'waiting')",
    )
    .bind(room_id)
    .execute(&db)
    .await
    .expect("waiting room");
    sqlx::query("INSERT INTO public.room_players (room_id, player_id) VALUES ($1, 7)")
        .bind(room_id)
        .execute(&db)
        .await
        .expect("host membership");

    let invite_uri = format!("/api/v1/alias/rooms/{room_id}/invites");
    let (missing_status, _) = call_at(
        host_app.clone(),
        &invite_uri,
        json!({"to_id":8}),
        None,
    )
    .await;
    assert_eq!(missing_status, StatusCode::UNAUTHORIZED);

    let (status, invited) = call_at(
        host_app.clone(),
        &invite_uri,
        json!({"to_id":8}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(invited, json!(true));

    // Repeating the same action is an upsert, not a second invitation.
    let (duplicate_status, duplicate) = call_at(
        host_app.clone(),
        &invite_uri,
        json!({"to_id":8}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(duplicate_status, StatusCode::OK);
    assert_eq!(duplicate, json!(true));
    let invite_count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM public.room_invites WHERE room_id = $1")
            .bind(room_id)
            .fetch_one(&db)
            .await
            .expect("count invitation rows");
    assert_eq!(invite_count, 1);

    // Self-invites and senders who are not room members are rejected without
    // inserting a row, preserving the legacy RPC's false result.
    let (_, self_invite) = call_at(
        host_app.clone(),
        &invite_uri,
        json!({"to_id":7}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(self_invite, json!(false));
    let (outsider_app, _) = database_app(9);
    let (_, outsider_invite) = call_at(
        outsider_app,
        &invite_uri,
        json!({"to_id":8}),
        Some("valid-test-nonmember-data"),
    )
    .await;
    assert_eq!(outsider_invite, json!(false));

    let (pending_app, _) = database_app(8);
    let (pending_status, pending) = call_at(
        pending_app.clone(),
        "/api/v1/alias/invites/pending",
        json!({}),
        Some("valid-test-other-data"),
    )
    .await;
    assert_eq!(pending_status, StatusCode::OK, "{pending}");
    assert_eq!(pending.as_array().map(Vec::len), Some(1));
    assert_eq!(pending[0]["room_id"], json!(room_id.to_string()));
    assert_eq!(pending[0]["code"], json!("AB12CD"));
    assert_eq!(pending[0]["from_id"], json!(7));
    assert_eq!(pending[0]["first_name"], json!("Alias Host"));
    assert_eq!(pending[0]["players"], json!(1));

    let club_uri = format!("/api/v1/alias/rooms/{room_id}/club-fans");
    let (club_status, club_fans) = call_at(
        host_app.clone(),
        &club_uri,
        json!({"limit":20}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(club_status, StatusCode::OK);
    assert_eq!(club_fans, json!([]));

    let decline_uri = format!("/api/v1/alias/rooms/{room_id}/invites/decline");
    let (decline_status, declined) = call_at(
        pending_app,
        &decline_uri,
        json!({}),
        Some("valid-test-other-data"),
    )
    .await;
    assert_eq!(decline_status, StatusCode::OK);
    assert_eq!(declined, json!(true));
    let remaining: i64 =
        sqlx::query_scalar("SELECT count(*) FROM public.room_invites WHERE room_id = $1")
            .bind(room_id)
            .fetch_one(&db)
            .await
            .expect("count declined invitations");
    assert_eq!(remaining, 0);

    // Invitations into a room that has started are no longer valid.
    sqlx::query("UPDATE public.rooms SET status = 'playing' WHERE id = $1")
        .bind(room_id)
        .execute(&db)
        .await
        .expect("start room");
    let (_, after_start) = call_at(
        host_app,
        &invite_uri,
        json!({"to_id":8}),
        Some("valid-test-init-data"),
    )
    .await;
    assert_eq!(after_start, json!(false));
}
