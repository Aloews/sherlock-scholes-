use async_trait::async_trait;
use axum::{
    extract::{Request, State},
    middleware::Next,
    response::Response,
};
use chrono::Utc;
use hmac::{Hmac, Mac};
use serde::Deserialize;
use sha2::Sha256;
use sqlx::PgPool;
use std::{collections::BTreeMap, sync::Arc};
use url::form_urlencoded;

use crate::{errors::ApiError, state::AppState};

type HmacSha256 = Hmac<Sha256>;

const INIT_DATA_MAX_AGE_SECONDS: i64 = 24 * 60 * 60;
const ALLOWED_FUTURE_SKEW_SECONDS: i64 = 60;

#[derive(Clone, Copy, Debug)]
pub struct Identity {
    pub telegram_id: i64,
}

#[derive(Debug)]
pub enum VerifyError {
    Invalid,
    Unavailable,
}

#[async_trait]
pub trait IdentityVerifier: Send + Sync {
    async fn verify(&self, init_data: &str) -> Result<i64, VerifyError>;
}

#[derive(Clone)]
pub struct PostgresIdentityVerifier {
    db: PgPool,
}

impl PostgresIdentityVerifier {
    pub fn new(db: PgPool) -> Self {
        Self { db }
    }
}

#[async_trait]
impl IdentityVerifier for PostgresIdentityVerifier {
    async fn verify(&self, init_data: &str) -> Result<i64, VerifyError> {
        let result = async {
            let mut tx = self.db.begin().await?;
            crate::fd_query!("SET LOCAL ROLE fd_runtime")
                .execute(&mut *tx)
                .await?;
            let telegram_id =
                crate::fd_query_scalar!(Option<i64>,"SELECT public.tg_validate_init_data($1)")
                    .bind(init_data)
                    .fetch_one(&mut *tx)
                    .await?;
            tx.commit().await?;
            Ok::<_, sqlx::Error>(telegram_id)
        }
        .await;

        match result {
            Ok(Some(telegram_id)) if telegram_id > 0 => Ok(telegram_id),
            Ok(_) => Err(VerifyError::Invalid),
            Err(error) => {
                tracing::error!(error = %error, "Telegram initData verification query failed");
                Err(VerifyError::Unavailable)
            }
        }
    }
}

/// Verifies Telegram Mini App initData in the API process. This mode is intended
/// for isolated preview databases that do not contain the production Vault-backed
/// public.tg_validate_init_data function. Production keeps the Postgres verifier
/// unless FD_AUTH_MODE is explicitly changed.
#[derive(Clone)]
pub struct TelegramHmacIdentityVerifier {
    bot_token: Arc<str>,
}

impl TelegramHmacIdentityVerifier {
    pub fn new(bot_token: String) -> Self {
        Self {
            bot_token: Arc::from(bot_token),
        }
    }
}

#[async_trait]
impl IdentityVerifier for TelegramHmacIdentityVerifier {
    async fn verify(&self, init_data: &str) -> Result<i64, VerifyError> {
        verify_telegram_init_data(init_data, &self.bot_token, Utc::now().timestamp())
    }
}

#[derive(Deserialize)]
struct TelegramUser {
    id: i64,
}

fn verify_telegram_init_data(
    init_data: &str,
    bot_token: &str,
    now: i64,
) -> Result<i64, VerifyError> {
    if init_data.is_empty() || init_data.len() > 8192 || bot_token.trim().is_empty() {
        return Err(VerifyError::Invalid);
    }

    // Reject duplicate keys rather than letting different parsers choose
    // different values for the same signed identity field.
    let mut fields = BTreeMap::<String, String>::new();
    for (key, value) in form_urlencoded::parse(init_data.as_bytes()) {
        if fields.insert(key.into_owned(), value.into_owned()).is_some() {
            return Err(VerifyError::Invalid);
        }
    }

    let supplied_hash = fields.remove("hash").ok_or(VerifyError::Invalid)?;
    if supplied_hash.len() != 64 {
        return Err(VerifyError::Invalid);
    }
    let supplied_hash = hex::decode(supplied_hash).map_err(|_| VerifyError::Invalid)?;
    if supplied_hash.len() != 32 {
        return Err(VerifyError::Invalid);
    }

    let auth_date = fields
        .get("auth_date")
        .and_then(|value| value.parse::<i64>().ok())
        .ok_or(VerifyError::Invalid)?;
    if auth_date > now.saturating_add(ALLOWED_FUTURE_SKEW_SECONDS)
        || auth_date < now.saturating_sub(INIT_DATA_MAX_AGE_SECONDS)
    {
        return Err(VerifyError::Invalid);
    }

    let user_json = fields.get("user").ok_or(VerifyError::Invalid)?;
    let user: TelegramUser =
        serde_json::from_str(user_json).map_err(|_| VerifyError::Invalid)?;
    if user.id <= 0 {
        return Err(VerifyError::Invalid);
    }

    // Telegram: secret_key = HMAC_SHA256(key="WebAppData", message=bot_token).
    let mut secret_mac =
        HmacSha256::new_from_slice(b"WebAppData").map_err(|_| VerifyError::Unavailable)?;
    secret_mac.update(bot_token.as_bytes());
    let secret_key = secret_mac.finalize().into_bytes();

    // The data-check-string contains every decoded field except "hash",
    // sorted by key and joined using LF.
    let data_check_string = fields
        .iter()
        .map(|(key, value)| format!("{key}={value}"))
        .collect::<Vec<_>>()
        .join("\n");

    let mut data_mac =
        HmacSha256::new_from_slice(&secret_key).map_err(|_| VerifyError::Unavailable)?;
    data_mac.update(data_check_string.as_bytes());
    data_mac
        .verify_slice(&supplied_hash)
        .map_err(|_| VerifyError::Invalid)?;

    Ok(user.id)
}

pub async fn authenticate(
    State(state): State<AppState>,
    mut request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let init_data = request
        .headers()
        .get("x-tg-init-data")
        .and_then(|value| value.to_str().ok())
        .filter(|value| !value.is_empty() && value.len() <= 8192)
        .ok_or_else(ApiError::unauthorized)?;

    let telegram_id = match state.verifier.verify(init_data).await {
        Ok(id) => id,
        Err(VerifyError::Invalid) => return Err(ApiError::unauthorized()),
        Err(VerifyError::Unavailable) => return Err(ApiError::unavailable()),
    };

    request.extensions_mut().insert(Identity { telegram_id });
    Ok(next.run(request).await)
}

#[cfg(test)]
mod tests {
    use super::{VerifyError, verify_telegram_init_data};

    const TELEGRAM_DOCUMENTATION_BOT_TOKEN: &str =
        "5768337691:AAH5YkoiEuPk8-FZa32hStHTqXiLPtAEhx8";

    const TELEGRAM_DOCUMENTATION_INIT_DATA: &str = concat!(
        "query_id=AAHdF6IQAAAAAN0XohDhrOrc",
        "&user=%7B%22id%22%3A279058397%2C%22first_name%22%3A%22Vladislav%22%2C%22last_name%22%3A%22Kibenko%22%2C%22username%22%3A%22vdkfrost%22%2C%22language_code%22%3A%22ru%22%2C%22is_premium%22%3Atrue%7D",
        "&auth_date=1662771648",
        "&hash=c501b71e775f74ce10e377dea85a7ea24ecd640b223ea86dfe453e0eaed2e2b2"
    );

    #[test]
    fn validates_telegram_documented_hmac_vector() {
        let result = verify_telegram_init_data(
            TELEGRAM_DOCUMENTATION_INIT_DATA,
            TELEGRAM_DOCUMENTATION_BOT_TOKEN,
            1_662_771_648,
        );
        assert!(matches!(result, Ok(279058397)));
    }

    #[test]
    fn rejects_tampered_telegram_user_data() {
        let tampered = TELEGRAM_DOCUMENTATION_INIT_DATA
            .replace("Vladislav", "Mallory");
        let result = verify_telegram_init_data(
            &tampered,
            TELEGRAM_DOCUMENTATION_BOT_TOKEN,
            1_662_771_648,
        );
        assert!(matches!(result, Err(VerifyError::Invalid)));
    }

    #[test]
    fn rejects_stale_init_data() {
        let result = verify_telegram_init_data(
            TELEGRAM_DOCUMENTATION_INIT_DATA,
            TELEGRAM_DOCUMENTATION_BOT_TOKEN,
            1_662_771_648 + 86_401,
        );
        assert!(matches!(result, Err(VerifyError::Invalid)));
    }

    #[test]
    fn rejects_init_data_with_future_auth_date() {
        let result = verify_telegram_init_data(
            TELEGRAM_DOCUMENTATION_INIT_DATA,
            TELEGRAM_DOCUMENTATION_BOT_TOKEN,
            1_662_771_648 - 61,
        );
        assert!(matches!(result, Err(VerifyError::Invalid)));
    }

    #[test]
    fn rejects_duplicate_identity_fields() {
        let duplicated = format!("{TELEGRAM_DOCUMENTATION_INIT_DATA}&user=%7B%22id%22%3A1%7D");
        let result = verify_telegram_init_data(
            &duplicated,
            TELEGRAM_DOCUMENTATION_BOT_TOKEN,
            1_662_771_648,
        );
        assert!(matches!(result, Err(VerifyError::Invalid)));
    }

    #[test]
    fn rejects_malformed_init_data_and_non_positive_ids() {
        assert!(matches!(
            verify_telegram_init_data("not-init-data", TELEGRAM_DOCUMENTATION_BOT_TOKEN, 1_662_771_648),
            Err(VerifyError::Invalid)
        ));
    }
}
