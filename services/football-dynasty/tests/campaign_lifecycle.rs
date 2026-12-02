use std::sync::Arc;

use async_trait::async_trait;
use axum::{
    body::Body,
    http::{Request, StatusCode, header},
};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use tower::ServiceExt;

use football_dynasty::{
    auth::{IdentityVerifier, PostgresIdentityVerifier, VerifyError},
    http,
    state::AppState,
};

struct FixedVerifier(i64);

#[async_trait]
impl IdentityVerifier for FixedVerifier {
    async fn verify(&self, init_data: &str) -> Result<i64, VerifyError> {
        if init_data == "valid-test-init-data" {
            Ok(self.0)
        } else {
            Err(VerifyError::Invalid)
        }
    }
}

async fn response_json(response: axum::response::Response) -> (StatusCode, Value) {
    let status = response.status();
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("body")
        .to_bytes();
    let value = serde_json::from_slice(&bytes).expect("JSON response");
    (status, value)
}

async fn call(
    app: axum::Router,
    method: &str,
    uri: &str,
    key: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder()
        .method(method)
        .uri(uri)
        .header("x-tg-init-data", "valid-test-init-data");
    if let Some(key) = key {
        builder = builder.header("idempotency-key", key);
    }
    let request = builder
        .header(header::CONTENT_TYPE, "application/json")
        .body(
            body.map(|value| Body::from(value.to_string()))
                .unwrap_or_else(Body::empty),
        )
        .expect("request");
    response_json(app.oneshot(request).await.expect("response")).await
}

#[tokio::test]
async fn founder_heir_death_and_succession_are_persistent_and_idempotent() {
    let database_url = std::env::var("DATABASE_URL").expect("DATABASE_URL is set in CI");
    let migration_pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(&database_url)
        .await
        .expect("migration pool");
    sqlx::query("CREATE OR REPLACE FUNCTION public.tg_validate_init_data(p_init_data text) RETURNS bigint LANGUAGE sql SECURITY DEFINER SET search_path=public AS $fn$ SELECT NULL::bigint $fn$")
        .execute(&migration_pool).await.expect("test Telegram verifier stub");
    sqlx::migrate!("./migrations")
        .run(&migration_pool)
        .await
        .expect("migrations");
    migration_pool.close().await;

    let pool = PgPoolOptions::new()
        .max_connections(5)
        .connect(&database_url)
        .await
        .expect("runtime pool");

    let verifier = PostgresIdentityVerifier::new(pool.clone());
    assert!(matches!(
        verifier.verify("").await,
        Err(VerifyError::Invalid)
    ));

    let owner_id = 900_000_000_000_i64 + (uuid::Uuid::new_v4().as_u128() as i64 & 0x0fff_ffff);
    let state = AppState {
        db: pool.clone(),
        verifier: Arc::new(FixedVerifier(owner_id)),
    };
    let app = http::router(state, "http://localhost:5173".parse().expect("origin"));

    let missing = Request::builder()
        .uri("/api/v1/campaigns")
        .body(Body::empty())
        .expect("request");
    let response = app.clone().oneshot(missing).await.expect("response");
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);

    let forged = Request::builder()
        .uri("/api/v1/campaigns")
        .header("x-tg-init-data", "forged")
        .body(Body::empty())
        .expect("request");
    let response = app.clone().oneshot(forged).await.expect("response");
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);

    let create_body = json!({
        "name":"North Star",
        "mode":"sandbox",
        "origin":"entrepreneur",
        "founder_name":"Alex Morgan",
        "dynasty_name":"Morgan House",
        "club_name":"Northbridge United"
    });
    let (status, created) = call(
        app.clone(),
        "POST",
        "/api/v1/campaigns",
        Some("campaign-create-0001"),
        Some(create_body.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let campaign_id = created["id"].as_str().expect("campaign id");
    let (replay_status, replayed) = call(
        app.clone(),
        "POST",
        "/api/v1/campaigns",
        Some("campaign-create-0001"),
        Some(create_body),
    )
    .await;
    assert_eq!(replay_status, StatusCode::OK);
    assert_eq!(replayed["id"], created["id"]);

    let (squad_status, squad) = call(
        app.clone(),
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}/squad"),
        None,
        None,
    ).await;
    assert_eq!(squad_status, StatusCode::OK);
    assert_eq!(squad["formation"], "4-3-3");
    assert_eq!(squad["players"].as_array().expect("squad players").len(), 19);
    assert_eq!(squad["players"][0]["shirt_number"], 1);
    assert!(squad["players"].as_array().expect("players").iter().any(|player| player["position"] == "goalkeeper"));
    assert!(squad["players"][0]["potential"].as_i64().is_some());
    assert!(squad["team_name"].as_str().is_some_and(|name| !name.is_empty()));

    let campaign_uuid = uuid::Uuid::parse_str(campaign_id).expect("campaign UUID");
    let (fixture_id, team_id) = sqlx::query_as::<_, (uuid::Uuid, uuid::Uuid)>(
        "SELECT f.id,t.id FROM fd.season_fixtures f JOIN fd.teams t ON t.campaign_id=f.campaign_id AND t.id IN (f.home_team_id,f.away_team_id) WHERE f.campaign_id=$1 AND t.is_player_controlled=true AND f.status='scheduled' ORDER BY f.matchday LIMIT 1")
        .bind(campaign_uuid).fetch_one(&pool).await.expect("upcoming controlled fixture");
    let fixture_date: chrono::NaiveDate = sqlx::query_scalar("SELECT match_date FROM fd.season_fixtures WHERE id=$1 AND campaign_id=$2")
        .bind(fixture_id).bind(campaign_uuid).fetch_one(&pool).await.expect("fixture date");
    assert_eq!(fixture_date, chrono::NaiveDate::from_ymd_opt(2026, 1, 3).expect("first matchday"));
    let roster = sqlx::query_as::<_, (uuid::Uuid, String, i16)>(
        "SELECT id,position,shirt_number FROM fd.players WHERE campaign_id=$1 AND team_id=$2 ORDER BY shirt_number")
        .bind(campaign_uuid).bind(team_id).fetch_all(&pool).await.expect("controlled roster");
    let mut starters = Vec::new(); let mut substitutes = Vec::new();
    for (id, position, shirt) in roster {
        let starter = (position == "goalkeeper" && shirt == 1) || (position == "defender" && (2..=5).contains(&shirt))
            || (position == "midfielder" && (8..=11).contains(&shirt)) || (position == "forward" && (14..=15).contains(&shirt));
        if starter { starters.push(id); } else if substitutes.len() < 7 { substitutes.push(id); }
    }
    assert_eq!(starters.len(), 11, "test roster has a valid 4-4-2");
    let expected_starters = starters.clone();
    let expected_substitutes = substitutes.clone();
    let lineup_payload = json!({"formation":"4-4-2","starter_ids":starters,"substitute_ids":substitutes});
    let (save_status, saved) = call(app.clone(), "POST", &format!("/api/v1/campaigns/{campaign_id}/fixtures/{fixture_id}/lineup"), Some("lineup-save-0001"),
        Some(lineup_payload.clone())).await;
    assert_eq!(save_status, StatusCode::OK, "save lineup: {saved}");
    assert_eq!(saved["starters_saved"], 11); assert_eq!(saved["substitutes_saved"], 7);
    let (lineup_replay_status, lineup_replay) = call(app.clone(), "POST",
        &format!("/api/v1/campaigns/{campaign_id}/fixtures/{fixture_id}/lineup"), Some("lineup-save-0001"),
        Some(lineup_payload.clone())).await;
    assert_eq!(lineup_replay_status, StatusCode::OK);
    assert_eq!(lineup_replay, saved, "same idempotency key must replay the committed lineup result");
    let (lineup_conflict_status, _) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/fixtures/{fixture_id}/lineup"),
        Some("lineup-save-0001"),
        Some(json!({
            "formation": "4-4-2",
            "starter_ids": expected_starters.iter().rev().copied().collect::<Vec<_>>(),
            "substitute_ids": expected_substitutes.iter().rev().copied().collect::<Vec<_>>()
        })),
    )
    .await;
    assert_eq!(
        lineup_conflict_status,
        StatusCode::CONFLICT,
        "an idempotency key cannot be reused for a different lineup payload"
    );
    let persisted = sqlx::query_as::<_, (String, String, i64)>(
        "SELECT tt.formation,min(ml.formation),count(ml.player_id) FROM fd.team_tactics tt JOIN fd.match_lineups ml ON ml.campaign_id=tt.campaign_id AND ml.team_id=tt.team_id WHERE tt.campaign_id=$1 AND tt.team_id=$2 AND ml.fixture_id=$3 GROUP BY tt.formation")
        .bind(campaign_uuid).bind(team_id).bind(fixture_id).fetch_one(&pool).await.expect("persisted lineup");
    assert_eq!(persisted, ("4-4-2".to_owned(), "4-4-2".to_owned(), 18));
    let (reload_status, reloaded) = call(app.clone(), "GET", &format!("/api/v1/campaigns/{campaign_id}/squad"), None, None).await;
    assert_eq!(reload_status, StatusCode::OK);
    assert_eq!(reloaded["formation"], "4-4-2", "fresh squad read must restore the fixture-specific formation");
    assert_eq!(reloaded["next_fixture_id"], fixture_id.to_string());
    let reloaded_starters: Vec<uuid::Uuid> = serde_json::from_value(reloaded["starter_ids"].clone()).expect("restored starters");
    let reloaded_substitutes: Vec<uuid::Uuid> = serde_json::from_value(reloaded["substitute_ids"].clone()).expect("restored substitutes");
    assert_eq!(reloaded_starters, expected_starters);
    assert_eq!(reloaded_substitutes, expected_substitutes);

    // Force a late PostgreSQL insert failure after the existing lineup has been
    // deleted and several replacement rows have been inserted. The entire
    // command, including its idempotency receipt, must roll back.
    let failing_lineup_player = expected_substitutes.last().copied().expect("bench player for rollback test");
    let fail_lineup_function = format!(
        "CREATE OR REPLACE FUNCTION fd.test_fail_lineup_insert() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.player_id = ''{failing_lineup_player}''::uuid THEN RAISE EXCEPTION ''injected lineup persistence failure''; END IF; RETURN NEW; END;'"
    );
    sqlx::query(&fail_lineup_function).execute(&pool).await.expect("create lineup failure trigger function");
    sqlx::query("CREATE TRIGGER fd_test_fail_lineup_insert BEFORE INSERT ON fd.match_lineups FOR EACH ROW EXECUTE FUNCTION fd.test_fail_lineup_insert()")
        .execute(&pool).await.expect("install lineup failure trigger");
    let (failed_lineup_status, failed_lineup_body) = call(
        app.clone(), "POST",
        &format!("/api/v1/campaigns/{campaign_id}/fixtures/{fixture_id}/lineup"),
        Some("lineup-rollback-0001"), Some(lineup_payload.clone()),
    ).await;
    assert_eq!(failed_lineup_status, StatusCode::INTERNAL_SERVER_ERROR,
        "an injected late lineup write failure must surface as a server error: {failed_lineup_body}");
    sqlx::query("DROP TRIGGER fd_test_fail_lineup_insert ON fd.match_lineups")
        .execute(&pool).await.expect("remove lineup failure trigger");
    sqlx::query("DROP FUNCTION fd.test_fail_lineup_insert()")
        .execute(&pool).await.expect("remove lineup failure trigger function");

    let rollback_starters: Vec<uuid::Uuid> = sqlx::query_scalar(
        "SELECT player_id FROM fd.match_lineups WHERE campaign_id=$1 AND fixture_id=$2 AND team_id=$3 AND role='starter' ORDER BY player_id")
        .bind(campaign_uuid).bind(fixture_id).bind(team_id).fetch_all(&pool).await.expect("lineup remains intact after rollback");
    let rollback_substitutes: Vec<uuid::Uuid> = sqlx::query_scalar(
        "SELECT player_id FROM fd.match_lineups WHERE campaign_id=$1 AND fixture_id=$2 AND team_id=$3 AND role='substitute' ORDER BY player_id")
        .bind(campaign_uuid).bind(fixture_id).bind(team_id).fetch_all(&pool).await.expect("bench remains intact after rollback");
    let mut sorted_expected_starters = expected_starters.clone();
    let mut sorted_expected_substitutes = expected_substitutes.clone();
    sorted_expected_starters.sort();
    sorted_expected_substitutes.sort();
    assert_eq!(rollback_starters, sorted_expected_starters, "failed lineup save must not delete committed starters");
    assert_eq!(rollback_substitutes, sorted_expected_substitutes, "failed lineup save must not leave a partial bench");

    // Retrying the identical command with the same key must be accepted because
    // the failed transaction did not leave an idempotency receipt behind.
    let (lineup_retry_status, lineup_retry) = call(
        app.clone(), "POST",
        &format!("/api/v1/campaigns/{campaign_id}/fixtures/{fixture_id}/lineup"),
        Some("lineup-rollback-0001"), Some(lineup_payload.clone()),
    ).await;
    assert_eq!(lineup_retry_status, StatusCode::OK, "lineup retry after rollback: {lineup_retry}");
    let retry_formation: String = sqlx::query_scalar(
        "SELECT min(formation) FROM fd.match_lineups WHERE campaign_id=$1 AND fixture_id=$2 AND team_id=$3")
        .bind(campaign_uuid).bind(fixture_id).bind(team_id).fetch_one(&pool).await.expect("formation after lineup retry");
    assert_eq!(retry_formation, "4-4-2");
    // A later team-level tactic change must not override this fixture's saved formation.
    sqlx::query("UPDATE fd.team_tactics SET formation='4-3-3' WHERE campaign_id=$1 AND team_id=$2")
        .bind(campaign_uuid).bind(team_id).execute(&pool).await.expect("set a different global formation");
    let (formation_reload_status, formation_reload) = call(app.clone(), "GET",
        &format!("/api/v1/campaigns/{campaign_id}/squad"), None, None).await;
    assert_eq!(formation_reload_status, StatusCode::OK);
    assert_eq!(formation_reload["formation"], "4-4-2", "global tactic changes must not rewrite the saved next-fixture formation");
    let (invalid_status, _) = call(app.clone(), "POST", &format!("/api/v1/campaigns/{campaign_id}/fixtures/{fixture_id}/lineup"), Some("lineup-invalid-0001"),
        Some(json!({"formation":"5-5-0","starter_ids":[],"substitute_ids":[]}))).await;
    assert_eq!(invalid_status, StatusCode::BAD_REQUEST);

    let (duplicate_lineup_status, _) = call(
        app.clone(), "POST",
        &format!("/api/v1/campaigns/{campaign_id}/fixtures/{fixture_id}/lineup"),
        Some("lineup-duplicate-0001"),
        Some(json!({
            "formation":"4-4-2",
            "starter_ids":vec![expected_starters[0];11],
            "substitute_ids":expected_substitutes.clone()
        })),
    ).await;
    assert_eq!(duplicate_lineup_status, StatusCode::BAD_REQUEST,
        "a matchday player cannot occupy multiple lineup positions");

    let mut wrong_team_starters = expected_starters.clone();
    wrong_team_starters[0] = uuid::Uuid::new_v4();
    let (wrong_team_lineup_status, _) = call(
        app.clone(), "POST",
        &format!("/api/v1/campaigns/{campaign_id}/fixtures/{fixture_id}/lineup"),
        Some("lineup-wrong-team-player-0001"),
        Some(json!({
            "formation":"4-4-2",
            "starter_ids":wrong_team_starters,
            "substitute_ids":expected_substitutes.clone()
        })),
    ).await;
    assert_eq!(wrong_team_lineup_status, StatusCode::BAD_REQUEST,
        "a lineup cannot reference a player outside the controlled squad");

    // Simulate a late injury after the manager saved the lineup. The engine
    // must promote a same-position substitute rather than abort the fixture.
    let injured_starter = expected_starters[1];
    let promoted_substitute: uuid::Uuid = sqlx::query_scalar(
        "SELECT id FROM fd.players WHERE campaign_id=$1 AND team_id=$2 AND id=ANY($3) AND position='defender' ORDER BY shirt_number LIMIT 1")
        .bind(campaign_uuid).bind(team_id).bind(&expected_substitutes).fetch_one(&pool).await
        .expect("eligible defender on the bench");
    sqlx::query("UPDATE fd.players SET injured_until=$1 WHERE campaign_id=$2 AND id=$3")
        .bind(fixture_date).bind(campaign_uuid).bind(injured_starter).execute(&pool).await
        .expect("mark saved starter unavailable before kickoff");
    let (unavailable_lineup_status, _) = call(
        app.clone(), "POST",
        &format!("/api/v1/campaigns/{campaign_id}/fixtures/{fixture_id}/lineup"),
        Some("lineup-unavailable-player-0001"),
        Some(json!({
            "formation":"4-4-2",
            "starter_ids":expected_starters.clone(),
            "substitute_ids":expected_substitutes.clone()
        })),
    ).await;
    assert_eq!(unavailable_lineup_status, StatusCode::CONFLICT,
        "an injured starter cannot be saved for the upcoming fixture");
    sqlx::query("UPDATE fd.players SET injured_until=NULL WHERE campaign_id=$1 AND id=$2")
        .bind(campaign_uuid).bind(injured_starter).execute(&pool).await
        .expect("restore starter availability after save-validation assertion");

    // Concurrent, distinct valid saves must serialize at the fixture lock. The
    // final database state must be one full submission, never a mixed XI/bench.
    let concurrent_roster = sqlx::query_as::<_, (uuid::Uuid, String)>(
        "SELECT id,position FROM fd.players WHERE campaign_id=$1 AND team_id=$2 ORDER BY shirt_number")
        .bind(campaign_uuid).bind(team_id).fetch_all(&pool).await.expect("roster for concurrent lineup saves");
    let mut position_ids = std::collections::BTreeMap::<String, Vec<uuid::Uuid>>::new();
    for (id, position) in concurrent_roster {
        position_ids.entry(position).or_default().push(id);
    }
    let take_position = |position: &str, count: usize| {
        position_ids.get(position).cloned().unwrap_or_default().into_iter().take(count).collect::<Vec<_>>()
    };
    let concurrent_433_starters = [
        take_position("goalkeeper", 1), take_position("defender", 4),
        take_position("midfielder", 3), take_position("forward", 3),
    ].concat();
    assert_eq!(concurrent_433_starters.len(), 11);
    let concurrent_433_set: std::collections::HashSet<_> = concurrent_433_starters.iter().copied().collect();
    let concurrent_433_substitutes: Vec<_> = position_ids.values().flatten().copied()
        .filter(|id| !concurrent_433_set.contains(id)).take(7).collect();
    assert_eq!(concurrent_433_substitutes.len(), 7);
    let concurrent_433_payload = json!({
        "formation":"4-3-3",
        "starter_ids":concurrent_433_starters,
        "substitute_ids":concurrent_433_substitutes
    });
    let lineup_uri = format!("/api/v1/campaigns/{campaign_id}/fixtures/{fixture_id}/lineup");
    let (save_442, save_433) = tokio::join!(
        call(app.clone(), "POST", &lineup_uri,
            Some("lineup-race-442-0001"), Some(lineup_payload.clone())),
        call(app.clone(), "POST", &lineup_uri,
            Some("lineup-race-433-0001"), Some(concurrent_433_payload.clone()))
    );
    assert_eq!(save_442.0, StatusCode::OK, "concurrent 4-4-2 save: {}", save_442.1);
    assert_eq!(save_433.0, StatusCode::OK, "concurrent 4-3-3 save: {}", save_433.1);
    let concurrent_rows = sqlx::query_as::<_, (uuid::Uuid, String, String)>(
        "SELECT player_id,role,formation FROM fd.match_lineups WHERE campaign_id=$1 AND fixture_id=$2 AND team_id=$3 ORDER BY role,player_id")
        .bind(campaign_uuid).bind(fixture_id).bind(team_id).fetch_all(&pool).await.expect("final concurrent lineup rows");
    assert_eq!(concurrent_rows.len(), 18, "concurrent saves cannot leave a partial XI or bench");
    let committed_formation = concurrent_rows[0].2.as_str();
    assert!(committed_formation == "4-4-2" || committed_formation == "4-3-3");
    assert!(concurrent_rows.iter().all(|row| row.2 == committed_formation),
        "a fixture cannot contain mixed formation versions");
    let mut committed_starters: Vec<_> = concurrent_rows.iter().filter(|row| row.1 == "starter").map(|row| row.0).collect();
    let mut committed_substitutes: Vec<_> = concurrent_rows.iter().filter(|row| row.1 == "substitute").map(|row| row.0).collect();
    committed_starters.sort();
    committed_substitutes.sort();
    let mut expected_concurrent_starters: Vec<uuid::Uuid> = serde_json::from_value(
        if committed_formation == "4-4-2" { lineup_payload["starter_ids"].clone() } else { concurrent_433_payload["starter_ids"].clone() }
    ).expect("winning starting XI");
    let mut expected_concurrent_substitutes: Vec<uuid::Uuid> = serde_json::from_value(
        if committed_formation == "4-4-2" { lineup_payload["substitute_ids"].clone() } else { concurrent_433_payload["substitute_ids"].clone() }
    ).expect("winning bench");
    expected_concurrent_starters.sort();
    expected_concurrent_substitutes.sort();
    assert_eq!(committed_starters, expected_concurrent_starters);
    assert_eq!(committed_substitutes, expected_concurrent_substitutes);

    let (restore_lineup_status, _) = call(
        app.clone(), "POST",
        &format!("/api/v1/campaigns/{campaign_id}/fixtures/{fixture_id}/lineup"),
        Some("lineup-after-concurrency-01"), Some(lineup_payload.clone()),
    ).await;
    assert_eq!(restore_lineup_status, StatusCode::OK,
        "restore deterministic 4-4-2 after concurrency acceptance test");

    // A real-world injury may happen after a valid lineup was saved. Keep this
    // injury active through kickoff so advance_time must promote the persisted
    // same-position substitute rather than relying on a client-side edit.
    sqlx::query("UPDATE fd.players SET injured_until=$1 WHERE campaign_id=$2 AND id=$3")
        .bind(fixture_date).bind(campaign_uuid).bind(injured_starter)
        .execute(&pool).await.expect("injure saved starter after lineup acceptance");

    let other_owner_app = http::router(
        AppState {
            db: pool.clone(),
            verifier: Arc::new(FixedVerifier(owner_id + 1)),
        },
        "http://localhost:5173".parse().expect("origin"),
    );
    let (foreign_save_status, _) = call(
        other_owner_app.clone(), "POST",
        &format!("/api/v1/campaigns/{campaign_id}/fixtures/{fixture_id}/lineup"), Some("foreign-lineup-0001"),
        Some(json!({"formation":"4-3-3",
            "starter_ids":(0..11).map(|_| uuid::Uuid::new_v4()).collect::<Vec<_>>(),
            "substitute_ids":(0..7).map(|_| uuid::Uuid::new_v4()).collect::<Vec<_>>()})),
    ).await;
    assert_eq!(foreign_save_status, StatusCode::NOT_FOUND);

    let (foreign_status, _) = call(
        other_owner_app.clone(),
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}/squad"),
        None,
        None,
    ).await;
    assert_eq!(foreign_status, StatusCode::NOT_FOUND);

    let (heir_status, heir) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/heirs"),
        Some("heir-create-0001"),
        Some(json!({"name":"Jordan Morgan","age":16})),
    )
    .await;
    assert_eq!(heir_status, StatusCode::CREATED);
    let heir_id = heir["id"].as_str().expect("heir id");

    // Assign a real individual development plan, replay the command, then
    // advance the persisted game clock and verify PostgreSQL attributes/logs.
    let (training_player, training_before, training_potential, fatigue_before): (uuid::Uuid, i16, i16, i16) = sqlx::query_as(
        "SELECT id,LEAST(pace,shooting,passing,defending,physical,stamina),potential,fatigue FROM fd.players WHERE campaign_id=$1 AND team_id=$2 AND LEAST(pace,shooting,passing,defending,physical,stamina)<potential AND ((CASE WHEN pace=LEAST(pace,shooting,passing,defending,physical,stamina) THEN 1 ELSE 0 END)+(CASE WHEN shooting=LEAST(pace,shooting,passing,defending,physical,stamina) THEN 1 ELSE 0 END)+(CASE WHEN passing=LEAST(pace,shooting,passing,defending,physical,stamina) THEN 1 ELSE 0 END)+(CASE WHEN defending=LEAST(pace,shooting,passing,defending,physical,stamina) THEN 1 ELSE 0 END)+(CASE WHEN physical=LEAST(pace,shooting,passing,defending,physical,stamina) THEN 1 ELSE 0 END)+(CASE WHEN stamina=LEAST(pace,shooting,passing,defending,physical,stamina) THEN 1 ELSE 0 END))=1 AND injured_until IS NULL AND suspended_until IS NULL ORDER BY shirt_number LIMIT 1")
        .bind(campaign_uuid).bind(team_id).fetch_one(&pool).await.expect("player eligible for development");
    sqlx::query("UPDATE fd.players SET fatigue=30 WHERE campaign_id=$1 AND id=$2")
        .bind(campaign_uuid).bind(training_player).execute(&pool).await.expect("seed fatigue for lifecycle assertion");
    let training_payload=json!({"player_ids":[training_player],"focus":"balanced","intensity":80});
    let (training_status, training_result)=call(app.clone(),"POST",&format!("/api/v1/campaigns/{campaign_id}/training"),Some("training-plan-0001"),Some(training_payload.clone())).await;
    assert_eq!(training_status,StatusCode::OK,"training assignment: {training_result}");
    assert_eq!(training_result["assigned_players"],1);
    let (training_replay_status,training_replay)=call(app.clone(),"POST",&format!("/api/v1/campaigns/{campaign_id}/training"),Some("training-plan-0001"),Some(training_payload)).await;
    assert_eq!(training_replay_status,StatusCode::OK);
    assert_eq!(training_replay,training_result,"training assignment replay must not duplicate state");
    let (training_conflict_status, _) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/training"),
        Some("training-plan-0001"),
        Some(json!({"player_ids":[training_player],"focus":"balanced","intensity":60})),
    ).await;
    assert_eq!(
        training_conflict_status,
        StatusCode::CONFLICT,
        "a training idempotency key cannot be reused with a different intensity"
    );
    let (foreign_training_status,_) = call(other_owner_app.clone(),"POST",&format!("/api/v1/campaigns/{campaign_id}/training"),Some("foreign-training-0001"),Some(json!({"player_ids":[training_player],"focus":"balanced","intensity":80}))).await;
    assert_eq!(foreign_training_status,StatusCode::NOT_FOUND,"another owner cannot assign training to this campaign's players");
    let (invalid_training_status,_) = call(app.clone(),"POST",&format!("/api/v1/campaigns/{campaign_id}/training"),Some("invalid-training-0001"),Some(json!({"player_ids":[training_player],"focus":"telepathy","intensity":80}))).await;
    assert_eq!(invalid_training_status,StatusCode::BAD_REQUEST);
    let (invalid_intensity_status,_) = call(app.clone(),"POST",&format!("/api/v1/campaigns/{campaign_id}/training"),Some("invalid-training-intensity-high"),Some(json!({"player_ids":[training_player],"focus":"balanced","intensity":101}))).await;
    assert_eq!(invalid_intensity_status,StatusCode::BAD_REQUEST,"training intensity above 100 must be rejected");
    let (invalid_intensity_low_status,_) = call(app.clone(),"POST",&format!("/api/v1/campaigns/{campaign_id}/training"),Some("invalid-training-intensity-low"),Some(json!({"player_ids":[training_player],"focus":"balanced","intensity":19}))).await;
    assert_eq!(invalid_intensity_low_status,StatusCode::BAD_REQUEST,"non-recovery training intensity below 20 must be rejected");
    let (duplicate_training_player_status,_) = call(app.clone(),"POST",&format!("/api/v1/campaigns/{campaign_id}/training"),Some("duplicate-training-player"),Some(json!({"player_ids":[training_player,training_player],"focus":"balanced","intensity":80}))).await;
    assert_eq!(duplicate_training_player_status,StatusCode::BAD_REQUEST,"a player cannot receive the same training assignment twice in one command");
    let (empty_training_assignment_status,_) = call(app.clone(),"POST",&format!("/api/v1/campaigns/{campaign_id}/training"),Some("empty-training-assignment"),Some(json!({"player_ids":[],"focus":"balanced","intensity":80}))).await;
    assert_eq!(empty_training_assignment_status,StatusCode::BAD_REQUEST,"empty training assignments must be rejected");
    let outfield_player: uuid::Uuid = sqlx::query_scalar("SELECT id FROM fd.players WHERE campaign_id=$1 AND team_id=$2 AND position<>'goalkeeper' ORDER BY shirt_number LIMIT 1")
        .bind(campaign_uuid).bind(team_id).fetch_one(&pool).await.expect("outfield player for specialist restriction");
    let (wrong_specialist_status,_) = call(app.clone(),"POST",&format!("/api/v1/campaigns/{campaign_id}/training"),Some("invalid-goalkeeping-target"),Some(json!({"player_ids":[outfield_player],"focus":"goalkeeping","intensity":80}))).await;
    assert_eq!(wrong_specialist_status,StatusCode::NOT_FOUND,"goalkeeping focus must not be assigned to an outfield player");

    // Exercise atomic team-plan assignment: a failure for one player must
    // roll back all earlier upserts and the idempotency receipt.
    let team_player_ids: Vec<uuid::Uuid> = sqlx::query_scalar(
        "SELECT id FROM fd.players WHERE campaign_id=$1 AND team_id=$2 ORDER BY shirt_number")
        .bind(campaign_uuid).bind(team_id).fetch_all(&pool).await.expect("controlled team player IDs");
    assert_eq!(team_player_ids.len(), 19);
    let failing_training_player = *team_player_ids.last().expect("player to reject");
    let fail_training_plan_function = format!(
        "CREATE OR REPLACE FUNCTION fd.test_fail_training_plan_write() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.player_id = ''{failing_training_player}''::uuid THEN RAISE EXCEPTION ''injected training plan write failure''; END IF; RETURN NEW; END;'"
    );
    sqlx::query(&fail_training_plan_function).execute(&pool).await.expect("create training-plan failure trigger function");
    sqlx::query("CREATE TRIGGER fd_test_fail_training_plan_write BEFORE INSERT OR UPDATE ON fd.player_training_plans FOR EACH ROW EXECUTE FUNCTION fd.test_fail_training_plan_write()")
        .execute(&pool).await.expect("install training-plan failure trigger");
    let team_training_payload = json!({"player_ids":team_player_ids.clone(),"focus":"passing","intensity":80});
    let (failed_team_training_status, failed_team_training_body) = call(
        app.clone(), "POST",
        &format!("/api/v1/campaigns/{campaign_id}/training"),
        Some("training-rollback-0001"), Some(team_training_payload.clone()),
    ).await;
    assert_eq!(failed_team_training_status, StatusCode::INTERNAL_SERVER_ERROR,
        "an injected team-plan failure must abort every upsert: {failed_team_training_body}");
    sqlx::query("DROP TRIGGER fd_test_fail_training_plan_write ON fd.player_training_plans")
        .execute(&pool).await.expect("remove training-plan failure trigger");
    sqlx::query("DROP FUNCTION fd.test_fail_training_plan_write()")
        .execute(&pool).await.expect("remove training-plan failure trigger function");
    let plans_after_failure: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM fd.player_training_plans WHERE campaign_id=$1")
        .bind(campaign_uuid).fetch_one(&pool).await.expect("plan count after failed team assignment");
    assert_eq!(plans_after_failure, 1, "failed team assignment must not leave partial plans");
    let preserved_plan: (String, i16) = sqlx::query_as(
        "SELECT focus,intensity FROM fd.player_training_plans WHERE campaign_id=$1 AND player_id=$2")
        .bind(campaign_uuid).bind(training_player).fetch_one(&pool).await.expect("original individual plan after rollback");
    assert_eq!(preserved_plan, ("balanced".to_owned(),80), "failed team assignment must preserve the prior individual plan");

    // Retry the same idempotency key after removing the injected fault. All
    // 19 players must receive one committed plan, with no duplicate receipt.
    let (team_training_retry_status, team_training_retry) = call(
        app.clone(), "POST",
        &format!("/api/v1/campaigns/{campaign_id}/training"),
        Some("training-rollback-0001"), Some(team_training_payload),
    ).await;
    assert_eq!(team_training_retry_status, StatusCode::OK, "team training retry after rollback: {team_training_retry}");
    assert_eq!(team_training_retry["assigned_players"], 19);
    let committed_plan_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM fd.player_training_plans WHERE campaign_id=$1")
        .bind(campaign_uuid).fetch_one(&pool).await.expect("committed team plans");
    assert_eq!(committed_plan_count, 19);

    // Competing team assignments serialize on the campaign row. Both calls
    // succeed, but every player must have one consistent winner, never a mix.
    let passing_payload = json!({"player_ids":team_player_ids.clone(),"focus":"passing","intensity":80});
    let physical_payload = json!({"player_ids":team_player_ids.clone(),"focus":"physical","intensity":60});
    let training_uri = format!("/api/v1/campaigns/{campaign_id}/training");
    let (passing_result, physical_result) = tokio::join!(
        call(app.clone(), "POST", &training_uri,
            Some("training-race-passing-01"), Some(passing_payload)),
        call(app.clone(), "POST", &training_uri,
            Some("training-race-physical-01"), Some(physical_payload))
    );
    assert_eq!(passing_result.0, StatusCode::OK, "concurrent passing assignment: {}", passing_result.1);
    assert_eq!(physical_result.0, StatusCode::OK, "concurrent physical assignment: {}", physical_result.1);
    let concurrent_training = sqlx::query_as::<_, (i64, i64, i16, String, i16)>(
        "SELECT COUNT(*),COUNT(DISTINCT focus || ':' || intensity::text),MIN(intensity),MIN(focus),MAX(intensity) FROM fd.player_training_plans WHERE campaign_id=$1")
        .bind(campaign_uuid).fetch_one(&pool).await.expect("final concurrent training plan state");
    assert_eq!(concurrent_training.0, 19, "every controlled player must have one plan");
    assert_eq!(concurrent_training.1, 1, "concurrent team assignments must not interleave per player");
    let winning_focus: String = sqlx::query_scalar(
        "SELECT MIN(focus) FROM fd.player_training_plans WHERE campaign_id=$1")
        .bind(campaign_uuid).fetch_one(&pool).await.expect("winning concurrent training focus");
    assert!(winning_focus == "passing" || winning_focus == "physical");
    assert_eq!(concurrent_training.3, winning_focus);
    let expected_intensity = if winning_focus == "passing" { 80 } else { 60 };
    assert_eq!(concurrent_training.2, expected_intensity);
    assert_eq!(concurrent_training.4, expected_intensity);

    let (restore_individual_status, _) = call(
        app.clone(), "POST",
        &format!("/api/v1/campaigns/{campaign_id}/training"),
        Some("training-plan-restore-0001"),
        Some(json!({"player_ids":[training_player],"focus":"balanced","intensity":80})),
    ).await;
    assert_eq!(restore_individual_status, StatusCode::OK, "restore the individual training scenario after team-plan rollback coverage");

    // A failure while writing the daily training audit log must roll back
    // earlier fatigue/attribute updates and leave the calendar at the old date.
    let fail_training_player = training_player;
    let fail_training_function = format!(
        "CREATE OR REPLACE FUNCTION fd.test_fail_training_log_insert() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.player_id = ''{fail_training_player}''::uuid THEN RAISE EXCEPTION ''injected daily training log failure''; END IF; RETURN NEW; END;'"
    );
    sqlx::query(&fail_training_function).execute(&pool).await.expect("create training-log failure trigger function");
    sqlx::query("CREATE TRIGGER fd_test_fail_training_log_insert BEFORE INSERT ON fd.player_training_log FOR EACH ROW EXECUTE FUNCTION fd.test_fail_training_log_insert()")
        .execute(&pool).await.expect("install training-log failure trigger");
    let (failed_advance_status, failed_advance_body) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/time/advance"),
        Some("calendar-one-day-01"),
        Some(json!({"days":1})),
    ).await;
    assert_eq!(failed_advance_status, StatusCode::INTERNAL_SERVER_ERROR,
        "an injected daily log failure must abort the calendar transaction: {failed_advance_body}");
    sqlx::query("DROP TRIGGER fd_test_fail_training_log_insert ON fd.player_training_log")
        .execute(&pool).await.expect("remove training-log failure trigger");
    sqlx::query("DROP FUNCTION fd.test_fail_training_log_insert()")
        .execute(&pool).await.expect("remove training-log failure trigger function");
    let date_after_failed_advance: chrono::NaiveDate = sqlx::query_scalar(
        "SELECT game_date FROM fd.campaigns WHERE id=$1")
        .bind(campaign_uuid).fetch_one(&pool).await.expect("calendar date after failed transaction");
    assert_eq!(date_after_failed_advance, chrono::NaiveDate::from_ymd_opt(2026,1,1).expect("start date"),
        "failed advance must not move campaign time");
    let fatigue_after_failed_advance: i16 = sqlx::query_scalar(
        "SELECT fatigue FROM fd.players WHERE campaign_id=$1 AND id=$2")
        .bind(campaign_uuid).bind(training_player).fetch_one(&pool).await.expect("fatigue after failed transaction");
    assert_eq!(fatigue_after_failed_advance, 30, "failed advance must roll back passive recovery and training fatigue");
    let logs_after_failed_advance: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM fd.player_training_log WHERE campaign_id=$1 AND game_date=DATE '2026-01-02'")
        .bind(campaign_uuid).fetch_one(&pool).await.expect("training logs after failed transaction");
    assert_eq!(logs_after_failed_advance, 0, "failed advance must not leave partial daily training logs");

    // Reusing the same idempotency key after removing the injected failure must
    // commit exactly one day because the failed transaction left no receipt.
    let (one_day_status, one_day) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/time/advance"),
        Some("calendar-one-day-01"),
        Some(json!({"days":1})),
    )
    .await;
    assert_eq!(one_day_status, StatusCode::OK);
    assert_eq!(one_day["current_date"], "2026-01-02");
    assert_eq!(one_day["generated_events"], 0);
    let (calendar_replay_status, calendar_replay) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/time/advance"),
        Some("calendar-one-day-01"),
        Some(json!({"days":1})),
    ).await;
    assert_eq!(calendar_replay_status, StatusCode::OK);
    assert_eq!(
        calendar_replay,
        one_day,
        "replaying a calendar command must return its original result without advancing time twice"
    );
    let (calendar_conflict_status, _) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/time/advance"),
        Some("calendar-one-day-01"),
        Some(json!({"days":2})),
    ).await;
    assert_eq!(
        calendar_conflict_status,
        StatusCode::CONFLICT,
        "a calendar idempotency key cannot be reused with a different number of days"
    );
    let (training_after, fatigue_after): (i16,i16)=sqlx::query_as(
        "SELECT LEAST(pace,shooting,passing,defending,physical,stamina),fatigue FROM fd.players WHERE campaign_id=$1 AND id=$2")
        .bind(campaign_uuid).bind(training_player).fetch_one(&pool).await.expect("persisted trained player");
    assert!(training_after>training_before,"daily training must improve a real PostgreSQL attribute without exceeding potential {training_potential}");
    assert!(training_after<=training_potential);
    assert!((0..=100).contains(&fatigue_after));
    let training_log_count:i64=sqlx::query_scalar("SELECT COUNT(*) FROM fd.player_training_log WHERE campaign_id=$1 AND player_id=$2 AND game_date=DATE '2026-01-02'")
        .bind(campaign_uuid).bind(training_player).fetch_one(&pool).await.expect("training audit log");
    assert_eq!(training_log_count,1,"one daily training outcome must be persisted exactly once");
    let training_fatigue_delta:i16=sqlx::query_scalar("SELECT fatigue_delta FROM fd.player_training_log WHERE campaign_id=$1 AND player_id=$2 AND game_date=DATE '2026-01-02'")
        .bind(campaign_uuid).bind(training_player).fetch_one(&pool).await.expect("training fatigue delta");
    assert_eq!(training_fatigue_delta,8,"intensity 80 must persist its eight-point fatigue load");
    let improved_attribute:String=sqlx::query_scalar("SELECT improved_attribute FROM fd.player_training_log WHERE campaign_id=$1 AND player_id=$2 AND game_date=DATE '2026-01-02'")
        .bind(campaign_uuid).bind(training_player).fetch_one(&pool).await.expect("exact improved attribute");
    assert!(["pace","shooting","passing","defending","physical","stamina"].contains(&improved_attribute.as_str()),"the log must name the actual improved attribute, not the training focus");
    let (training_focus,training_intensity):(Option<String>,Option<i16>)=sqlx::query_as("SELECT focus,intensity FROM fd.player_training_plans WHERE campaign_id=$1 AND player_id=$2")
        .bind(campaign_uuid).bind(training_player).fetch_one(&pool).await.expect("persisted training plan");
    assert_eq!((training_focus,training_intensity),(Some("balanced".to_owned()),Some(80)));
    let (squad_after_training_status,squad_after_training)=call(app.clone(),"GET",&format!("/api/v1/campaigns/{campaign_id}/squad"),None,None).await;
    assert_eq!(squad_after_training_status,StatusCode::OK);
    let trained_player_view=squad_after_training["players"].as_array().unwrap().iter().find(|player|player["id"]==training_player.to_string()).expect("training state visible in squad API");
    assert_eq!(trained_player_view["training_focus"],"balanced");
    assert_eq!(trained_player_view["training_intensity"],80);
    let _ = fatigue_before;

    // Prove committed campaign state survives a new service instance and a
    // separate PostgreSQL connection pool, not only a same-pool API reload.
    let fresh_pool = PgPoolOptions::new()
        .max_connections(5)
        .connect(&database_url)
        .await
        .expect("fresh persistence-check pool");
    let fresh_app = http::router(
        AppState {
            db: fresh_pool.clone(),
            verifier: Arc::new(FixedVerifier(owner_id)),
        },
        "http://localhost:5173".parse().expect("origin"),
    );

    let (fresh_campaign_status, fresh_campaign) = call(
        fresh_app.clone(),
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}"),
        None,
        None,
    )
    .await;
    assert_eq!(
        fresh_campaign_status,
        StatusCode::OK,
        "fresh API instance must restore the campaign: {fresh_campaign}"
    );
    assert_eq!(fresh_campaign["campaign"]["status"], "active");
    assert_eq!(
        fresh_campaign["campaign"]["game_date"],
        "2026-01-02",
        "the committed calendar date must survive a new pool and router"
    );

    let (fresh_squad_status, fresh_squad) = call(
        fresh_app.clone(),
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}/squad"),
        None,
        None,
    )
    .await;
    assert_eq!(
        fresh_squad_status,
        StatusCode::OK,
        "fresh API instance must restore the squad: {fresh_squad}"
    );
    assert_eq!(fresh_squad["formation"], "4-4-2");
    assert_eq!(fresh_squad["next_fixture_id"], fixture_id.to_string());
    let fresh_starters: Vec<uuid::Uuid> =
        serde_json::from_value(fresh_squad["starter_ids"].clone())
            .expect("fresh pool restored starter IDs");
    let fresh_substitutes: Vec<uuid::Uuid> =
        serde_json::from_value(fresh_squad["substitute_ids"].clone())
            .expect("fresh pool restored substitute IDs");
    assert_eq!(
        fresh_starters, expected_starters,
        "the saved fixture starters must reload from PostgreSQL"
    );
    assert_eq!(
        fresh_substitutes, expected_substitutes,
        "the saved fixture substitutes must reload from PostgreSQL"
    );
    let fresh_training_player = fresh_squad["players"]
        .as_array()
        .expect("fresh squad players")
        .iter()
        .find(|player| player["id"] == training_player.to_string())
        .expect("trained player in fresh squad response");
    assert_eq!(
        fresh_training_player["training_focus"],
        "balanced",
        "the saved training focus must reload from PostgreSQL"
    );
    assert_eq!(
        fresh_training_player["training_intensity"],
        80,
        "the saved training intensity must reload from PostgreSQL"
    );

    let foreign_fresh_app = http::router(
        AppState {
            db: fresh_pool.clone(),
            verifier: Arc::new(FixedVerifier(owner_id + 1)),
        },
        "http://localhost:5173".parse().expect("origin"),
    );
    let (foreign_fresh_campaign_status, _) = call(
        foreign_fresh_app.clone(),
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}"),
        None,
        None,
    )
    .await;
    assert_eq!(
        foreign_fresh_campaign_status,
        StatusCode::NOT_FOUND,
        "a new service instance must retain campaign-owner isolation"
    );
    let (foreign_fresh_squad_status, _) = call(
        foreign_fresh_app,
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}/squad"),
        None,
        None,
    )
    .await;
    assert_eq!(
        foreign_fresh_squad_status,
        StatusCode::NOT_FOUND,
        "a new service instance must not expose another owner's squad"
    );
    fresh_pool.close().await;

    // A world incident is separate from the legacy calendar inbox. Exercise
    // the authenticated API, persist the player's choice, then verify that
    // the delayed NPC/news reaction is materialized by a later time tick.
    let (world_status, world_events) = call(
        app.clone(),
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}/world/events"),
        None,
        None,
    )
    .await;
    assert_eq!(world_status, StatusCode::OK);
    let incident = world_events
        .as_array()
        .expect("world event feed")
        .iter()
        .find(|event| event["event_type"] == "theft_near_club")
        .expect("scheduled world incident");
    let world_event_id = incident["id"].as_str().expect("world event id");
    let (response_status, response) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/world/events/{world_event_id}/respond"),
        Some("world-response-0001"),
        Some(json!({"response":"help"})),
    )
    .await;
    assert_eq!(response_status, StatusCode::OK);
    assert_eq!(response["status"], "resolved");
    assert_eq!(response["scheduled_reaction"], "local_news_follow_up");
    assert_eq!(response["witness_count"], 2);
    assert_eq!(
        response["immediate_reactions"],
        json!(["VictimTrustsPlayer", "WitnessSharesIntervention"])
    );
    assert_eq!(
        response["scheduled_reactions"],
        json!(["local_news_follow_up"])
    );
    let (replay_status, replayed_response) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/world/events/{world_event_id}/respond"),
        Some("world-response-0001"),
        Some(json!({"response":"help"})),
    )
    .await;
    assert_eq!(replay_status, StatusCode::OK);
    assert_eq!(replayed_response, response);

    let (recovery_status,recovery_result)=call(app.clone(),"POST",&format!("/api/v1/campaigns/{campaign_id}/training"),Some("training-recovery-0001"),Some(json!({"player_ids":[training_player],"focus":"recovery","intensity":0}))).await;
    assert_eq!(recovery_status,StatusCode::OK,"recovery assignment: {recovery_result}");
    assert_eq!(recovery_result["focus"],"recovery");

    let (tick_status, tick) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/time/advance"),
        Some("calendar-tick-0001"),
        Some(json!({"days":6})),
    )
    .await;
    assert_eq!(tick_status, StatusCode::OK);
    assert_eq!(tick["from_date"], "2026-01-02");
    assert_eq!(tick["current_date"], "2026-01-08");
    assert_eq!(tick["generated_events"], 4);
    let recovery_days:i64=sqlx::query_scalar("SELECT COUNT(*) FROM fd.player_training_log WHERE campaign_id=$1 AND player_id=$2 AND game_date BETWEEN DATE '2026-01-03' AND DATE '2026-01-08' AND focus='recovery'")
        .bind(campaign_uuid).bind(training_player).fetch_one(&pool).await.expect("daily recovery log");
    assert_eq!(recovery_days,6,"recovery plan must execute once per in-game day");
    let recovery_delta:i16=sqlx::query_scalar("SELECT fatigue_delta FROM fd.player_training_log WHERE campaign_id=$1 AND player_id=$2 AND game_date=DATE '2026-01-03'")
        .bind(campaign_uuid).bind(training_player).fetch_one(&pool).await.expect("first recovery delta");
    assert_eq!(recovery_delta,-8,"recovery plan must apply eight additional fatigue points after passive recovery");
    let recovered_fatigue:i16=sqlx::query_scalar("SELECT fatigue FROM fd.players WHERE campaign_id=$1 AND id=$2")
        .bind(campaign_uuid).bind(training_player).fetch_one(&pool).await.expect("recovered player fatigue");
    assert_eq!(recovered_fatigue,0,"daily recovery must persist fatigue reduction");
    let played_status: String = sqlx::query_scalar("SELECT status FROM fd.season_fixtures WHERE id=$1 AND campaign_id=$2")
        .bind(fixture_id).bind(campaign_uuid).fetch_one(&pool).await.expect("played fixture status");
    assert_eq!(played_status, "played", "the match engine must consume the fixture-specific 4-4-2");
    let selected_starters_used: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM fd.player_match_stats WHERE campaign_id=$1 AND fixture_id=$2 AND player_id=ANY($3) AND started=true")
        .bind(campaign_uuid).bind(fixture_id).bind(&expected_starters).fetch_one(&pool).await.expect("persisted selected starter stats");
    assert_eq!(selected_starters_used, 10, "the unavailable saved starter must not start");
    let total_starters: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM fd.player_match_stats WHERE campaign_id=$1 AND fixture_id=$2 AND team_id=$3 AND started=true")
        .bind(campaign_uuid).bind(fixture_id).bind(team_id).fetch_one(&pool).await.expect("persisted controlled-team starting XI");
    assert_eq!(total_starters, 11, "the engine must promote an eligible substitute to preserve an XI");
    let promoted_started: bool = sqlx::query_scalar("SELECT started FROM fd.player_match_stats WHERE campaign_id=$1 AND fixture_id=$2 AND player_id=$3")
        .bind(campaign_uuid).bind(fixture_id).bind(promoted_substitute).fetch_one(&pool).await.expect("promoted substitute match stats");
    assert!(promoted_started, "same-position substitute must be promoted before kickoff");

    let (follow_up_status, follow_up_events) = call(
        app.clone(),
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}/world/events"),
        None,
        None,
    )
    .await;
    assert_eq!(follow_up_status, StatusCode::OK);
    let follow_up = follow_up_events
        .as_array()
        .expect("world event feed")
        .iter()
        .find(|event| event["event_type"] == "news_follow_up")
        .expect("delayed NPC reaction");
    assert_eq!(follow_up["parent_event_id"], world_event_id);

    let (events_status, events) = call(
        app.clone(),
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}/events"),
        None,
        None,
    )
    .await;
    assert_eq!(events_status, StatusCode::OK);
    assert_eq!(events.as_array().expect("event inbox").len(), 7);

    let match_review = events
        .as_array()
        .expect("event inbox")
        .iter()
        .find(|event| event["event_type"] == "match_board_review")
        .expect("player match must create a contextual board decision");
    assert!(
        match_review["body"]
            .as_str()
            .unwrap_or_default()
            .contains("Northbridge United")
    );
    assert_eq!(
        match_review["choices"]
            .as_array()
            .expect("match review choices")
            .len(),
        2
    );
    assert!(
        match_review["title"]
            .as_str()
            .unwrap_or_default()
            .contains("Решение после матча")
    );
    let match_review_id = match_review["id"].as_str().expect("match review id");
    let match_review_choice = match_review["choices"][0]["id"]
        .as_str()
        .expect("match review choice");
    let match_review_effect = match_review["choices"][0]["effect"]
        .as_str()
        .expect("match review effect");

    let campaign_uuid = uuid::Uuid::parse_str(campaign_id).expect("campaign UUID");
    let club_reputation_before: i32 =
        sqlx::query_scalar("SELECT reputation FROM fd.clubs WHERE campaign_id=$1")
            .bind(campaign_uuid)
            .fetch_one(&pool)
            .await
            .expect("club reputation before match decision");
    let dynasty_prestige_before: i32 =
        sqlx::query_scalar("SELECT prestige FROM fd.dynasties WHERE campaign_id=$1")
            .bind(campaign_uuid)
            .fetch_one(&pool)
            .await
            .expect("dynasty prestige before match decision");
    let (match_review_status, match_review_result) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/events/{match_review_id}/resolve"),
        Some("match-review-choice-01"),
        Some(json!({"choice_id": match_review_choice})),
    )
    .await;
    assert_eq!(match_review_status, StatusCode::OK);
    assert_eq!(match_review_result["status"], "resolved");
    let (match_review_replay_status, match_review_replay) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/events/{match_review_id}/resolve"),
        Some("match-review-choice-01"),
        Some(json!({"choice_id": match_review_choice})),
    )
    .await;
    assert_eq!(match_review_replay_status, StatusCode::OK);
    assert_eq!(match_review_replay, match_review_result);
    let club_reputation_after: i32 =
        sqlx::query_scalar("SELECT reputation FROM fd.clubs WHERE campaign_id=$1")
            .bind(campaign_uuid)
            .fetch_one(&pool)
            .await
            .expect("club reputation after match decision");
    let dynasty_prestige_after: i32 =
        sqlx::query_scalar("SELECT prestige FROM fd.dynasties WHERE campaign_id=$1")
            .bind(campaign_uuid)
            .fetch_one(&pool)
            .await
            .expect("dynasty prestige after match decision");
    match match_review_effect {
        "club_reputation" => {
            assert_eq!(club_reputation_after, (club_reputation_before + 1).min(100));
            assert_eq!(dynasty_prestige_after, dynasty_prestige_before);
        }
        "club_reputation_2" => {
            assert_eq!(club_reputation_after, (club_reputation_before + 2).min(100));
            assert_eq!(dynasty_prestige_after, dynasty_prestige_before);
        }
        "club_reputation_minus_1" => {
            assert_eq!(club_reputation_after, (club_reputation_before - 1).max(0));
            assert_eq!(dynasty_prestige_after, dynasty_prestige_before);
        }
        "dynasty_prestige" => {
            assert_eq!(dynasty_prestige_after, dynasty_prestige_before + 1);
            assert_eq!(club_reputation_after, club_reputation_before);
        }
        "dynasty_prestige_2" => {
            assert_eq!(dynasty_prestige_after, dynasty_prestige_before + 2);
            assert_eq!(club_reputation_after, club_reputation_before);
        }
        other => panic!("unexpected match decision effect: {other}"),
    }

    sqlx::query("UPDATE fd.clubs SET reputation=0 WHERE campaign_id=$1")
        .bind(campaign_uuid)
        .execute(&pool)
        .await
        .expect("set reputation floor fixture");
    sqlx::query(
        "INSERT INTO fd.game_events(campaign_id,event_key,event_type,title,body,game_date,expires_on,priority,choices)
         VALUES($1,'test-match-board-minus-one','match_board_review','Test board decision','Test floor behavior','2026-01-08','2026-01-15',80,$2)",
    )
    .bind(campaign_uuid)
    .bind(json!([
        {
            "id": "decrease",
            "label": "Decrease reputation",
            "effect": "club_reputation_minus_1"
        }
    ]))
    .execute(&pool)
    .await
    .expect("insert minus-one effect fixture");
    let minus_one_event_id: uuid::Uuid = sqlx::query_scalar(
        "SELECT id FROM fd.game_events WHERE campaign_id=$1 AND event_key='test-match-board-minus-one'",
    )
    .bind(campaign_uuid)
    .fetch_one(&pool)
    .await
    .expect("minus-one event id");
    let (minus_one_status, minus_one_result) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/events/{minus_one_event_id}/resolve"),
        Some("match-review-minus-1-01"),
        Some(json!({"choice_id": "decrease"})),
    )
    .await;
    assert_eq!(minus_one_status, StatusCode::OK);
    assert_eq!(
        minus_one_result["resolution"]["outcome"],
        "club_reputation_decreased_by_one"
    );
    let (minus_one_replay_status, minus_one_replay) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/events/{minus_one_event_id}/resolve"),
        Some("match-review-minus-1-01"),
        Some(json!({"choice_id": "decrease"})),
    )
    .await;
    assert_eq!(minus_one_replay_status, StatusCode::OK);
    assert_eq!(minus_one_replay, minus_one_result);
    let reputation_floor: i32 =
        sqlx::query_scalar("SELECT reputation FROM fd.clubs WHERE campaign_id=$1")
            .bind(campaign_uuid)
            .fetch_one(&pool)
            .await
            .expect("reputation floor");
    assert_eq!(reputation_floor, 0);

    let event_id = events
        .as_array()
        .expect("event inbox")
        .iter()
        .find(|event| event["event_type"] == "club_weekly_review")
        .expect("weekly review event")["id"]
        .as_str()
        .expect("event id");

    let (resolve_status, resolved) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/events/{event_id}/resolve"),
        Some("event-choice-0001"),
        Some(json!({"choice_id":"reputation"})),
    )
    .await;
    assert_eq!(resolve_status, StatusCode::OK);
    assert_eq!(resolved["status"], "resolved");

    let (resolved_events_status, resolved_events) = call(
        app.clone(),
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}/events"),
        None,
        None,
    )
    .await;
    assert_eq!(resolved_events_status, StatusCode::OK);
    assert_eq!(
        resolved_events
            .as_array()
            .expect("event inbox")
            .iter()
            .find(|event| event["id"] == event_id)
            .expect("resolved event")["status"],
        "resolved"
    );

    let (season_status, season) = call(
        app.clone(),
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}/season"),
        None,
        None,
    )
    .await;
    assert_eq!(season_status, StatusCode::OK);
    assert_eq!(season["fixtures"].as_array().expect("fixtures").len(), 12);
    assert_eq!(season["fixtures"][0]["match_date"], "2026-01-03");
    assert_eq!(
        season["fixtures"]
            .as_array()
            .expect("fixtures")
            .iter()
            .filter(|fixture| fixture["status"] == "played")
            .count(),
        2
    );

    let played_fixture = season["fixtures"].as_array().expect("fixtures").iter()
        .find(|fixture| fixture["status"] == "played").expect("played fixture");
    let fixture_id = played_fixture["id"].as_str().expect("fixture id");
    let (report_status, report) = call(
        app.clone(),
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}/fixtures/{fixture_id}"),
        None,
        None,
    ).await;
    assert_eq!(report_status, StatusCode::OK);
    let match_events = report["events"].as_array().expect("persisted match events");
    let goal_events: Vec<_> = match_events.iter().filter(|event| event["event_type"] == "goal").collect();
    let expected_goals = played_fixture["home_goals"].as_i64().unwrap()
        + played_fixture["away_goals"].as_i64().unwrap();
    assert_eq!(goal_events.len() as i64, expected_goals);
    assert!(goal_events.iter().all(|event| event["player_name"].is_string()));
    assert_eq!(match_events.iter().filter(|event| event["event_type"] == "substitution").count(), 6);
    assert!(match_events.iter().filter(|event| event["event_type"] == "substitution")
        .all(|event| event["player_name"].is_string() && event["related_player_name"].is_string()));
    let fixture_uuid=uuid::Uuid::parse_str(fixture_id).expect("fixture UUID");
    let persisted_goals:i64=sqlx::query_scalar(
        "SELECT COALESCE(SUM(goals),0)::bigint FROM fd.player_match_stats WHERE campaign_id=$1 AND fixture_id=$2"
    ).bind(uuid::Uuid::parse_str(campaign_id).expect("campaign UUID")).bind(fixture_uuid)
        .fetch_one(&pool).await.expect("player match goal stats");
    assert_eq!(persisted_goals,expected_goals);
    let appearance_count:i64=sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM fd.player_match_stats WHERE campaign_id=$1 AND fixture_id=$2 AND minutes_played>0"
    ).bind(uuid::Uuid::parse_str(campaign_id).expect("campaign UUID")).bind(fixture_uuid)
        .fetch_one(&pool).await.expect("player match appearances");
    assert!(appearance_count>=11);

    let (sponsor_tick_status, sponsor_tick) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/time/advance"),
        Some("calendar-sponsor-tick"),
        Some(json!({"days":4})),
    )
    .await;
    assert_eq!(sponsor_tick_status, StatusCode::OK);
    assert_eq!(sponsor_tick["current_date"], "2026-01-12");
    assert_eq!(sponsor_tick["generated_events"], 4);
    // The only event whose deadline could have elapsed was explicitly resolved above.
    assert_eq!(sponsor_tick["expired_events"], 0);

    let (sponsor_events_status, sponsor_events) = call(
        app.clone(),
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}/events"),
        None,
        None,
    )
    .await;
    assert_eq!(sponsor_events_status, StatusCode::OK);
    let sponsor_event_id = sponsor_events
        .as_array()
        .expect("event inbox")
        .iter()
        .find(|event| event["event_type"] == "sponsor_approach")
        .expect("sponsor event")["id"]
        .as_str()
        .expect("sponsor event id");
    let (sponsor_choice_status, sponsor_choice) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/events/{sponsor_event_id}/resolve"),
        Some("sponsor-cash-choice-01"),
        Some(json!({"choice_id":"sponsor_cash"})),
    )
    .await;
    assert_eq!(sponsor_choice_status, StatusCode::OK);
    assert_eq!(sponsor_choice["status"], "resolved");

    let (cash_status, cash_view) = call(
        app.clone(),
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}"),
        None,
        None,
    )
    .await;
    assert_eq!(cash_status, StatusCode::OK);
    let cash_total: i64 = cash_view["cash_accounts"]
        .as_array()
        .expect("cash accounts")
        .iter()
        .map(|account| account["balance_minor"].as_i64().expect("cash balance"))
        .sum();
    assert_eq!(cash_total, 3_525_000_000);

    let (month_status, month) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/time/advance"),
        Some("calendar-month-0001"),
        Some(json!({"days":26})),
    )
    .await;
    assert_eq!(month_status, StatusCode::OK);
    assert_eq!(month["current_date"], "2026-02-07");
    assert_eq!(month["generated_events"], 15);
    assert_eq!(month["expired_events"], 8);

    let (final_season_status, final_season) = call(
        app.clone(),
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}/season"),
        None,
        None,
    )
    .await;
    assert_eq!(final_season_status, StatusCode::OK);
    assert_eq!(
        final_season["fixtures"]
            .as_array()
            .expect("final fixtures")
            .iter()
            .filter(|fixture| fixture["status"] == "played")
            .count(),
        12
    );

    let (expired_list_status, expired_list) = call(
        app.clone(),
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}/events"),
        None,
        None,
    )
    .await;
    assert_eq!(expired_list_status, StatusCode::OK);
    let expired_event_id = expired_list
        .as_array()
        .expect("event inbox")
        .iter()
        .find(|event| event["status"] == "expired")
        .expect("expired weekly event")["id"]
        .as_str()
        .expect("expired event id");
    let (expired_resolve_status, _) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/events/{expired_event_id}/resolve"),
        Some("expired-event-choice-01"),
        Some(json!({"choice_id":"reputation"})),
    )
    .await;
    assert_eq!(expired_resolve_status, StatusCode::CONFLICT);

    let (legacy_status, _) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/advance"),
        Some("legacy-disabled-0001"),
        Some(json!({"years":1})),
    )
    .await;
    assert_eq!(legacy_status, StatusCode::CONFLICT);

    // Put the founder five years below the deterministic death boundary, then
    // request ten years: the simulation must stop exactly at age 90.
    let mut boundary_tx = pool.begin().await.expect("boundary transaction");
    sqlx::query("SET LOCAL ROLE fd_runtime")
        .execute(&mut *boundary_tx)
        .await
        .expect("set runtime role for boundary fixture");
    sqlx::query("SELECT set_config('fd.telegram_id', $1, true)")
        .bind(owner_id.to_string())
        .execute(&mut *boundary_tx)
        .await
        .expect("set owner scope for boundary fixture");
    sqlx::query(
        "UPDATE fd.characters SET age=89 WHERE id=(SELECT founder_character_id FROM fd.campaigns WHERE id=$1)",
    )
    .bind(uuid::Uuid::parse_str(campaign_id).expect("campaign UUID"))
    .execute(&mut *boundary_tx)
    .await
    .expect("prepare founder age boundary");
    sqlx::query("UPDATE fd.characters SET age=40 WHERE id=$2 AND campaign_id=$1")
        .bind(uuid::Uuid::parse_str(campaign_id).expect("campaign UUID"))
        .bind(uuid::Uuid::parse_str(heir_id).expect("heir UUID"))
        .execute(&mut *boundary_tx)
        .await
        .expect("prepare eligible heir");
    sqlx::query(
        "UPDATE fd.campaigns SET game_date=DATE '2026-12-31',current_year=2026 WHERE id=$1",
    )
    .bind(uuid::Uuid::parse_str(campaign_id).expect("campaign UUID"))
    .execute(&mut *boundary_tx)
    .await
    .expect("set calendar before birthday");
    boundary_tx.commit().await.expect("commit boundary fixture");
    let (last_advance_status, last_advance) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/time/advance"),
        Some("calendar-boundary-0001"),
        Some(json!({"days":1})),
    )
    .await;
    assert_eq!(last_advance_status, StatusCode::OK);
    assert_eq!(last_advance["current_date"], "2027-01-01");
    assert_eq!(last_advance["player_age"], 90);
    assert_eq!(last_advance["current_year"], 2027);
    assert_eq!(last_advance["status"], "succession_pending");

    let (preview_status, candidates) = call(
        app.clone(),
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}/succession/preview"),
        None,
        None,
    )
    .await;
    assert_eq!(preview_status, StatusCode::OK);
    assert_eq!(candidates[0]["id"], heir_id);

    let (succession_status, succession) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/succession"),
        Some("succession-0001"),
        Some(json!({"heir_id":heir_id})),
    )
    .await;
    assert_eq!(succession_status, StatusCode::OK);
    assert_eq!(succession["heir_id"], heir_id);

    let (replay_succession_status, replay_succession) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/succession"),
        Some("succession-0001"),
        Some(json!({"heir_id":heir_id})),
    )
    .await;
    assert_eq!(replay_succession_status, StatusCode::OK);
    assert_eq!(replay_succession, succession);

    let other_state = AppState {
        db: pool.clone(),
        verifier: Arc::new(FixedVerifier(owner_id + 1)),
    };
    let other_app = http::router(
        other_state,
        "http://localhost:5173".parse().expect("origin"),
    );
    let (other_owner_status, _) = call(
        other_app,
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}"),
        None,
        None,
    )
    .await;
    assert_eq!(other_owner_status, StatusCode::NOT_FOUND);

    let (detail_status, detail) = call(
        app.clone(),
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}"),
        None,
        None,
    )
    .await;
    assert_eq!(detail_status, StatusCode::OK);
    assert_eq!(detail["campaign"]["status"], "active");
    assert_eq!(detail["player_character_id"], heir_id);
    assert_eq!(detail["dynasty"]["head_character_id"], heir_id);
    assert_eq!(
        detail["characters"]
            .as_array()
            .expect("characters")
            .iter()
            .find(|person| person["id"] == heir_id)
            .expect("new dynasty head")["is_heir"],
        false
    );
    assert_eq!(
        detail["characters"].as_array().expect("characters").len(),
        2
    );
    assert_eq!(
        detail["cash_accounts"]
            .as_array()
            .expect("cash accounts")
            .len(),
        2
    );

    let (grandchild_status, grandchild) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/heirs"),
        Some("grandchild-create-0001"),
        Some(json!({"name":"Casey Morgan","age":18})),
    )
    .await;
    assert_eq!(grandchild_status, StatusCode::CREATED);
    let grandchild_id = grandchild["id"].as_str().expect("grandchild id");

    let mut second_boundary_tx = pool.begin().await.expect("second boundary transaction");
    sqlx::query("SET LOCAL ROLE fd_runtime")
        .execute(&mut *second_boundary_tx)
        .await
        .expect("set runtime role for second boundary fixture");
    sqlx::query("SELECT set_config('fd.telegram_id', $1, true)")
        .bind(owner_id.to_string())
        .execute(&mut *second_boundary_tx)
        .await
        .expect("set owner scope for second boundary fixture");
    sqlx::query("UPDATE fd.characters SET age=89 WHERE id=(SELECT player_character_id FROM fd.campaigns WHERE id=$1)")
        .bind(uuid::Uuid::parse_str(campaign_id).expect("campaign UUID"))
        .execute(&mut *second_boundary_tx)
        .await
        .expect("prepare second founder age boundary");
    sqlx::query(
        "UPDATE fd.campaigns SET game_date=DATE '2027-12-31',current_year=2027 WHERE id=$1",
    )
    .bind(uuid::Uuid::parse_str(campaign_id).expect("campaign UUID"))
    .execute(&mut *second_boundary_tx)
    .await
    .expect("set second calendar boundary");
    second_boundary_tx
        .commit()
        .await
        .expect("commit second boundary fixture");
    let (second_advance_status, second_advance) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/time/advance"),
        Some("second-calendar-boundary-01"),
        Some(json!({"days":1})),
    )
    .await;
    assert_eq!(second_advance_status, StatusCode::OK);
    assert_eq!(second_advance["current_date"], "2028-01-01");
    assert_eq!(second_advance["status"], "succession_pending");
    assert_eq!(second_advance["player_age"], 90);

    let (second_preview_status, second_candidates) = call(
        app.clone(),
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}/succession/preview"),
        None,
        None,
    )
    .await;
    assert_eq!(second_preview_status, StatusCode::OK);
    assert_eq!(second_candidates[0]["id"], grandchild_id);

    let (second_succession_status, second_succession) = call(
        app.clone(),
        "POST",
        &format!("/api/v1/campaigns/{campaign_id}/succession"),
        Some("second-succession-0001"),
        Some(json!({"heir_id":grandchild_id})),
    )
    .await;
    assert_eq!(second_succession_status, StatusCode::OK);
    assert_eq!(second_succession["heir_id"], grandchild_id);

    let (second_detail_status, second_detail) = call(
        app.clone(),
        "GET",
        &format!("/api/v1/campaigns/{campaign_id}"),
        None,
        None,
    )
    .await;
    assert_eq!(second_detail_status, StatusCode::OK);
    assert_eq!(second_detail["player_character_id"], grandchild_id);
    assert_eq!(second_detail["dynasty"]["head_character_id"], grandchild_id);
    assert_eq!(
        second_detail["characters"]
            .as_array()
            .expect("three generations")
            .iter()
            .find(|person| person["id"] == grandchild_id)
            .expect("current dynasty head")["is_heir"],
        false
    );
    assert_eq!(
        second_detail["characters"]
            .as_array()
            .expect("three generations")
            .len(),
        3
    );

    pool.close().await;
}
