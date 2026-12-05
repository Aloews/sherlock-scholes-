#![forbid(unsafe_code)]

use reqwest::Client;
use serde_json::{Value, json};
use std::{env, error::Error, time::Duration};

type BoxError = Box<dyn Error + Send + Sync>;

fn normalize_rpc_response(value: Value) -> Value {
    match value {
        Value::Array(rows) if !rows.is_empty() => rows.into_iter().next().unwrap(),
        other => other,
    }
}

fn rpc_endpoint(base_url: &str, function: &str) -> String {
    format!(
        "{}/rest/v1/rpc/{function}",
        base_url.trim_end_matches('/')
    )
}

async fn call_rpc(
    client: &Client,
    base_url: &str,
    key: &str,
    function: &str,
) -> Result<Value, BoxError> {
    let endpoint = rpc_endpoint(base_url, function);
    let response = client
        .post(endpoint)
        .header("apikey", key)
        .bearer_auth(key)
        .header("Content-Type", "application/json")
        .json(&json!({}))
        .send()
        .await?;

    let status = response.status();
    if !status.is_success() {
        return Err(format!("{function} failed with HTTP {status}").into());
    }

    Ok(normalize_rpc_response(response.json().await?))
}

#[tokio::main]
async fn main() -> Result<(), BoxError> {
    let base_url = env::var("SUPABASE_URL")
        .map_err(|_| "SUPABASE_URL is required")?;
    let key = env::var("SUPABASE_SERVICE_KEY")
        .or_else(|_| env::var("SUPABASE_KEY"))
        .map_err(|_| "SUPABASE_SERVICE_KEY or SUPABASE_KEY is required")?;

    let client = Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent("SherlockScholesRustPaperBankroll/1.0")
        .build()?;

    // Keep the production Python contract exactly: settle positions first,
    // then train the policy from the resulting settlement ledger.
    let settlement = call_rpc(
        &client,
        &base_url,
        &key,
        "settle_llm_paper_bankroll",
    )
    .await?;
    let policy = call_rpc(
        &client,
        &base_url,
        &key,
        "train_llm_paper_policy",
    )
    .await?;

    println!(
        "{}",
        serde_json::to_string(&json!({
            "settlement": settlement,
            "policy": policy,
        }))?
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rpc_endpoint_trims_trailing_base_url_slashes() {
        assert_eq!(
            rpc_endpoint("https://example.supabase.co/", "settle_llm_paper_bankroll"),
            "https://example.supabase.co/rest/v1/rpc/settle_llm_paper_bankroll"
        );
    }

    #[test]
    fn unwraps_first_row_from_postgrest_rpc_arrays() {
        let response = json!([{"settled": 12}, {"ignored": true}]);
        assert_eq!(normalize_rpc_response(response), json!({"settled": 12}));
    }

    #[test]
    fn preserves_non_array_rpc_responses() {
        assert_eq!(normalize_rpc_response(json!({"ok": true})), json!({"ok": true}));
        assert_eq!(normalize_rpc_response(json!(true)), json!(true));
    }

    #[test]
    fn preserves_empty_array_like_the_python_contract() {
        assert_eq!(normalize_rpc_response(json!([])), json!([]));
    }
}
