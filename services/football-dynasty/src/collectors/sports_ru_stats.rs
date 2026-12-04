use std::{
    cmp::Ordering,
    collections::{HashMap, HashSet},
    env,
    error::Error,
    io,
};

use chrono::Utc;
use reqwest::{Client, StatusCode, Url};
use serde_json::{Value, json};
use tokio::time::{Duration, Instant, sleep};

use super::sports_ru::{
    MatchRow, canonical_key, fold_latin, parse_club_slugs, parse_match_rows, parse_person_names,
    parse_squad, parse_totals, similarity, slug_candidates, totals_disagreement,
};

type AnyError = Box<dyn Error + Send + Sync>;
type AnyResult<T> = Result<T, AnyError>;

const BASE: &str = "https://m.sports.ru";
const USER_AGENT: &str = "SherlockScholesBot/1.0 (Telegram mini app; football cards; +https://github.com/Aloews/sherlock-scholes-)";
const PAGE_BUDGET: usize = 3500;
const COLLECT_RESERVE: usize = 1200;
const PAGE_ROWS: usize = 1000;
const WRITE_BATCH: usize = 500;
const DELETE_BATCH: usize = 200;
const DELAY_MS: u64 = 1200;
const MAX_RETRIES: usize = 4;
const NAME_MATCH_RATIO: f64 = 0.88;
const SLUG_VERIFY_RATIO: f64 = 0.80;
const FIRST_PASS_CANDIDATES: usize = 2;
const READ_ORDER_PATH: &str = "/sports_ru_read_order?select=card_id,slug,name_ru&order=checked_day.asc.nullsfirst,club_value_eur.desc,fame.desc,card_id.asc";
const SEED_CLUBS: &[&str] = &[
    "zenit",
    "chelsea",
    "barcelona",
    "milan",
    "bayern",
    "psg",
    "inter-miami",
    "santos",
    "al-nassr",
];
const SOURCE_RETRY_CODES: [u16; 5] = [429, 500, 502, 503, 504];
const REST_RETRY_CODES: [u16; 6] = [408, 429, 500, 502, 503, 504];

fn error(message: impl Into<String>) -> AnyError {
    Box::new(io::Error::other(message.into()))
}

fn value_string(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn value_float(value: &Value, key: &str) -> f64 {
    value
        .get(key)
        .and_then(|item| {
            item.as_f64()
                .or_else(|| item.as_str().and_then(|s| s.parse().ok()))
        })
        .unwrap_or(0.0)
}

fn retryable_rest(status: StatusCode) -> bool {
    REST_RETRY_CODES.contains(&status.as_u16())
}

pub struct Fetcher {
    client: Client,
    delay: Duration,
    budget: usize,
    count: usize,
    last_request: Option<Instant>,
}

impl Fetcher {
    pub fn new(budget: usize) -> AnyResult<Self> {
        let client = Client::builder()
            .user_agent(USER_AGENT)
            .timeout(Duration::from_secs(40))
            .build()?;
        Ok(Self {
            client,
            delay: Duration::from_millis(DELAY_MS),
            budget,
            count: 0,
            last_request: None,
        })
    }

    pub fn remaining(&self) -> usize {
        self.budget.saturating_sub(self.count)
    }

    pub fn count(&self) -> usize {
        self.count
    }

    async fn wait_between_requests(&mut self) {
        if let Some(last) = self.last_request {
            let elapsed = last.elapsed();
            if elapsed < self.delay {
                sleep(self.delay - elapsed).await;
            }
        }
        self.last_request = Some(Instant::now());
    }

    pub async fn get(&mut self, url: &str) -> Result<Option<String>, String> {
        if self.count >= self.budget {
            return Err(format!("page budget spent: {}", self.budget));
        }
        for attempt in 0..MAX_RETRIES {
            self.wait_between_requests().await;
            match self
                .client
                .get(url)
                .timeout(Duration::from_secs(40))
                .send()
                .await
            {
                Ok(response) => {
                    self.count += 1;
                    let status = response.status();
                    if status == StatusCode::NOT_FOUND {
                        return Ok(None);
                    }
                    if status.is_success() {
                        return response.text().await.map(Some).map_err(|e| e.to_string());
                    }
                    if SOURCE_RETRY_CODES.contains(&status.as_u16()) && attempt + 1 < MAX_RETRIES {
                        let wait = 2_u64.pow((attempt + 1) as u32);
                        eprintln!("   sports.ru HTTP {status} — retry in {wait}s");
                        sleep(Duration::from_secs(wait)).await;
                        continue;
                    }
                    if SOURCE_RETRY_CODES.contains(&status.as_u16()) {
                        eprintln!("   sports.ru HTTP {status}: retry limit reached for {url}");
                    }
                    return Ok(None);
                }
                Err(err) if attempt + 1 < MAX_RETRIES => {
                    let wait = 2_u64.pow((attempt + 1) as u32);
                    eprintln!("   sports.ru {err} — retry in {wait}s");
                    sleep(Duration::from_secs(wait)).await;
                }
                Err(err) => {
                    eprintln!("   sports.ru {err}: retry limit reached for {url}");
                    return Ok(None);
                }
            }
        }
        Ok(None)
    }
}

pub struct Db {
    root: String,
    client: Client,
}

impl Db {
    pub fn new(base: &str, key: &str) -> AnyResult<Self> {
        if base.trim().is_empty() || key.trim().is_empty() {
            return Err(error("SUPABASE_URL / SUPABASE_KEY are required"));
        }
        let root = format!("{}/rest/v1", base.trim_end_matches('/'));
        let client = Client::builder()
            .default_headers({
                let mut headers = reqwest::header::HeaderMap::new();
                headers.insert("apikey", key.parse()?);
                headers.insert(
                    reqwest::header::AUTHORIZATION,
                    format!("Bearer {key}").parse()?,
                );
                headers.insert(reqwest::header::CONTENT_TYPE, "application/json".parse()?);
                headers
            })
            .timeout(Duration::from_secs(90))
            .build()?;
        Ok(Self { root, client })
    }

    fn keyset_column(path: &str) -> Option<String> {
        let query = path.split_once('?')?.1;
        let params = query
            .split('&')
            .filter_map(|pair| pair.split_once('='))
            .collect::<HashMap<_, _>>();
        let order = params.get("order")?;
        if order.contains(',') || order.contains(".desc") {
            return None;
        }
        let column = order.split('.').next()?;
        let selected = params.get("select")?;
        if selected.split(',').any(|value| value == column) {
            Some(column.to_owned())
        } else {
            None
        }
    }

    fn build_select_url(
        &self,
        path: &str,
        limit: usize,
        offset: usize,
        keyset: Option<(&str, &str)>,
    ) -> AnyResult<Url> {
        let (table, query) = path.split_once('?').unwrap_or((path, ""));
        let table = table.trim_start_matches('/');
        let mut url = Url::parse(&format!("{}/{}", self.root.trim_end_matches('/'), table))?;
        {
            let mut pairs = url.query_pairs_mut();
            for pair in query.split('&').filter(|pair| !pair.is_empty()) {
                if let Some((key, value)) = pair.split_once('=') {
                    pairs.append_pair(key, value);
                }
            }
            pairs.append_pair("limit", &limit.to_string());
            if let Some((column, last)) = keyset {
                pairs.append_pair(column, &format!("gt.{last}"));
            } else {
                pairs.append_pair("offset", &offset.to_string());
            }
        }
        Ok(url)
    }

    async fn get_json(&self, url: &Url, label: &str) -> AnyResult<Vec<Value>> {
        for attempt in 0..3 {
            match self
                .client
                .get(url.clone())
                .timeout(Duration::from_secs(60))
                .send()
                .await
            {
                Ok(response) => {
                    let status = response.status();
                    if status.is_success() {
                        return response
                            .json::<Vec<Value>>()
                            .await
                            .map_err(|e| error(format!("{label}: invalid JSON response: {e}")));
                    }
                    if retryable_rest(status) && attempt < 2 {
                        let wait = 2_u64.pow((attempt + 1) as u32);
                        eprintln!("   {label} select: HTTP {status} — retry in {wait}s");
                        sleep(Duration::from_secs(wait)).await;
                        continue;
                    }
                    let body = response.text().await.unwrap_or_default();
                    return Err(error(format!(
                        "{label} select HTTP {status}: {}",
                        body.chars().take(400).collect::<String>()
                    )));
                }
                Err(err) if attempt < 2 => {
                    let wait = 2_u64.pow((attempt + 1) as u32);
                    eprintln!("   {label} select: {err} — retry in {wait}s");
                    sleep(Duration::from_secs(wait)).await;
                }
                Err(err) => return Err(Box::new(err)),
            }
        }
        Err(error(format!("{label}: retry loop exhausted")))
    }

    pub async fn select(&self, path: &str, cap: Option<usize>) -> AnyResult<Vec<Value>> {
        if !path.contains("order=") {
            return Err(error(format!(
                "select() paginates, path must include order=: {path}"
            )));
        }
        let key_column = Self::keyset_column(path);
        let mut rows = Vec::new();
        let mut offset = 0_usize;
        let mut last_key: Option<String> = None;
        let label = path
            .split('?')
            .next()
            .unwrap_or(path)
            .trim_start_matches('/');

        loop {
            let want = cap
                .map(|n| PAGE_ROWS.min(n.saturating_sub(rows.len())))
                .unwrap_or(PAGE_ROWS);
            if want == 0 {
                break;
            }
            let cursor = match (&key_column, &last_key) {
                (Some(column), Some(last)) => Some((column.as_str(), last.as_str())),
                _ => None,
            };
            let url = self.build_select_url(path, want, offset, cursor)?;
            let batch = self.get_json(&url, label).await?;
            let got = batch.len();
            if let (Some(column), Some(last_row)) = (&key_column, batch.last()) {
                last_key = last_row
                    .get(column)
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                if last_key.is_none() {
                    return Err(error(format!(
                        "{label}: ordered cursor column {column} is missing"
                    )));
                }
            }
            rows.extend(batch);
            if got < want {
                break;
            }
            if key_column.is_some() {
                if last_key.is_none() {
                    return Err(error(format!(
                        "{label}: cannot continue keyset without cursor"
                    )));
                }
            } else {
                offset += got;
            }
        }
        Ok(rows)
    }

    async fn post_batch(&self, table: &str, conflict: &str, rows: &[Value]) -> AnyResult<()> {
        let url = format!(
            "{}/{table}?on_conflict={conflict}",
            self.root.trim_end_matches('/')
        );
        for attempt in 0..3 {
            match self
                .client
                .post(&url)
                .header("Prefer", "resolution=merge-duplicates,return=minimal")
                .json(rows)
                .send()
                .await
            {
                Ok(response) if response.status().is_success() => return Ok(()),
                Ok(response) if retryable_rest(response.status()) && attempt < 2 => {
                    let wait = 2_u64.pow((attempt + 1) as u32);
                    eprintln!(
                        "   {table} upsert: HTTP {} — retry in {wait}s",
                        response.status()
                    );
                    sleep(Duration::from_secs(wait)).await;
                }
                Ok(response) => {
                    let status = response.status();
                    let body = response.text().await.unwrap_or_default();
                    return Err(error(format!(
                        "{table} upsert HTTP {status}: {}",
                        body.chars().take(400).collect::<String>()
                    )));
                }
                Err(err) if attempt < 2 => {
                    let wait = 2_u64.pow((attempt + 1) as u32);
                    eprintln!("   {table} upsert: {err} — retry in {wait}s");
                    sleep(Duration::from_secs(wait)).await;
                }
                Err(err) => return Err(Box::new(err)),
            }
        }
        Err(error(format!("{table}: upsert retry loop exhausted")))
    }

    pub async fn upsert(&self, table: &str, rows: &[Value], conflict: &str) -> AnyResult<usize> {
        if rows.is_empty() {
            return Ok(0);
        }
        let mut written = 0_usize;
        for batch in rows.chunks(WRITE_BATCH) {
            self.post_batch(table, conflict, batch).await?;
            written += batch.len();
        }
        Ok(written)
    }

    pub async fn delete_in(
        &self,
        table: &str,
        column: &str,
        values: &[String],
    ) -> AnyResult<usize> {
        let mut deleted = 0_usize;
        for chunk in values.chunks(DELETE_BATCH) {
            let inside = chunk
                .iter()
                .map(|value| format!("\"{value}\""))
                .collect::<Vec<_>>()
                .join(",");
            let mut url = Url::parse(&format!("{}/{table}", self.root.trim_end_matches('/')))?;
            url.query_pairs_mut()
                .append_pair(column, &format!("in.({inside})"));
            let response = self
                .client
                .delete(url)
                .header("Prefer", "return=minimal")
                .timeout(Duration::from_secs(60))
                .send()
                .await?;
            if !response.status().is_success() {
                let status = response.status();
                let body = response.text().await.unwrap_or_default();
                return Err(error(format!(
                    "{table} delete HTTP {status}: {}",
                    body.chars().take(400).collect::<String>()
                )));
            }
            deleted += chunk.len();
        }
        Ok(deleted)
    }
}

#[derive(Debug, Clone)]
struct Card {
    id: String,
    name: String,
    name_en: String,
    fame: f64,
    market_value_eur: f64,
    club_key: Option<String>,
}

impl Card {
    fn from_value(row: &Value) -> Option<Self> {
        Some(Self {
            id: row.get("id")?.as_str()?.to_owned(),
            name: value_string(row, "name"),
            name_en: value_string(row, "name_en"),
            fame: value_float(row, "fame"),
            market_value_eur: value_float(row, "market_value_eur"),
            club_key: None,
        })
    }
}

#[derive(Debug, Clone)]
struct Miss {
    tries: i64,
    tried_at: String,
}

fn active_cards_by_key(cards: &[Card], current_club_ids: &HashSet<String>) -> Vec<(String, Card)> {
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for card in cards {
        if !current_club_ids.contains(&card.id) {
            continue;
        }
        let key = canonical_key(&card.name);
        if !key.is_empty() && seen.insert(key.clone()) {
            result.push((key, card.clone()));
        }
    }
    result
}

fn match_card(name: &str, cards: &[(String, Card)]) -> Option<Card> {
    let key = canonical_key(name);
    if let Some((_, card)) = cards.iter().find(|(candidate, _)| candidate == &key) {
        return Some(card.clone());
    }
    let mut best: Option<Card> = None;
    let mut best_score = 0.0_f64;
    for (candidate, card) in cards {
        let score = similarity(&key, candidate);
        if score > best_score {
            best_score = score;
            best = Some(card.clone());
        }
    }
    if best_score >= NAME_MATCH_RATIO {
        best
    } else {
        None
    }
}

fn candidate_budget(tries: i64) -> Option<usize> {
    if tries <= 0 {
        Some(FIRST_PASS_CANDIDATES)
    } else {
        None
    }
}

fn guess_order(
    cards: &[Card],
    wanted: &HashSet<String>,
    known: &HashSet<String>,
    misses: &HashMap<String, Miss>,
    club_value: &HashMap<String, f64>,
) -> Vec<Card> {
    let mut todo = cards
        .iter()
        .filter(|card| wanted.contains(&card.id) && !known.contains(&card.id))
        .cloned()
        .collect::<Vec<_>>();
    todo.sort_by(|left, right| {
        let left_miss = misses.get(&left.id);
        let right_miss = misses.get(&right.id);
        let left_tries = left_miss.map(|m| m.tries).unwrap_or(-1);
        let right_tries = right_miss.map(|m| m.tries).unwrap_or(-1);
        let left_date = left_miss.map(|m| m.tried_at.as_str()).unwrap_or("");
        let right_date = right_miss.map(|m| m.tried_at.as_str()).unwrap_or("");
        let left_value = left
            .club_key
            .as_ref()
            .and_then(|key| club_value.get(key))
            .copied()
            .unwrap_or(0.0);
        let right_value = right
            .club_key
            .as_ref()
            .and_then(|key| club_value.get(key))
            .copied()
            .unwrap_or(0.0);
        left_tries
            .cmp(&right_tries)
            .then_with(|| left_date.cmp(right_date))
            .then_with(|| {
                right_value
                    .partial_cmp(&left_value)
                    .unwrap_or(Ordering::Equal)
            })
            .then_with(|| {
                right
                    .fame
                    .partial_cmp(&left.fame)
                    .unwrap_or(Ordering::Equal)
            })
    });
    todo
}

fn resolve_page_name_score(card: &Card, names: &super::sports_ru::PersonNames) -> f64 {
    let mut score = 0.0_f64;
    if let Some(name_ru) = &names.name_ru {
        score = score.max(similarity(
            &canonical_key(&card.name),
            &canonical_key(name_ru),
        ));
    }
    if let Some(name_latin) = &names.name_latin {
        score = score.max(similarity(
            &canonical_key(&fold_latin(&card.name_en)),
            &canonical_key(&fold_latin(name_latin)),
        ));
    }
    score
}

async fn resolve_by_name(
    fetcher: &mut Fetcher,
    card: &Card,
    max_candidates: Option<usize>,
) -> Result<Option<String>, String> {
    if card.name_en.trim().is_empty() {
        return Ok(None);
    }
    let candidates = slug_candidates(&card.name_en);
    for candidate in candidates
        .iter()
        .take(max_candidates.unwrap_or(candidates.len()))
    {
        let url = format!("{BASE}/football/person/{candidate}/");
        let Some(html) = fetcher.get(&url).await? else {
            continue;
        };
        let names = parse_person_names(&html);
        if names.name_ru.is_none() && names.name_latin.is_none() {
            continue;
        }
        if resolve_page_name_score(card, &names) >= SLUG_VERIFY_RATIO {
            return Ok(Some(candidate.clone()));
        }
    }
    Ok(None)
}

fn current_timestamp() -> String {
    Utc::now().to_rfc3339()
}

fn stats_json(card_id: &str, row: &MatchRow) -> Value {
    json!({
        "card_id": card_id,
        "match_date": row.date.to_string(),
        "tournament": if row.tournament.is_empty() { "—" } else { &row.tournament },
        "home_team": row.home,
        "away_team": row.away,
        "home_score": row.home_score,
        "away_score": row.away_score,
        "minutes": row.minutes,
        "goals": row.goals,
        "assists": row.assists,
        "yellow": row.yellow,
        "red": row.red
    })
}

fn deduplicate_stats(rows: Vec<Value>) -> (Vec<Value>, usize) {
    let mut by_key: HashMap<(String, String, String), usize> = HashMap::new();
    let mut result: Vec<Value> = Vec::new();
    let mut collapsed = 0_usize;
    for row in rows {
        let key = (
            value_string(&row, "card_id"),
            value_string(&row, "match_date"),
            value_string(&row, "tournament"),
        );
        if let Some(index) = by_key.get(&key).copied() {
            collapsed += 1;
            let previous = &result[index];
            let rank = |value: &Value| {
                let known_minutes = !value.get("minutes").is_none_or(Value::is_null);
                let output = value.get("goals").and_then(Value::as_i64).unwrap_or(0)
                    + value.get("assists").and_then(Value::as_i64).unwrap_or(0);
                (known_minutes, output)
            };
            if rank(&row) > rank(previous) {
                result[index] = row;
            }
        } else {
            by_key.insert(key, result.len());
            result.push(row);
        }
    }
    (result, collapsed)
}

async fn resolve_slugs(
    fetcher: &mut Fetcher,
    db: &Db,
    dry_run: bool,
    guess: bool,
    reserve: usize,
) -> AnyResult<usize> {
    let card_rows = db.select(
        "/cards?select=id,name,name_en,fame,market_value_eur&active=eq.true&category=eq.player&order=id",
        None,
    ).await?;
    let cards = card_rows
        .iter()
        .filter_map(Card::from_value)
        .collect::<Vec<_>>();
    let club_rows = db
        .select(
            "/card_current_club?select=card_id,club_key&order=card_id",
            None,
        )
        .await?;
    let club_of = club_rows
        .iter()
        .filter_map(|row| {
            row.get("card_id").and_then(Value::as_str).map(|id| {
                (
                    id.to_owned(),
                    row.get("club_key")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                )
            })
        })
        .collect::<HashMap<_, _>>();
    let current_club_ids = club_of.keys().cloned().collect::<HashSet<_>>();
    let active = active_cards_by_key(&cards, &current_club_ids);
    println!(
        "cards in deck: {}, with a current club: {}",
        cards.len(),
        current_club_ids.len()
    );

    let mut club_slugs = Vec::new();
    let mut seen_clubs = HashSet::new();
    for seed in SEED_CLUBS {
        let url = format!("{BASE}/football/club/{seed}/table/");
        let html = fetcher.get(&url).await.map_err(error)?;
        let found = html.as_deref().map(parse_club_slugs).unwrap_or_default();
        println!("  seed {seed:<14} -> {} clubs", found.len());
        for slug in found {
            if seen_clubs.insert(slug.clone()) {
                club_slugs.push(slug);
            }
        }
    }
    println!("clubs to read: {}", club_slugs.len());

    let mut rows = Vec::new();
    let mut seen_cards = HashSet::new();
    let mut unmatched = 0_usize;
    for slug in &club_slugs {
        let url = format!("{BASE}/football/club/{slug}/team/");
        let Some(html) = fetcher.get(&url).await.map_err(error)? else {
            continue;
        };
        for player in parse_squad(&html) {
            if let Some(card) = match_card(&player.name_ru, &active) {
                if seen_cards.insert(card.id.clone()) {
                    rows.push(json!({
                        "card_id": card.id,
                        "slug": player.slug,
                        "name_ru": player.name_ru,
                        "club_slug": slug
                    }));
                }
            } else {
                unmatched += 1;
            }
        }
    }
    println!(
        "from squads: {} cards, {} squad names had no card",
        rows.len(),
        unmatched
    );

    if guess {
        let wanted = current_club_ids
            .difference(&seen_cards)
            .cloned()
            .collect::<HashSet<_>>();
        let known_rows = db
            .select("/sports_ru_player?select=card_id&order=card_id", None)
            .await?;
        let known = known_rows
            .iter()
            .filter_map(|row| {
                row.get("card_id")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            })
            .collect::<HashSet<_>>();
        let miss_rows = db
            .select(
                "/sports_ru_no_slug?select=card_id,tried_at,tries&order=card_id",
                None,
            )
            .await?;
        let misses = miss_rows
            .iter()
            .filter_map(|row| {
                let id = row.get("card_id")?.as_str()?.to_owned();
                Some((
                    id,
                    Miss {
                        tries: row.get("tries").and_then(Value::as_i64).unwrap_or(1),
                        tried_at: value_string(row, "tried_at"),
                    },
                ))
            })
            .collect::<HashMap<_, _>>();

        let mut club_value: HashMap<String, f64> = HashMap::new();
        let mut todo_cards = cards.clone();
        for card in &mut todo_cards {
            card.club_key = club_of.get(&card.id).cloned().flatten();
            if let Some(key) = &card.club_key {
                *club_value.entry(key.clone()).or_default() += card.market_value_eur;
            }
        }
        let todo = guess_order(&todo_cards, &wanted, &known, &misses, &club_value);
        let fresh = todo
            .iter()
            .filter(|card| !misses.contains_key(&card.id))
            .count();
        println!(
            "guessing slugs for {} cards not on any squad page ({} never tried)",
            todo.len(),
            fresh
        );

        let mut guessed = 0_usize;
        let mut tried = 0_usize;
        let mut failed: Vec<Value> = Vec::new();
        let mut resolved_ids: Vec<String> = Vec::new();
        for card in &todo {
            if fetcher.remaining() <= reserve {
                println!(
                    "  reserve reached ({} pages left), leaving rest for collect",
                    fetcher.remaining()
                );
                break;
            }
            let previous = misses.get(&card.id);
            let budget = candidate_budget(previous.map(|miss| miss.tries).unwrap_or(0));
            let slug = match resolve_by_name(fetcher, card, budget).await {
                Ok(slug) => slug,
                Err(reason) if reason.starts_with("page budget spent") => {
                    println!("  budget spent, stopping the guess pass");
                    break;
                }
                Err(reason) => return Err(error(reason)),
            };
            tried += 1;
            if let Some(slug) = slug {
                guessed += 1;
                resolved_ids.push(card.id.clone());
                rows.push(json!({
                    "card_id": card.id,
                    "slug": slug,
                    "name_ru": card.name,
                    "club_slug": null
                }));
            } else {
                failed.push(json!({
                    "card_id": card.id,
                    "tried_at": current_timestamp(),
                    "tries": previous.map(|miss| miss.tries + 1).unwrap_or(1)
                }));
            }

            if tried.is_multiple_of(200) {
                if !dry_run {
                    db.upsert("sports_ru_no_slug", &failed, "card_id").await?;
                    failed.clear();
                    db.delete_in("sports_ru_no_slug", "card_id", &resolved_ids)
                        .await?;
                    resolved_ids.clear();
                } else {
                    failed.clear();
                    resolved_ids.clear();
                }
                println!(
                    "  ... {}/{}, verified {}, pages left {}",
                    tried,
                    todo.len(),
                    guessed,
                    fetcher.remaining()
                );
            }
        }
        println!("tried {tried}, guessed and verified: {guessed}");
        if !dry_run {
            db.upsert("sports_ru_no_slug", &failed, "card_id").await?;
            db.delete_in("sports_ru_no_slug", "card_id", &resolved_ids)
                .await?;
        }
    }

    if dry_run {
        for row in rows.iter().take(10) {
            println!(
                "   {} -> {}",
                value_string(row, "name_ru"),
                value_string(row, "slug")
            );
        }
        return Ok(rows.len());
    }

    let existing = db
        .select("/sports_ru_player?select=card_id,slug&order=card_id", None)
        .await?;
    let taken = existing
        .iter()
        .filter_map(|row| {
            let slug = row.get("slug")?.as_str()?;
            let card = row.get("card_id")?.as_str()?;
            Some((slug.to_owned(), card.to_owned()))
        })
        .collect::<HashMap<_, _>>();
    let mut deduped = Vec::new();
    let mut used = HashSet::new();
    let mut skipped = 0_usize;
    for row in rows {
        let slug = value_string(&row, "slug");
        let card_id = value_string(&row, "card_id");
        if used.contains(&slug) {
            continue;
        }
        if taken.get(&slug).is_some_and(|holder| holder != &card_id) {
            skipped += 1;
            continue;
        }
        used.insert(slug);
        deduped.push(row);
    }
    if skipped > 0 {
        println!("slugs already held by another card: {skipped} (duplicate cards?)");
    }
    db.upsert("sports_ru_player", &deduped, "card_id").await
}

async fn collect_stats(
    fetcher: &mut Fetcher,
    db: &Db,
    limit: Option<usize>,
    dry_run: bool,
) -> AnyResult<usize> {
    let players = db.select(READ_ORDER_PATH, limit).await?;
    println!("players to read: {}", players.len());

    let mut stats = Vec::new();
    let mut checked = Vec::new();
    let mut suspect = Vec::new();
    let mut parsed = 0_usize;
    let mut future_rows_skipped = 0_usize;
    let today = Utc::now().date_naive();

    for player in &players {
        let slug = value_string(player, "slug");
        let url = format!("{BASE}/football/person/{slug}/stat/");
        let html = match fetcher.get(&url).await {
            Ok(html) => html,
            Err(reason) if reason.starts_with("page budget spent") => {
                println!(
                    "  budget spent after {} pages ({parsed} players read), writing what was read",
                    checked.len()
                );
                break;
            }
            Err(reason) => return Err(error(reason)),
        };
        let checked_at = current_timestamp();
        let Some(html) = html else {
            println!(
                "  !! {} ({slug}): page gone",
                value_string(player, "name_ru")
            );
            checked.push(json!({
                "card_id": value_string(player, "card_id"),
                "slug": slug,
                "checked_at": checked_at
            }));
            continue;
        };

        let rows = parse_match_rows(&html);
        let mismatches = totals_disagreement(&rows, parse_totals(&html));
        if !mismatches.is_empty() {
            suspect.push((value_string(player, "name_ru"), mismatches));
            continue;
        }

        for row in rows {
            if row.date > today {
                future_rows_skipped += 1;
                continue;
            }
            stats.push(stats_json(&value_string(player, "card_id"), &row));
        }
        checked.push(json!({
            "card_id": value_string(player, "card_id"),
            "slug": slug,
            "checked_at": checked_at
        }));
        parsed += 1;
    }

    println!(
        "parsed {} match rows from {} players ({} pages spent)",
        stats.len(),
        parsed,
        checked.len()
    );
    if future_rows_skipped > 0 {
        println!("future schedule rows skipped: {future_rows_skipped}");
    }
    if !suspect.is_empty() {
        println!(
            "!! {} players disagreed with their own page total:",
            suspect.len()
        );
        for (name, mismatches) in suspect.iter().take(10) {
            println!("   {name}: {mismatches:?}");
        }
    }

    let (stats, collapsed) = deduplicate_stats(stats);
    if collapsed > 0 {
        println!("collapsed {collapsed} duplicate keys (card + date + tournament)");
    }

    if dry_run {
        for row in stats.iter().take(10) {
            println!(
                "   {} {} {}g {}a",
                value_string(row, "match_date"),
                value_string(row, "tournament"),
                row.get("goals").and_then(Value::as_i64).unwrap_or(0),
                row.get("assists").and_then(Value::as_i64).unwrap_or(0)
            );
        }
        return Ok(stats.len());
    }

    let written = db
        .upsert(
            "player_match_stats",
            &stats,
            "card_id,match_date,tournament",
        )
        .await?;
    db.upsert("sports_ru_player", &checked, "card_id").await?;
    Ok(written)
}

#[derive(Debug, Clone, Copy)]
struct Cli {
    resolve: bool,
    collect: bool,
    dry_run: bool,
    limit: Option<usize>,
    budget: usize,
    reserve: usize,
}

fn parse_cli() -> Result<Cli, String> {
    let mut cli = Cli {
        resolve: false,
        collect: false,
        dry_run: false,
        limit: None,
        budget: PAGE_BUDGET,
        reserve: COLLECT_RESERVE,
    };
    let mut args = env::args().skip(1);
    while let Some(argument) = args.next() {
        match argument.as_str() {
            "--resolve" => cli.resolve = true,
            "--collect" => cli.collect = true,
            "--dry-run" => cli.dry_run = true,
            "--limit" | "--budget" | "--reserve" => {
                let flag = argument;
                let value = args
                    .next()
                    .ok_or_else(|| format!("{flag} requires a value"))?;
                let parsed = value
                    .parse::<usize>()
                    .map_err(|_| format!("{flag} must be a non-negative integer"))?;
                match flag.as_str() {
                    "--limit" => cli.limit = if parsed == 0 { None } else { Some(parsed) },
                    "--budget" => cli.budget = parsed,
                    "--reserve" => cli.reserve = parsed,
                    _ => unreachable!(),
                }
            }
            "--help" | "-h" => {
                return Err("sports_ru_stats [--resolve] [--collect] [--dry-run] [--limit N] [--budget N] [--reserve N]".to_owned());
            }
            unknown => return Err(format!("unknown argument: {unknown}")),
        }
    }
    Ok(cli)
}

async fn run(cli: Cli) -> AnyResult<i32> {
    let base = env::var("SUPABASE_URL").unwrap_or_default();
    let key = env::var("SUPABASE_KEY").unwrap_or_default();
    let db = Db::new(&base, &key)?;
    let mut fetcher = Fetcher::new(cli.budget)?;
    let do_resolve = cli.resolve || !cli.collect;
    let do_collect = cli.collect || !cli.resolve;
    println!(
        "=== sports.ru player stats, {} ===",
        Utc::now().date_naive()
    );

    let mut failed = false;
    if do_resolve {
        println!("-- resolve --");
        match resolve_slugs(&mut fetcher, &db, cli.dry_run, true, cli.reserve).await {
            Ok(count) => println!("slug map rows: {count}"),
            Err(reason) => {
                failed = true;
                eprintln!("resolve FAILED: {reason}");
                eprintln!("continuing collection: today's match statistics must not be lost");
            }
        }
    }
    if do_collect {
        println!("-- collect --");
        let written = collect_stats(&mut fetcher, &db, cli.limit, cli.dry_run).await?;
        println!(
            "match rows {}: {written}",
            if cli.dry_run { "parsed" } else { "written" }
        );
    }
    println!("pages fetched: {}", fetcher.count());
    Ok(if failed { 1 } else { 0 })
}

pub fn run_cli() -> i32 {
    let cli = match parse_cli() {
        Ok(cli) => cli,
        Err(message) => {
            eprintln!("{message}");
            return if message.starts_with("sports_ru_stats [") {
                0
            } else {
                2
            };
        }
    };
    match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => match runtime.block_on(run(cli)) {
            Ok(code) => code,
            Err(err) => {
                eprintln!("sports.ru collector FAILED: {err}");
                1
            }
        },
        Err(err) => {
            eprintln!("cannot start async runtime: {err}");
            2
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;
    use serde_json::json;

    fn card(id: &str, name: &str, fame: f64, market_value: f64, club: Option<&str>) -> Card {
        Card {
            id: id.into(),
            name: name.into(),
            name_en: String::new(),
            fame,
            market_value_eur: market_value,
            club_key: club.map(str::to_owned),
        }
    }

    #[test]
    fn current_club_gate_prevents_retired_namesakes() {
        let cards = vec![
            card("legend", "Роналдо", 100.0, 0.0, None),
            card("active", "Килиан Мбаппе", 99.0, 1.0, None),
        ];
        let ids = HashSet::from(["active".to_owned()]);
        let eligible = active_cards_by_key(&cards, &ids);
        assert_eq!(eligible.len(), 1);
        assert_eq!(eligible[0].1.id, "active");
    }

    #[test]
    fn match_card_uses_exact_first_then_the_existing_088_threshold() {
        let cards = [
            card("exact", "Эрлинг Холанд", 90.0, 0.0, None),
            card("other", "Лионель Месси", 100.0, 0.0, None),
        ];
        let mapped = cards
            .iter()
            .map(|card| (canonical_key(&card.name), card.clone()))
            .collect::<Vec<_>>();
        assert_eq!(match_card("Холанд, Эрлинг", &mapped).unwrap().id, "exact");
        assert_eq!(match_card("Лионель Месси", &mapped).unwrap().id, "other");
        assert!(match_card("Луис Суарес", &mapped).is_none());
    }

    #[test]
    fn guess_queue_moves_untried_candidates_ahead_of_retried_and_prioritizes_club_worth() {
        let cards = vec![
            card("a", "Player A", 100.0, 0.0, Some("poor")),
            card("b", "Player B", 10.0, 0.0, Some("rich")),
            card("c", "Player C", 90.0, 0.0, Some("poor")),
        ];
        let wanted = HashSet::from(["a".to_owned(), "b".to_owned(), "c".to_owned()]);
        let misses = HashMap::from([(
            "c".to_owned(),
            Miss {
                tries: 1,
                tried_at: "2026-09-11".into(),
            },
        )]);
        let value = HashMap::from([("poor".to_owned(), 1e6), ("rich".to_owned(), 900e6)]);
        let order = guess_order(&cards, &wanted, &HashSet::new(), &misses, &value);
        assert_eq!(
            order
                .iter()
                .map(|card| card.id.as_str())
                .collect::<Vec<_>>(),
            vec!["b", "a", "c"]
        );
    }

    #[test]
    fn slug_candidate_budget_defers_rare_forms_instead_of_dropping_them() {
        assert_eq!(candidate_budget(0), Some(2));
        assert_eq!(candidate_budget(1), None);
    }

    #[test]
    fn future_fixture_rows_are_not_persisted() {
        let today = NaiveDate::from_ymd_opt(2026, 10, 15).unwrap();
        let rows = vec![
            json!({"match_date":"2026-10-14"}),
            json!({"match_date":"2026-10-15"}),
            json!({"match_date":"2026-10-20"}),
        ];
        let kept = rows
            .into_iter()
            .filter(|row| {
                row.get("match_date")
                    .and_then(Value::as_str)
                    .and_then(|date| NaiveDate::parse_from_str(date, "%Y-%m-%d").ok())
                    .is_some_and(|date| date <= today)
            })
            .count();
        assert_eq!(kept, 2);
    }

    #[test]
    fn duplicate_rows_keep_the_more_complete_record() {
        let input = vec![
            json!({"card_id":"a","match_date":"2026-01-01","tournament":"Лига","minutes":null,"goals":1,"assists":0}),
            json!({"card_id":"a","match_date":"2026-01-01","tournament":"Лига","minutes":90,"goals":1,"assists":0}),
        ];
        let (rows, collapsed) = deduplicate_stats(input);
        assert_eq!(collapsed, 1);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].get("minutes").and_then(Value::as_i64), Some(90));
    }
}
