//! Rust replacement for the scheduled Wikipedia player-honours collector.
//!
//! The parser intentionally preserves the production Python contract:
//! - only honours/titles/awards sections are considered;
//! - team/personal awards and player/manager roles remain distinct;
//! - repeated awards in the same club section are deduplicated, while wins
//!   across different club sections are additive;
//! - existing structured facts and legacy titles are merged, never replaced;
//! - a missing page or empty parse never clears previously stored data.
//!
//! The binary is dry-run by default. Writes require both --apply and APPLY=1.

use chrono::Utc;
use regex::Regex;
use reqwest::{Client, StatusCode};
use serde_json::{Map, Value, json};
use std::{
    collections::HashMap, env, error::Error, fs, path::PathBuf, sync::LazyLock, time::Duration,
};
use tokio::time::sleep;

type BoxError = Box<dyn Error + Send + Sync>;

const WIKIPEDIA_API: &str = "https://ru.wikipedia.org/w/api.php";
const USER_AGENT: &str = "SherlockScholesBot/1.0 (giafreec@gmail.com)";
const REQUEST_PAUSE: Duration = Duration::from_millis(1_100);

static LINK_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[\[(?:[^\]|]*\|)?([^\]|]+)\]\]").unwrap());
static CITATION_TAIL_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)\{\{\s*(?:cite|citation|ref|web)\b.*$").unwrap());
static TEMPLATE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\{\{[^{}]*\}\}").unwrap());
static REF_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<ref[^>]*>.*?</ref>").unwrap());
static TAG_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)<[^>]+>").unwrap());
static WHITESPACE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());
static COUNT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\(\s*'{0,3}(\d+)'{0,3}\s*\)\s*$").unwrap());
static HONOUR_HEADING_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?im)^==\s*([^=]*(?:достижени|титул|награ)[^=]*?)\s*==\s*$").unwrap()
});
static NEXT_SECTION_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?m)^==[^=]").unwrap());
static CLUB_HEADING_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^====\s*([^=]+?)\s*====").unwrap());
static SUBHEADING_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^===\s*([^=]+?)\s*===").unwrap());
static PLAYER_ROLE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)в качестве игрока|как игрок|as a player|player career").unwrap()
});
static MANAGER_ROLE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)в качестве (?:главного )?тренера|в качестве менеджера|as a coach|as a manager|manager career",
    )
    .unwrap()
});
static PERSONAL_AWARD_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)ballon\s+d[’']or|золот(?:ой|ого)\s+мяч|the\s+best.*(?:player|footballer)|игрок(?:иня)?\s+года|футболистк?а?\s+года|трофей\s+копа|kopa\s+trophy|golden\s+boy|золот(?:ой|ого)\s+мальчик|трофей\s+яшина|yashin\s+trophy|goalkeeper\s+of\s+the\s+year|лучший\s+вратар|герд\s+мюллер|gerd\s+m[üu]ller|striker\s+of\s+the\s+year|лучший\s+нападающ|golden\s+boot|золот(?:ая|ой)\s+бутс|сократес|socrates\s+award|mvp|most\s+valuable\s+player|лучший\s+игрок|best\s+player\s+of\s+the\s+year",
    )
    .unwrap()
});
static SUFFIX_COUNT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s*(?:×|x)\s*(\d+)\s*$").unwrap());
static YEAR_SUFFIX_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b(20\d{2})$").unwrap());
static YEAR_END_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s20\d{2}$").unwrap());
static LEADING_HOLDER_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^обладатель\s+").unwrap());
static VERSION_SUFFIX_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s+по версии\s+.+$").unwrap());
static PUNCTUATION_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"[«»„“”".,:;!?]"#).unwrap());

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct Honour {
    pub title: String,
    pub count: u64,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
}

#[derive(Clone, Debug)]
struct RawHonour {
    value: Honour,
    scope: Option<String>,
}

#[derive(Clone, Debug)]
struct Aggregate {
    title: String,
    kind: String,
    role: Option<String>,
    unscoped: Option<Honour>,
    scoped: HashMap<String, u64>,
}

#[derive(Clone, Debug)]
struct BallonVariants {
    kind: String,
    role: Option<String>,
    generic: u64,
    fifa: u64,
    france: u64,
}

#[derive(Clone, Debug)]
struct Card {
    id: Value,
    name: String,
    facts: Value,
}

fn normalise_space(value: &str) -> String {
    WHITESPACE_RE.replace_all(value, " ").trim().to_owned()
}

pub fn strip_markup(input: &str) -> String {
    let mut value = LINK_RE.replace_all(input, "$1").into_owned();
    if let Some(match_) = CITATION_TAIL_RE.find(&value) {
        value.truncate(match_.start());
    }
    for _ in 0..10 {
        let cleaned = TEMPLATE_RE.replace_all(&value, "").into_owned();
        if cleaned == value {
            break;
        }
        value = cleaned;
    }
    value = REF_RE.replace_all(&value, "").into_owned();
    value = TAG_RE.replace_all(&value, "").into_owned();
    value = value.replace("'''", "").replace("''", "");
    value = normalise_space(&value);
    value
        .trim_matches(|character: char| {
            matches!(character, ' ' | '.' | ';' | '—' | '–' | '-' | '*')
        })
        .to_owned()
}

fn role_from_heading(heading: &str) -> Option<String> {
    if PLAYER_ROLE_RE.is_match(heading) {
        Some("player".to_owned())
    } else if MANAGER_ROLE_RE.is_match(heading) {
        Some("manager".to_owned())
    } else {
        None
    }
}

fn kind_for_title(title: &str, fallback: Option<&str>) -> String {
    if PERSONAL_AWARD_RE.is_match(&strip_markup(title)) {
        "personal".to_owned()
    } else if matches!(fallback, Some("personal" | "team")) {
        fallback.unwrap().to_owned()
    } else {
        "team".to_owned()
    }
}

fn canonicalize_golden_ball_variants(honours: Vec<Honour>) -> Vec<Honour> {
    let mut result = Vec::new();
    let mut groups: Vec<BallonVariants> = Vec::new();
    for honour in honours {
        let lower = honour.title.to_lowercase();
        let is_ballon = ((lower.contains("золот") && lower.contains("мяч"))
            || lower.contains("ballon d'or")
            || lower.contains("ballon d’or")
            || lower.contains("ballon dor"))
            && !lower.contains("клубного чемпионата мира")
            && !lower.contains("club world cup")
            && honour.kind == "personal";
        if !is_ballon {
            result.push(honour);
            continue;
        }
        let variant = if lower.contains("фифа") || lower.contains("fifa") {
            "fifa"
        } else if lower.contains("france football") {
            "france"
        } else {
            "generic"
        };
        let index = groups
            .iter()
            .position(|group| group.kind == honour.kind && group.role == honour.role);
        let group = if let Some(index) = index {
            &mut groups[index]
        } else {
            groups.push(BallonVariants {
                kind: honour.kind.clone(),
                role: honour.role.clone(),
                generic: 0,
                fifa: 0,
                france: 0,
            });
            groups.last_mut().unwrap()
        };
        let slot = match variant {
            "fifa" => &mut group.fifa,
            "france" => &mut group.france,
            _ => &mut group.generic,
        };
        *slot = (*slot).max(honour.count.max(1));
    }
    for group in groups {
        let distinct_eras = group.fifa.saturating_add(group.france);
        let count = group
            .generic
            .max(distinct_eras)
            .max(group.fifa)
            .max(group.france);
        result.push(Honour {
            title: "Обладатель «Золотого мяча»".to_owned(),
            count,
            kind: group.kind,
            role: group.role,
        });
    }
    result
}

pub fn parse_honours(wikitext: &str) -> Vec<Honour> {
    let mut raw = Vec::new();
    for section in HONOUR_HEADING_RE.captures_iter(wikitext) {
        let heading_match = section.get(0).unwrap();
        let heading = section
            .get(1)
            .map(|value| value.as_str().trim())
            .unwrap_or("");
        let rest = &wikitext[heading_match.end()..];
        let body_end = NEXT_SECTION_RE
            .find(rest)
            .map(|value| value.start())
            .unwrap_or(rest.len());
        let body = &rest[..body_end];
        let mut kind: Option<String> = None;
        let mut role = role_from_heading(heading);
        let mut scope: Option<String> = None;

        for line in body.lines() {
            if let Some(club) = CLUB_HEADING_RE.captures(line) {
                scope = club.get(1).map(|value| value.as_str().trim().to_owned());
                continue;
            }
            if let Some(subheading) = SUBHEADING_RE.captures(line) {
                let subheading = subheading
                    .get(1)
                    .map(|value| value.as_str().trim())
                    .unwrap_or("");
                let lower = subheading.to_lowercase();
                if let Some(detected_role) = role_from_heading(subheading) {
                    role = Some(detected_role);
                }
                scope = None;
                if lower.contains("командн") || lower.contains("team") {
                    kind = Some("team".to_owned());
                } else if lower.contains("личн")
                    || lower.contains("individual")
                    || lower.contains("personal")
                {
                    kind = Some("personal".to_owned());
                }
                continue;
            }
            if !line.trim_start().starts_with('*') {
                continue;
            }
            let item = line.trim_start_matches(['*', ' ']).trim();
            if item.is_empty() {
                continue;
            }
            let item = strip_markup(item);
            let (mut award_text, has_colon) = match item.split_once(':') {
                Some((before, _)) => (before.to_owned(), true),
                None => (item.clone(), false),
            };
            let mut count = 1u64;
            if has_colon && let Some(captures) = COUNT_RE.captures(&award_text) {
                let matched = captures.get(0).unwrap();
                count = captures
                    .get(1)
                    .and_then(|value| value.as_str().parse().ok())
                    .unwrap_or(1);
                award_text.truncate(matched.start());
            }
            let title = strip_markup(&award_text);
            if title.chars().count() < 3
                || title.contains("{{")
                || title.contains("}}")
                || title.to_lowercase().contains("|url=")
                || title.to_lowercase().contains("http://")
                || title.to_lowercase().contains("https://")
            {
                continue;
            }
            let placeholder = title
                .to_lowercase()
                .trim_matches(|character: char| {
                    matches!(
                        character,
                        ' ' | '«' | '»' | '„' | '“' | '”' | '"' | '.' | ',' | ':' | ';' | '!' | '?'
                    )
                })
                .to_owned();
            if matches!(placeholder.as_str(), "награда" | "награды" | "награда «»")
            {
                continue;
            }
            if title.matches('«').count() != title.matches('»').count() {
                continue;
            }
            if !title.chars().any(|character| character.is_alphanumeric()) {
                continue;
            }
            raw.push(RawHonour {
                value: Honour {
                    kind: kind_for_title(&title, Some(kind.as_deref().unwrap_or("team"))),
                    title,
                    count,
                    role: role.clone(),
                },
                scope: scope.clone(),
            });
        }
    }

    let mut aggregates: Vec<Aggregate> = Vec::new();
    let mut indices: HashMap<(String, String, Option<String>), usize> = HashMap::new();
    for item in raw {
        let identity = (
            item.value.title.clone(),
            item.value.kind.clone(),
            item.value.role.clone(),
        );
        let index = *indices.entry(identity.clone()).or_insert_with(|| {
            aggregates.push(Aggregate {
                title: identity.0.clone(),
                kind: identity.1.clone(),
                role: identity.2.clone(),
                unscoped: None,
                scoped: HashMap::new(),
            });
            aggregates.len() - 1
        });
        let aggregate = &mut aggregates[index];
        if let Some(scope) = item.scope {
            let count = aggregate.scoped.entry(scope).or_insert(0);
            *count = (*count).max(item.value.count);
        } else if aggregate
            .unscoped
            .as_ref()
            .map(|old| item.value.count > old.count)
            .unwrap_or(true)
        {
            aggregate.unscoped = Some(item.value);
        }
    }

    let mut merged = Vec::new();
    for aggregate in aggregates {
        if !aggregate.scoped.is_empty() {
            let count = aggregate.scoped.values().copied().sum();
            merged.push(Honour {
                title: aggregate.title,
                count,
                kind: aggregate.kind,
                role: aggregate.role,
            });
        } else if let Some(value) = aggregate.unscoped {
            merged.push(value);
        }
    }
    canonicalize_golden_ball_variants(merged)
}

fn count_from_suffix(value: &str) -> Option<(usize, u64)> {
    let captures = COUNT_RE
        .captures(value)
        .or_else(|| SUFFIX_COUNT_RE.captures(value))?;
    let full = captures.get(0)?;
    let count = captures.get(1)?.as_str().parse().ok()?;
    Some((full.start(), count))
}

fn legacy_title_identity(value: &str) -> (String, u64) {
    let (mut title, count) = if let Some((start, count)) = count_from_suffix(value) {
        (value[..start].trim().to_owned(), count)
    } else {
        (value.trim().to_owned(), 1)
    };
    title = SUFFIX_COUNT_RE.replace(&title, "").trim().to_owned();
    title = COUNT_RE.replace(&title, "").trim().to_owned();
    let normalized = strip_markup(&title).to_lowercase();
    let (award_name, year_suffix) = if let Some(captures) = YEAR_SUFFIX_RE.captures(&normalized) {
        let start = captures.get(1).unwrap().start();
        (
            normalized[..start].trim().to_owned(),
            format!(" {}", &normalized[start..]),
        )
    } else {
        (normalized, String::new())
    };
    if award_name.contains("золотого мяча") || award_name.contains("золотой мяч")
    {
        return (format!("золотой мяч{year_suffix}"), count);
    }
    if award_name.contains("трофей копа") || award_name.contains("кубок копа") {
        return (format!("трофей копа{year_suffix}"), count);
    }
    if award_name.contains("трофей яшина") || award_name.contains("яшина") {
        return (format!("трофей яшина{year_suffix}"), count);
    }
    if award_name.contains("герда мюллера") || award_name.contains("герд мюллер")
    {
        return (format!("трофей герда мюллера{year_suffix}"), count);
    }
    if award_name.contains("сократес") {
        return (format!("приз сократеса{year_suffix}"), count);
    }
    let normalized = LEADING_HOLDER_RE.replace(&award_name, "").into_owned();
    let normalized = VERSION_SUFFIX_RE.replace(&normalized, "").into_owned();
    let normalized = PUNCTUATION_RE.replace_all(&normalized, "").into_owned();
    (normalise_space(&normalized), count)
}

fn legacy_title_label(honour: &Honour) -> String {
    let mut title = strip_markup(&honour.title);
    let lower = title.to_lowercase();
    if lower.contains("золотого мяча") || lower.contains("золотой мяч") {
        title = "Золотой мяч".to_owned();
    } else if lower.contains("трофей копа") || lower.contains("кубок копа") {
        title = "Трофей Копа".to_owned();
    } else if lower.contains("трофей яшина") || lower.contains("яшина") {
        title = "Трофей Яшина".to_owned();
    } else if lower.contains("герда мюллера") || lower.contains("герд мюллер")
    {
        title = "Трофей Герда Мюллера".to_owned();
    } else if lower.contains("сократес") {
        title = "Приз Сократеса".to_owned();
    } else {
        title = LEADING_HOLDER_RE.replace(&title, "").into_owned();
        title = VERSION_SUFFIX_RE.replace(&title, "").trim().to_owned();
        let pairs = [('«', '»'), ('„', '“'), ('"', '"')];
        for (opening, closing) in pairs {
            if title.starts_with(opening) && title.ends_with(closing) && title.chars().count() > 1 {
                title = title
                    .chars()
                    .skip(1)
                    .take(title.chars().count() - 2)
                    .collect::<String>()
                    .trim()
                    .to_owned();
                break;
            }
        }
    }
    let count = honour.count.max(1);
    if count > 1 {
        format!("{title} ×{count}")
    } else {
        title
    }
}

fn malformed_title(value: &str) -> bool {
    value.contains("{{")
        || value.contains("}}")
        || value.to_lowercase().contains("|url=")
        || value.to_lowercase().contains("http://")
        || value.to_lowercase().contains("https://")
        || value.matches('«').count() != value.matches('»').count()
}

pub fn merge_legacy_titles(existing: Option<&Value>, honours: &[Honour]) -> Vec<String> {
    let mut titles = Vec::new();
    if let Some(items) = existing.and_then(Value::as_array) {
        for item in items {
            let Some(item) = item.as_str() else { continue };
            if item.trim().is_empty() {
                continue;
            }
            let item = strip_markup(item);
            if item.is_empty() || malformed_title(&item) {
                continue;
            }
            let placeholder = item
                .to_lowercase()
                .trim_matches(|character: char| {
                    matches!(
                        character,
                        ' ' | '«' | '»' | '„' | '“' | '”' | '"' | '.' | ',' | ':' | ';' | '!' | '?'
                    )
                })
                .to_owned();
            if matches!(placeholder.as_str(), "награда" | "награды" | "награда «»")
            {
                continue;
            }
            titles.push(item);
        }
    }

    for honour in honours {
        let label = legacy_title_label(honour);
        if malformed_title(&label) {
            continue;
        }
        let (key, count) = legacy_title_identity(&label);
        let matches: Vec<usize> = titles
            .iter()
            .enumerate()
            .filter_map(|(index, old)| (legacy_title_identity(old).0 == key).then_some(index))
            .collect();
        if matches.is_empty() {
            titles.push(label);
            continue;
        }
        let best_index = *matches
            .iter()
            .max_by_key(|index| legacy_title_identity(&titles[**index]).1)
            .unwrap();
        if count > legacy_title_identity(&titles[best_index]).1 {
            titles[best_index] = label;
        }
        for index in matches.into_iter().rev() {
            if index != best_index {
                titles.remove(index);
            }
        }
    }

    let mut year_specific_bases = Vec::new();
    for item in &titles {
        let (identity, _) = legacy_title_identity(item);
        if let Some(captures) = YEAR_END_RE.captures(&identity) {
            let start = captures.get(0).unwrap().start();
            let base = identity[..start].trim().to_owned();
            if !year_specific_bases.contains(&base) {
                year_specific_bases.push(base);
            }
        }
    }
    if !year_specific_bases.is_empty() {
        titles.retain(|item| {
            let (identity, count) = legacy_title_identity(item);
            YEAR_END_RE.is_match(&identity) || !year_specific_bases.contains(&identity) || count > 1
        });
    }
    titles
}

fn value_is_empty(value: &Value) -> bool {
    value.is_null()
        || value.as_str().map(|item| item.is_empty()).unwrap_or(false)
        || value
            .as_array()
            .map(|items| items.is_empty())
            .unwrap_or(false)
        || value
            .as_object()
            .map(|items| items.is_empty())
            .unwrap_or(false)
}

pub fn merge_structured_honours(existing: Option<&Value>, incoming: &[Honour]) -> Vec<Value> {
    let mut merged: Vec<Value> = Vec::new();
    let mut positions: HashMap<(String, String), usize> = HashMap::new();
    let mut items = Vec::new();
    if let Some(array) = existing.and_then(Value::as_array) {
        items.extend(array.iter().cloned());
    }
    items.extend(
        incoming
            .iter()
            .map(|item| serde_json::to_value(item).unwrap()),
    );

    for item in items {
        let Some(object) = item.as_object() else {
            continue;
        };
        let Some(title) = object
            .get("title")
            .and_then(Value::as_str)
            .filter(|title| !title.trim().is_empty())
        else {
            continue;
        };
        let fallback_kind = object.get("kind").and_then(Value::as_str).unwrap_or("team");
        let kind = kind_for_title(title, Some(fallback_kind));
        let item_count = object
            .get("count")
            .and_then(|value| {
                value
                    .as_u64()
                    .or_else(|| value.as_str().and_then(|text| text.parse().ok()))
            })
            .filter(|count| *count > 0);
        let (identity, parsed_count) = legacy_title_identity(&legacy_title_label(&Honour {
            title: title.to_owned(),
            count: item_count.unwrap_or(1),
            kind: kind.clone(),
            role: object
                .get("role")
                .and_then(Value::as_str)
                .map(str::to_owned),
        }));
        let count = item_count.unwrap_or(parsed_count).max(1);
        let key = (identity, kind.clone());
        let mut normalized = item.clone();
        let normalized_obj = normalized.as_object_mut().unwrap();
        normalized_obj.insert("kind".to_owned(), Value::String(kind.clone()));
        normalized_obj.insert("count".to_owned(), Value::Number(count.into()));

        if let Some(index) = positions.get(&key).copied() {
            let previous = merged[index].as_object().cloned().unwrap_or_default();
            let previous_count = previous
                .get("count")
                .and_then(Value::as_u64)
                .unwrap_or(1)
                .max(1);
            let choose_new = count >= previous_count;
            let (mut chosen, other) = if choose_new {
                (normalized_obj.clone(), previous)
            } else {
                (previous.clone(), normalized_obj.clone())
            };
            for (field, value) in other {
                if chosen.get(&field).map(value_is_empty).unwrap_or(true) {
                    chosen.insert(field, value);
                }
            }
            chosen.insert(
                "count".to_owned(),
                Value::Number(previous_count.max(count).into()),
            );
            merged[index] = Value::Object(chosen);
        } else {
            positions.insert(key, merged.len());
            merged.push(normalized);
        }
    }
    merged
}

fn wiki_source_url(name: &str) -> String {
    let title = name.replace(' ', "_");
    let mut encoded = String::new();
    for byte in title.bytes() {
        let character = byte as char;
        if character.is_ascii_alphanumeric() || matches!(character, '(' | ')' | '_' | ',') {
            encoded.push(character);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    format!("https://ru.wikipedia.org/wiki/{encoded}")
}

async fn fetch_wikitext(client: &Client, title: &str) -> Result<Option<String>, BoxError> {
    let params = [
        ("action", "parse"),
        ("page", title),
        ("prop", "wikitext"),
        ("format", "json"),
        ("formatversion", "2"),
        ("redirects", "1"),
    ];
    let transient = [429, 500, 502, 503, 504];
    for attempt in 0..5usize {
        let response = client.get(WIKIPEDIA_API).query(&params).send().await;
        let response = match response {
            Ok(response) => response,
            Err(error) => {
                if attempt == 4 {
                    return Err(Box::new(error));
                }
                sleep(Duration::from_secs(2u64.pow((attempt + 1) as u32).min(30))).await;
                continue;
            }
        };
        if response.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if transient.contains(&response.status().as_u16()) && attempt < 4 {
            let delay = response
                .headers()
                .get("retry-after")
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.parse::<f64>().ok())
                .map(|seconds| Duration::from_millis((seconds.clamp(1.0, 60.0) * 1000.0) as u64))
                .unwrap_or_else(|| Duration::from_secs(2u64.pow((attempt + 1) as u32).min(30)));
            sleep(delay).await;
            continue;
        }
        let response = response.error_for_status()?;
        let payload: Value = response.json().await?;
        if payload.get("error").is_some() {
            return Ok(None);
        }
        return Ok(payload
            .pointer("/parse/wikitext")
            .and_then(Value::as_str)
            .map(str::to_owned));
    }
    Ok(None)
}

async fn fetch_cards(
    client: &Client,
    base_url: &str,
    key: &str,
    limit: usize,
    offset: usize,
    only_name: Option<&str>,
) -> Result<Vec<Card>, BoxError> {
    let endpoint = format!("{}/rest/v1/cards", base_url.trim_end_matches('/'));
    let mut rows = Vec::new();
    let mut page_offset = offset;
    loop {
        let page_size = if limit == 0 {
            1000
        } else {
            1000.min(limit.saturating_sub(rows.len()))
        };
        if page_size == 0 {
            break;
        }
        let mut params = vec![
            (
                "select".to_owned(),
                "id,name,fame,facts,category".to_owned(),
            ),
            ("category".to_owned(), "in.(player,woman)".to_owned()),
            ("active".to_owned(), "eq.true".to_owned()),
            ("order".to_owned(), "fame.desc.nullslast,id.asc".to_owned()),
            ("limit".to_owned(), page_size.to_string()),
            ("offset".to_owned(), page_offset.to_string()),
        ];
        if let Some(name) = only_name {
            params.push(("name".to_owned(), format!("eq.{name}")));
        }
        let response = client
            .get(&endpoint)
            .header("apikey", key)
            .bearer_auth(key)
            .query(&params)
            .send()
            .await?
            .error_for_status()?;
        let batch: Vec<Value> = response.json().await?;
        let batch_len = batch.len();
        for row in batch {
            let Some(id) = row.get("id").cloned() else {
                continue;
            };
            let Some(name) = row.get("name").and_then(Value::as_str) else {
                continue;
            };
            rows.push(Card {
                id,
                name: name.to_owned(),
                facts: row.get("facts").cloned().unwrap_or(Value::Null),
            });
        }
        if only_name.is_some() || batch_len < page_size || (limit != 0 && rows.len() >= limit) {
            break;
        }
        page_offset += batch_len;
    }
    if limit != 0 {
        rows.truncate(limit);
    }
    Ok(rows)
}

async fn apply_honours(
    client: &Client,
    base_url: &str,
    key: &str,
    card: &Card,
    honours: &[Honour],
) -> Result<bool, BoxError> {
    let mut facts = card.facts.as_object().cloned().unwrap_or_else(Map::new);
    let previous_honours = facts.get("honours").cloned().unwrap_or(Value::Null);
    let previous_titles = facts.get("titles").cloned().unwrap_or(Value::Null);
    let merged_honours = merge_structured_honours(Some(&previous_honours), honours);
    let merged_titles = merge_legacy_titles(Some(&previous_titles), honours);
    let merged_honours_value = Value::Array(merged_honours);
    let merged_titles_value = Value::Array(merged_titles.into_iter().map(Value::String).collect());
    if previous_honours == merged_honours_value && previous_titles == merged_titles_value {
        return Ok(false);
    }
    facts.insert("honours".to_owned(), merged_honours_value);
    facts.insert("titles".to_owned(), merged_titles_value);
    facts.insert(
        "honours_source".to_owned(),
        Value::String(wiki_source_url(&card.name)),
    );
    facts.insert(
        "honours_synced_at".to_owned(),
        Value::String(Utc::now().to_rfc3339()),
    );

    let endpoint = format!("{}/rest/v1/cards", base_url.trim_end_matches('/'));
    let id = card
        .id
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| card.id.to_string());
    client
        .patch(&endpoint)
        .header("apikey", key)
        .bearer_auth(key)
        .header("Prefer", "return=minimal")
        .query(&[("id", format!("eq.{id}")), ("active", "eq.true".to_owned())])
        .json(&json!({ "facts": Value::Object(facts) }))
        .send()
        .await?
        .error_for_status()?;
    Ok(true)
}

fn sql_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn parse_args() -> Result<(usize, usize, Option<String>, bool), BoxError> {
    let mut limit = 20usize;
    let mut offset = 0usize;
    let mut only_name = None;
    let mut apply = false;
    let mut args = env::args().skip(1);
    while let Some(argument) = args.next() {
        match argument.as_str() {
            "--limit" => limit = args.next().ok_or("--limit requires a value")?.parse()?,
            "--offset" => offset = args.next().ok_or("--offset requires a value")?.parse()?,
            "--only-name" => only_name = Some(args.next().ok_or("--only-name requires a value")?),
            "--apply" => apply = true,
            "--help" | "-h" => {
                println!("player_honours [--limit N] [--offset N] [--only-name NAME] [--apply]");
                std::process::exit(0);
            }
            other => return Err(format!("unknown argument: {other}").into()),
        }
    }
    if only_name.is_some() && offset > 0 {
        return Err("--offset cannot be combined with --only-name".into());
    }
    Ok((limit, offset, only_name, apply))
}

pub async fn run_cli() -> Result<(), BoxError> {
    let (limit, offset, only_name, apply) = parse_args()?;
    if apply && !matches!(env::var("APPLY").as_deref(), Ok("1" | "true" | "TRUE")) {
        return Err("--apply requires APPLY=1 as a second explicit write guard".into());
    }
    let base_url = env::var("SUPABASE_URL").map_err(|_| "SUPABASE_URL is missing")?;
    let key = env::var("SUPABASE_KEY").map_err(|_| "SUPABASE_KEY is missing")?;
    let client = Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(60))
        .build()?;
    let cards = fetch_cards(
        &client,
        &base_url,
        &key,
        limit,
        offset,
        only_name.as_deref(),
    )
    .await?;
    let mut found = 0usize;
    let mut missing = 0usize;
    let mut total_honours = 0usize;
    let mut updated = 0usize;
    let mut unchanged = 0usize;
    let mut failures = 0usize;
    let mut sql = vec![
        "-- Real trophies parsed from ru-Wikipedia «Достижения»".to_owned(),
        "-- Generated by Rust player_honours collector. Dry run unless --apply is used.".to_owned(),
        "-- Source failures and empty parses never clear previously stored honours.".to_owned(),
        String::new(),
    ];

    println!(
        "Selected {} player cards; mode={}",
        cards.len(),
        if apply { "APPLY" } else { "DRY RUN" }
    );
    for (index, card) in cards.iter().enumerate() {
        let result = async {
            let wikitext = fetch_wikitext(&client, &card.name).await?;
            sleep(REQUEST_PAUSE).await;
            let Some(wikitext) = wikitext.filter(|text| !text.is_empty()) else {
                return Ok::<_, BoxError>(None);
            };
            let honours = parse_honours(&wikitext);
            if honours.is_empty() {
                return Ok(None);
            }
            Ok(Some(honours))
        }
        .await;

        let honours = match result {
            Ok(Some(honours)) => honours,
            Ok(None) => {
                missing += 1;
                println!(
                    "  {:4}/{}  {:34} source page/section unavailable; kept existing data",
                    index + 1,
                    cards.len(),
                    card.name.chars().take(34).collect::<String>()
                );
                continue;
            }
            Err(error) => {
                failures += 1;
                eprintln!(
                    "  {:4}/{}  {}  ERROR: {}",
                    index + 1,
                    cards.len(),
                    card.name,
                    error
                );
                continue;
            }
        };

        found += 1;
        total_honours += honours.len();
        let mut top: Vec<&Honour> = honours.iter().filter(|item| item.kind == "team").collect();
        top.sort_by_key(|item| std::cmp::Reverse(item.count));
        let preview = top
            .iter()
            .take(3)
            .map(|item| format!("{}×{}", item.title, item.count))
            .collect::<Vec<_>>()
            .join(", ");
        println!(
            "  {:4}/{}  {:34} {:3} {}",
            index + 1,
            cards.len(),
            card.name.chars().take(34).collect::<String>(),
            honours.len(),
            preview
        );

        let previous_facts = card.facts.as_object().cloned().unwrap_or_default();
        let existing_honours = previous_facts
            .get("honours")
            .cloned()
            .unwrap_or(Value::Null);
        let existing_titles = previous_facts.get("titles").cloned().unwrap_or(Value::Null);
        let merged_honours =
            Value::Array(merge_structured_honours(Some(&existing_honours), &honours));
        let merged_titles: Vec<Value> = merge_legacy_titles(Some(&existing_titles), &honours)
            .into_iter()
            .map(Value::String)
            .collect();
        let merged_titles = Value::Array(merged_titles);
        let honours_json = serde_json::to_string(&merged_honours)?;
        let titles_json = serde_json::to_string(&merged_titles)?;
        sql.push(format!(
            "UPDATE cards SET facts = jsonb_set(jsonb_set(coalesce(facts, '{{}}'::jsonb), '{{honours}}', {}::jsonb, true), '{{titles}}', {}::jsonb, true) WHERE id = {}; -- {}",
            sql_quote(&honours_json), sql_quote(&titles_json), sql_quote(card.id.as_str().unwrap_or(&card.id.to_string())), card.name
        ));
        if apply {
            match apply_honours(&client, &base_url, &key, card, &honours).await {
                Ok(true) => updated += 1,
                Ok(false) => unchanged += 1,
                Err(error) => {
                    failures += 1;
                    eprintln!(
                        "  {:4}/{}  {}  WRITE ERROR: {}",
                        index + 1,
                        cards.len(),
                        card.name,
                        error
                    );
                }
            }
        }
    }

    let output_path = PathBuf::from("docs/cards_honours.sql");
    if let Some(parent) = output_path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&output_path, sql.join("\n") + "\n")?;
    println!("\n{}", "=".repeat(64));
    println!("players selected      : {}", cards.len());
    println!("with parsed honours   : {}", found);
    println!(
        "source/no-honours     : {} (existing data preserved)",
        missing
    );
    println!("honours parsed        : {}", total_honours);
    println!("records changed       : {}", updated);
    println!("records unchanged     : {}", unchanged);
    println!("errors                : {}", failures);
    println!(
        "SQL preview           : {} (not executed)",
        output_path.display()
    );
    if apply && failures > 0 {
        return Err(format!(
            "{failures} player record(s) failed; inspect the log and retry safely"
        )
        .into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn has(honours: &[Honour], title: &str, count: u64, kind: &str, role: Option<&str>) -> bool {
        honours.iter().any(|item| {
            item.title == title
                && item.count == count
                && item.kind == kind
                && item.role.as_deref() == role
        })
    }

    #[test]
    fn parses_new_personal_awards_and_team_titles() {
        let source = r#"
== Достижения ==
=== Командные достижения ===
* [[Чемпион Германии]] (2): 2024/25, 2025/26
=== Личные достижения ===
* Обладатель [[Золотой мяч|«Золотого мяча»]] по версии France Football: 2026
* [[Трофей Герда Мюллера]]: 2025/26
"#;
        let honours = parse_honours(source);
        assert!(has(
            &honours,
            "Обладатель «Золотого мяча»",
            1,
            "personal",
            None
        ));
        assert!(has(&honours, "Трофей Герда Мюллера", 1, "personal", None));
        assert!(has(&honours, "Чемпион Германии", 2, "team", None));
    }

    #[test]
    fn duplicate_sections_are_deduplicated() {
        let source = r#"
== Достижения ==
=== Личные достижения ===
* Обладатель «Золотого мяча» (3): 2021, 2022, 2026
== Награды ==
=== Личные достижения ===
* Обладатель «Золотого мяча» (3): 2021, 2022, 2026
"#;
        let honours = parse_honours(source);
        let ballons: Vec<_> = honours
            .iter()
            .filter(|item| item.title.contains("Золотого мяча"))
            .collect();
        assert_eq!(ballons.len(), 1);
        assert_eq!(ballons[0].count, 3);
    }

    #[test]
    fn tournament_appearances_outside_honours_are_ignored() {
        let source = "== Карьера ==\n* Участник чемпионата мира 2026 года\n== Достижения ==\n=== Командные достижения ===\n* [[Кубок Германии]]";
        assert_eq!(
            parse_honours(source),
            vec![Honour {
                title: "Кубок Германии".to_owned(),
                count: 1,
                kind: "team".to_owned(),
                role: None
            }]
        );
    }

    #[test]
    fn nested_and_truncated_citations_do_not_pollute_award_titles() {
        let source = r#"
== Достижения ==
=== Личные достижения ===
* Игрок месяца английской Премьер-лиги (7): {{cite web |url=https://example.com |title={{lang|en|Player of the Month}}}}
* Награда {{cite web |url=https://example.com}}
* Узбекистон ифтихори (6 июня 2025 года){{Cite web |url=https
* Награда «Личность года» по версии Kicker
"#;
        let honours = parse_honours(source);
        assert!(has(
            &honours,
            "Игрок месяца английской Премьер-лиги",
            7,
            "personal",
            None
        ));
        assert!(has(
            &honours,
            "Награда «Личность года» по версии Kicker",
            1,
            "personal",
            None
        ));
        assert!(has(
            &honours,
            "Узбекистон ифтихори (6 июня 2025 года)",
            1,
            "personal",
            None
        ));
        assert!(!honours.iter().any(|item| item.title == "Награда"));
        assert!(
            !honours
                .iter()
                .any(|item| item.title.contains("{{") || item.title.contains("|url="))
        );
    }

    #[test]
    fn individual_awards_are_personal_even_without_subsection() {
        let source = r#"
== Достижения ==
* Обладательница «Золотого мяча» по версии France Football: 2021, 2022
* Чемпионка Испании: 2023, 2024
"#;
        let honours = parse_honours(source);
        assert!(has(
            &honours,
            "Обладатель «Золотого мяча»",
            1,
            "personal",
            None
        ));
        assert!(has(&honours, "Чемпионка Испании", 1, "team", None));
    }

    #[test]
    fn distinct_eras_of_the_golden_ball_are_summed() {
        let source = r#"
== Достижения ==
=== Личные достижения ===
* Обладатель «Золотого мяча» по версии France Football (4): 2009, 2019, 2021, 2023
* Обладатель «Золотого мяча ФИФА» (4): 2010, 2011, 2012, 2015
"#;
        let honours = parse_honours(source);
        assert!(has(
            &honours,
            "Обладатель «Золотого мяча»",
            8,
            "personal",
            None
        ));
        let ballons: Vec<_> = honours
            .iter()
            .filter(|item| item.title.contains("Золотого мяча"))
            .collect();
        assert_eq!(ballons.len(), 1);
        assert_eq!(
            merge_legacy_titles(
                Some(&json!(["Золотой мяч ×4"])),
                &ballons.into_iter().cloned().collect::<Vec<_>>()
            ),
            vec!["Золотой мяч ×8"]
        );
    }

    #[test]
    fn count_is_only_read_before_a_year_list() {
        let source = r#"
== Достижения ==
=== Личные достижения ===
* Орден «За заслуги перед Итальянской Республикой» (2022)
"#;
        assert!(has(
            &parse_honours(source),
            "Орден «За заслуги перед Итальянской Республикой» (2022)",
            1,
            "personal",
            None
        ));
    }

    #[test]
    fn player_and_manager_roles_are_independent() {
        let source = r#"
== Достижения ==
=== В качестве игрока ===
* Обладатель Кубка европейских чемпионов (2): 1988/89, 1989/90
=== В качестве главного тренера ===
* Победитель Лиги чемпионов УЕФА (5): 2002/03, 2006/07, 2013/14, 2021/22, 2023/24
"#;
        let honours = parse_honours(source);
        assert!(has(
            &honours,
            "Обладатель Кубка европейских чемпионов",
            2,
            "team",
            Some("player")
        ));
        assert!(has(
            &honours,
            "Победитель Лиги чемпионов УЕФА",
            5,
            "team",
            Some("manager")
        ));
    }

    #[test]
    fn same_club_duplicate_sections_are_maxed_and_distinct_clubs_are_added() {
        let source = r#"
== Достижения ==
=== В качестве главного тренера ===
==== «Милан» ====
* Победитель Лиги чемпионов УЕФА (2): 2002/03, 2006/07
==== «Реал Мадрид» ====
* Победитель Лиги чемпионов УЕФА (3): 2013/14, 2021/22, 2023/24
== Награды и достижения ==
=== В качестве главного тренера ===
==== «Милан» ====
* Победитель Лиги чемпионов УЕФА (2): 2002/03, 2006/07
"#;
        let honours = parse_honours(source);
        assert!(has(
            &honours,
            "Победитель Лиги чемпионов УЕФА",
            5,
            "team",
            Some("manager")
        ));
        assert_eq!(
            honours
                .iter()
                .filter(|item| item.title == "Победитель Лиги чемпионов УЕФА")
                .count(),
            1
        );
    }

    #[test]
    fn non_numeric_parentheses_are_preserved() {
        let source =
            "== Достижения ==\n=== Командные достижения ===\n* Чемпион MLS (обладатель Кубка MLS)";
        assert!(has(
            &parse_honours(source),
            "Чемпион MLS (обладатель Кубка MLS)",
            1,
            "team",
            None
        ));
    }

    #[test]
    fn legacy_count_suffix_is_case_insensitive_like_python() {
        assert_eq!(
            legacy_title_identity("Чемпион Германии X2"),
            ("чемпион германии".to_owned(), 2)
        );
        assert_eq!(
            legacy_title_identity("Чемпион Германии x3"),
            ("чемпион германии".to_owned(), 3)
        );
    }

    #[test]
    fn legacy_titles_retain_verified_years_and_update_counts() {
        let honours = vec![Honour {
            title: "Обладатель «Золотого мяча» по версии France Football".to_owned(),
            count: 3,
            kind: "personal".to_owned(),
            role: None,
        }];
        assert_eq!(
            merge_legacy_titles(
                Some(&json!([
                    "Золотой мяч ×2",
                    "Золотой мяч 2026",
                    "Чемпион Германии ×2"
                ])),
                &honours
            ),
            vec!["Золотой мяч ×3", "Золотой мяч 2026", "Чемпион Германии ×2"]
        );
        assert_eq!(
            merge_legacy_titles(
                Some(&json!([])),
                &[Honour {
                    title: "Обладатель «Золотого мяча» по версии France Football".to_owned(),
                    count: 1,
                    kind: "personal".to_owned(),
                    role: None
                }]
            ),
            vec!["Золотой мяч"]
        );
    }

    #[test]
    fn legacy_truncated_citations_are_salvaged_without_placeholder_awards() {
        let titles = json!([
            "Золотой мяч 2026",
            "Игрок месяца {{cite web |url=https ×7",
            "Орден Хорватской звезды с ликом Франьо Бучара (15 ноября 2023 года){{Cite web |url=https",
            "Игрок года в «Тоттенхэм Хотспур",
            "Награда",
            "Чемпион Германии ×2"
        ]);
        assert_eq!(
            merge_legacy_titles(
                Some(&titles),
                &[Honour {
                    title: "Обладатель «Золотого мяча»".to_owned(),
                    count: 1,
                    kind: "personal".to_owned(),
                    role: None
                }]
            ),
            vec![
                "Золотой мяч 2026",
                "Игрок месяца",
                "Орден Хорватской звезды с ликом Франьо Бучара (15 ноября 2023 года)",
                "Чемпион Германии ×2"
            ]
        );
    }

    #[test]
    fn structured_merge_preserves_external_provenance_and_max_count() {
        let previous = json!([{
            "title":"Обладатель «Золотого мяча» по версии France Football",
            "count":3, "kind":"personal",
            "source_url":"https://www.uefa.com/news-media/news/2026-ballon-dor/",
            "award_year":2026
        }]);
        let incoming = vec![Honour {
            title: "Обладатель «Золотого мяча»".to_owned(),
            count: 2,
            kind: "personal".to_owned(),
            role: None,
        }];
        let merged = merge_structured_honours(Some(&previous), &incoming);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0]["count"], 3);
        assert_eq!(merged[0]["source_url"], previous[0]["source_url"]);
        assert_eq!(merged[0]["award_year"], 2026);
    }

    #[test]
    fn structured_merge_corrects_personal_award_classification() {
        let previous = json!([{
            "title":"Обладательница «Золотого мяча»", "count":2, "kind":"team"
        }]);
        let incoming = vec![Honour {
            title: "Обладательница «Золотого мяча»".to_owned(),
            count: 3,
            kind: "personal".to_owned(),
            role: None,
        }];
        let merged = merge_structured_honours(Some(&previous), &incoming);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0]["kind"], "personal");
        assert_eq!(merged[0]["count"], 3);
    }

    #[test]
    fn internal_balanced_quotes_survive_legacy_label() {
        let incoming = [Honour {
            title: "Игрок года в «Тоттенхэм Хотспур»".to_owned(),
            count: 3,
            kind: "personal".to_owned(),
            role: None,
        }];
        assert_eq!(
            merge_legacy_titles(Some(&json!([])), &incoming),
            vec!["Игрок года в «Тоттенхэм Хотспур» ×3"]
        );
    }
}
