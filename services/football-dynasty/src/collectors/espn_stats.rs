use std::collections::{HashMap, HashSet};
use chrono::{Datelike, Duration, NaiveDate};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

pub const LEAGUES: &[(&str, &str)] = &[
    ("eng.1", "English Premier League"),
    ("esp.1", "Spanish LALIGA"),
    ("ger.1", "German Bundesliga"),
    ("ita.1", "Italian Serie A"),
    ("fra.1", "French Ligue 1"),
    ("usa.1", "MLS"),
    ("bra.1", "Brazilian Serie A"),
    ("rus.1", "Russian Premier League"),
    ("ned.1", "Dutch Eredivisie"),
    ("por.1", "Portuguese Primeira Liga"),
    ("mex.1", "Mexican Liga BBVA MX"),
    ("arg.1", "Argentine Liga Profesional de Fútbol"),
    ("ksa.1", "Saudi Pro League"),
    ("uefa.champions", "UEFA Champions League"),
    ("eng.2", "English League Championship"),
    ("eng.3", "English League One"),
    ("eng.4", "English League Two"),
    ("ita.2", "Italian Serie B"),
    ("ger.2", "German 2. Bundesliga"),
    ("fra.2", "French Ligue 2"),
    ("esp.2", "Spanish LALIGA 2"),
    ("ned.2", "Dutch Keuken Kampioen Divisie"),
    ("bra.2", "Brazilian Serie B"),
    ("tur.1", "Turkish Super Lig"),
    ("bel.1", "Belgian Pro League"),
    ("sco.1", "Scottish Premiership"),
    ("aut.1", "Austrian Bundesliga"),
    ("gre.1", "Greek Super League"),
    ("den.1", "Danish Superliga"),
    ("swe.1", "Swedish Allsvenskan"),
    ("nor.1", "Norwegian Eliteserien"),
    ("jpn.1", "Japanese J.League"),
    ("chn.1", "Chinese Super League"),
    ("tha.1", "Thai League 1"),
    ("rsa.1", "South African Premiership"),
    ("col.1", "Colombian Primera A"),
    ("uru.1", "Liga AUF Uruguaya"),
    ("chi.1", "Chilean Primera División"),
    ("par.1", "Paraguayan Primera División"),
    ("ven.1", "Venezuelan Primera División"),
    ("bol.1", "Bolivian Liga Profesional"),
    ("uefa.europa", "UEFA Europa League"),
    ("uefa.europa.conf", "UEFA Conference League"),
    ("conmebol.libertadores", "CONMEBOL Libertadores"),
    ("conmebol.sudamericana", "CONMEBOL Sudamericana"),
    ("eng.w.1", "English Women's Super League"),
    ("esp.w.1", "Spanish Liga F"),
    ("fra.w.1", "French Premiere Ligue"),
    ("ned.w.1", "Dutch Vrouwen Eredivisie"),
    ("usa.nwsl", "NWSL"),
    ("usa.w.usl.1", "USL Super League"),
    ("uefa.wchampions", "UEFA Women's Champions League"),
    ("concacaf.champions", "Concacaf Champions Cup"),
    ("afc.champions", "AFC Champions League Elite"),
];
pub const WOMEN_LEAGUES: &[&str] = &[
    "eng.w.1",
    "esp.w.1",
    "fra.w.1",
    "ned.w.1",
    "usa.nwsl",
    "usa.w.usl.1",
    "uefa.wchampions",
];
const TRANSLIT: &[(&str, &str)] = &[
    ("shch","щ"),("sch","щ"),("zh","ж"),("kh","х"),("ch","ч"),("sh","ш"),
    ("ts","ц"),("ya","я"),("yu","ю"),("yo","ё"),("ye","е"),("ph","ф"),
    ("th","т"),("ck","к"),("ee","и"),("oo","у"),("ou","у"),("a","а"),
    ("b","б"),("c","к"),("d","д"),("e","е"),("f","ф"),("g","г"),("h","х"),
    ("i","и"),("j","ж"),("k","к"),("l","л"),("m","м"),("n","н"),("o","о"),
    ("p","п"),("q","к"),("r","р"),("s","с"),("t","т"),("u","у"),("v","в"),
    ("w","в"),("x","кс"),("y","й"),("z","з"),
];

#[derive(Debug, Clone, Deserialize)]
pub struct CardRecord { pub id:String, pub name_en:Option<String>, pub category:Option<String> }
#[derive(Debug, Clone)]
pub struct PlayerPerformance { pub name:String, pub played:bool, pub goals:i16, pub assists:i16, pub yellow:i16, pub red:i16 }
#[derive(Debug, Clone)]
pub struct MatchMeta { pub date:NaiveDate, pub league:String, pub home:String, pub away:String, pub home_score:Option<i16>, pub away_score:Option<i16> }
#[derive(Debug, Serialize)]
pub struct PlayerMatchStat {
    pub card_id:String, pub match_date:NaiveDate, pub tournament:String,
    pub home_team:String, pub away_team:String, pub home_score:Option<i16>,
    pub away_score:Option<i16>, pub minutes:Option<i16>, pub goals:i16,
    pub assists:i16, pub yellow:i16, pub red:i16, pub source:&'static str,
}

fn strip_diacritics(input:&str)->String {
    input.nfkd().filter(|c| !is_combining_mark(*c)).collect()
}
fn is_strip_char(c:char)->bool {
    matches!(c,' '|'\t'|'\n'|'\r'|'-'|'‐'|'‑'|'‒'|'–'|'—'|'_'|'.'|','|'('|')'|'['|']'|'{'|'}'|'\''|'"'|'«'|'»'|'·'|'•'|'/'|'\\'|'|')
        || c == char::from(96)
}
fn transliterate_token(token:&str)->String {
    let mut result=String::new();
    let mut offset=0;
    while offset<token.len() {
        let rest=&token[offset..];
        let mut matched=false;
        for width in (1..=4).rev() {
            if width>rest.len() || !rest.is_char_boundary(width) { continue; }
            let part=&rest[..width];
            if let Some((_,replacement))=TRANSLIT.iter().find(|(source,_)| *source==part) {
                result.push_str(replacement); offset+=width; matched=true; break;
            }
        }
        if !matched { let c=rest.chars().next().expect("non-empty token"); result.push(c); offset+=c.len_utf8(); }
    }
    result
}
pub fn card_key(name:&str)->String {
    let normalized=strip_diacritics(name).to_lowercase().replace('ß',"ss").replace('ς',"σ").replace('ё',"е");
    let mut tokens=Vec::new(); let mut token=String::new();
    for c in normalized.chars() {
        if is_strip_char(c) { if !token.is_empty() { tokens.push(transliterate_token(&token)); token.clear(); } }
        else { token.push(c); }
    }
    if !token.is_empty() { tokens.push(transliterate_token(&token)); }
    tokens.sort(); tokens.concat()
}
pub fn active_cards_by_key(cards:&[CardRecord], current_club_ids:&HashSet<String>)->HashMap<String,CardRecord> {
    let mut counts=HashMap::new();
    for card in cards {
        if let Some(name)=card.name_en.as_deref() { *counts.entry(card_key(name)).or_insert(0_usize)+=1; }
    }
    let mut result=HashMap::new();
    for card in cards {
        let Some(name)=card.name_en.as_deref() else {continue};
        let key=card_key(name);
        let has_club=current_club_ids.contains(&card.id);
        let unique_woman=card.category.as_deref()==Some("woman") && counts.get(&key)==Some(&1);
        if has_club || unique_woman { result.entry(key).or_insert_with(||card.clone()); }
    }
    result
}
fn stat_value(entry:&Value,name:&str)->i16 {
    let Some(stats)=entry.get("stats").and_then(Value::as_array) else {return 0};
    let Some(item)=stats.iter().find(|item|item.get("name").and_then(Value::as_str)==Some(name)) else {return 0};
    if let Some(value)=item.get("value") {
        if let Some(number)=value.as_i64(){return number.clamp(0,i16::MAX as i64) as i16;}
        if let Some(number)=value.as_f64(){return (number as i64).clamp(0,i16::MAX as i64) as i16;}
    }
    item.get("displayValue").and_then(Value::as_str).and_then(|v|v.trim().parse::<i16>().ok()).unwrap_or(0)
}
fn player_name(entry:&Value)->Option<String> {
    let athlete=entry.get("athlete")?;
    let name=athlete.get("displayName").and_then(Value::as_str)
        .or_else(||athlete.get("fullName").and_then(Value::as_str))?.trim();
    (!name.is_empty()).then(||name.to_owned())
}
pub fn has_roster_data(summary:&Value)->bool {
    let Some(rosters)=summary.get("rosters").and_then(Value::as_array) else{return false};
    rosters.len()>=2 && rosters.iter().all(|roster|roster.get("roster").and_then(Value::as_array)
        .is_some_and(|players|players.iter().any(|entry|player_name(entry).is_some())))
}
pub fn parse_player_rows(summary:&Value)->Vec<PlayerPerformance> {
    let mut result=Vec::new();
    let Some(rosters)=summary.get("rosters").and_then(Value::as_array) else{return result};
    for roster in rosters {
        let Some(entries)=roster.get("roster").and_then(Value::as_array) else{continue};
        for entry in entries {
            let Some(name)=player_name(entry) else{continue};
            let played=entry.get("starter").and_then(Value::as_bool)==Some(true)
                || entry.get("subbedIn").and_then(Value::as_bool)==Some(true)
                || stat_value(entry,"appearances")>0;
            result.push(PlayerPerformance{name,played,goals:stat_value(entry,"totalGoals"),
                assists:stat_value(entry,"goalAssists"),yellow:stat_value(entry,"yellowCards"),red:stat_value(entry,"redCards")});
        }
    }
    result
}
pub fn scoreboard_is_valid(value:&Value)->bool {
    value.get("events").and_then(Value::as_array).is_some_and(|events|events.iter().all(|event|
        event.get("id").is_some_and(|id| id.as_str().is_some_and(|value| !value.is_empty()) || id.as_i64().is_some_and(|value| value != 0))
            && event.get("status").and_then(|status|status.get("type")).is_some_and(Value::is_object)))
}
pub fn completed_events(value:&Value)->Vec<(String,Option<String>)> {
    value.get("events").and_then(Value::as_array).map(|events|events.iter()
        .filter(|event|event.get("status").and_then(|s|s.get("type")).and_then(|k|k.get("completed"))
            .and_then(Value::as_bool)==Some(true))
        .filter_map(|event|{
            let id=event.get("id")?.as_str()?.to_owned();
            let date=event.get("date").and_then(Value::as_str)
                .map(|v|v.chars().take(10).collect::<String>()).filter(|v|!v.is_empty());
            Some((id,date))
        }).collect()).unwrap_or_default()
}
pub fn within_span(event_date:Option<&str>,first:NaiveDate,last:NaiveDate)->bool {
    let Some(raw)=event_date.filter(|v|!v.is_empty()) else{return true};
    let Ok(date)=NaiveDate::parse_from_str(raw,"%Y-%m-%d") else{return false};
    date>=first-Duration::days(1) && date<=last+Duration::days(1)
}
pub fn month_windows(days:i64,today:NaiveDate)->Vec<String> {
    let first=today-Duration::days(days.max(1)-1); let mut cursor=today; let mut months=Vec::new();
    while cursor>=first {
        let key=format!("{:04}{:02}",cursor.year(),cursor.month());
        if months.last()!=Some(&key){months.push(key);}
        cursor-=Duration::days(1);
    }
    months
}
pub fn parse_match_meta(summary:&Value)->Option<MatchMeta> {
    let header=summary.get("header")?;
    let competitions=header.get("competitions")?.as_array()?;
    let date=competitions.iter().filter_map(|item|item.get("date").and_then(Value::as_str))
        .filter_map(|raw|raw.get(..10)).find_map(|raw|NaiveDate::parse_from_str(raw,"%Y-%m-%d").ok())?;
    let competition=competitions.first()?;
    let competitors=competition.get("competitors").and_then(Value::as_array)?;
    let mut home=None;let mut away=None;let mut home_score=None;let mut away_score=None;
    for side in competitors {
        let name=side.get("team").and_then(|team|team.get("displayName")).and_then(Value::as_str).map(str::to_owned);
        let score=side.get("score").and_then(|v|v.as_str().and_then(|v|v.parse::<i16>().ok()).or_else(||v.as_i64().map(|n|n as i16).or_else(||v.as_f64().map(|n|n as i64 as i16))));
        match side.get("homeAway").and_then(Value::as_str) {
            Some("home")=>{home=name;home_score=score;}
            Some("away")=>{away=name;away_score=score;}
            _=>{}
        }
    }
    if home.is_none() && competitors.len()==2 {
        home=competitors[0].get("team").and_then(|team|team.get("displayName")).and_then(Value::as_str).map(str::to_owned);
        away=competitors[1].get("team").and_then(|team|team.get("displayName")).and_then(Value::as_str).map(str::to_owned);
    }
    let league=header.get("league").and_then(|l|l.get("name")).and_then(Value::as_str).unwrap_or("").to_owned();
    Some(MatchMeta{date,league,home:home.unwrap_or_default(),away:away.unwrap_or_default(),home_score,away_score})
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn card(id:&str,name:&str,category:&str)->CardRecord {
        CardRecord{id:id.into(),name_en:Some(name.into()),category:Some(category.into())}
    }
    #[test] fn exact_matching_never_assigns_near_names() {
        assert_eq!(card_key("Jukić"),card_key("Jukic"));
        assert_eq!(card_key("Kylian Mbappe"),card_key("Mbappe Kylian"));
        assert_eq!(card_key("Артём"),card_key("Артем"));
        assert_ne!(card_key("Marco Pellegrino"),card_key("Mark Pellegrino"));
        assert_ne!(card_key("Lucas Romero"),card_key("Luka Romero"));
        assert_ne!(card_key("Josef Martínez"),card_key("Josep Martínez"));
    }
    #[test] fn active_cards_keep_existing_women_and_men_rules() {
        let cards=vec![card("legend","Ronaldo","player"),card("active","Kylian Mbappe","player"),
            card("woman-a","Aitana Bonmati","woman"),card("woman-b","Marta","woman"),card("woman-c","Marta","woman")];
        let clubs=HashSet::from(["active".to_owned()]);
        let men_cards=cards.iter().filter(|card|card.category.as_deref()==Some("player")).cloned().collect::<Vec<_>>();
        let women_cards=cards.iter().filter(|card|card.category.as_deref()==Some("woman")).cloned().collect::<Vec<_>>();
        let men=active_cards_by_key(&men_cards,&clubs);
        let women=active_cards_by_key(&women_cards,&clubs);
        assert_eq!(men.len(),1);assert!(men.contains_key(&card_key("Kylian Mbappe")));
        assert!(!men.contains_key(&card_key("Ronaldo")));assert!(women.contains_key(&card_key("Aitana Bonmati")));
        assert!(!women.contains_key(&card_key("Marta")));
    }
    #[test] fn duplicate_name_in_other_category_blocks_unverified_women_card() {
        let mixed=vec![card("male","Marta","player"),card("woman","Marta","woman")];
        let none=HashSet::new();
        assert!(active_cards_by_key(&mixed,&none).is_empty());
        let women=mixed.iter().filter(|row|row.category.as_deref()==Some("woman")).cloned().collect::<Vec<_>>();
        let eligible=active_cards_by_key(&women,&none);
        assert!(eligible.contains_key(&card_key("Marta")));
    }
    #[test] fn scoreboard_rejects_malformed_http_200() {
        assert!(scoreboard_is_valid(&json!({"events":[]})));
        assert!(!scoreboard_is_valid(&json!({"foo":[]})));
        assert!(!scoreboard_is_valid(&json!({"events":[null]})));
        assert!(scoreboard_is_valid(&json!({"events":[{"id":"1","status":{"type":{"completed":true}}}]})));
    }
    #[test] fn summary_preserves_roster_score_and_date_contract() {
        let summary=json!({"header":{"league":{"name":"MLS"},"competitions":[{"date":"2026-08-15T23:30Z","competitors":[
            {"homeAway":"home","score":"2","team":{"displayName":"Atlanta United FC"}},
            {"homeAway":"away","score":"1","team":{"displayName":"Red Bull New York"}}]}]},
            "rosters":[{"roster":[{"starter":true,"athlete":{"displayName":"Tristan Muyumba"},"stats":[
                {"name":"appearances","value":1},{"name":"totalGoals","value":1}]}]},
                {"roster":[{"subbedIn":true,"athlete":{"fullName":"Emil Forsberg"},"stats":[{"name":"goalAssists","displayValue":"2"}]}]}]});
        assert!(has_roster_data(&summary));let meta=parse_match_meta(&summary).unwrap();
        assert_eq!(meta.date.to_string(),"2026-08-15");assert_eq!(meta.league,"MLS");
        assert_eq!((meta.home_score,meta.away_score),(Some(2),Some(1)));
        let players=parse_player_rows(&summary);assert_eq!(players.len(),2);
        assert!(players.iter().all(|p|p.played));assert_eq!(players[0].goals,1);assert_eq!(players[1].assists,2);
    }
    #[test] fn date_windows_cover_month_boundaries() {
        let today=NaiveDate::from_ymd_opt(2026,9,13).unwrap();
        assert_eq!(month_windows(2,today),vec!["202609"]);
        assert_eq!(month_windows(20,today),vec!["202609","202608"]);
        assert_eq!(month_windows(40,NaiveDate::from_ymd_opt(2026,1,20).unwrap()),vec!["202601","202512"]);
        let first=NaiveDate::from_ymd_opt(2026,9,12).unwrap();
        assert!(within_span(Some("2026-09-11"),first,today));assert!(within_span(Some("2026-09-14"),first,today));
        assert!(!within_span(Some("2026-09-10"),first,today));assert!(within_span(None,first,today));
    }
    #[test] fn all_live_leagues_are_kept() {
        assert!(LEAGUES.len()>=50);assert_eq!(WOMEN_LEAGUES.len(),7);
        for code in ["eng.1","esp.1","ger.1","ita.1","fra.1","usa.1","bra.1","rus.1","ned.1","por.1","mex.1","arg.1","ksa.1","uefa.champions"] {
            assert!(LEAGUES.iter().any(|(known,_)|*known==code));
        }
    }
}


use std::{env, error::Error, io};
use reqwest::{Client, StatusCode};
use tokio::time::{Duration as TokioDuration, sleep};

type CollectorError = Box<dyn Error + Send + Sync>;
type CollectorResult<T> = Result<T, CollectorError>;

const ESPN_BASE: &str = "https://site.api.espn.com/apis/site/v2/sports/soccer";
const USER_AGENT: &str = "sherlock-scholes-bot/1.0 (+https://github.com/Aloews/sherlock-scholes-)";
const PAGE_ROWS: usize = 1000;
const UPSERT_BATCH: usize = 500;
const SOURCE_DELAY_MS: u64 = 400;
const RETRY_CODES: [u16; 6] = [408, 429, 500, 502, 503, 504];

#[derive(Debug, Deserialize)]
struct ClubCardRecord {
    card_id: String,
}

fn collector_error(message: impl Into<String>) -> CollectorError {
    Box::new(io::Error::other(message.into()))
}

fn retryable(status: StatusCode) -> bool {
    RETRY_CODES.contains(&status.as_u16())
}

async fn supabase_get<T: DeserializeOwned>(
    client: &Client,
    url: &str,
    key: &str,
    label: &str,
) -> CollectorResult<T> {
    for attempt in 0..3 {
        let response = client.get(url)
            .header("apikey", key)
            .bearer_auth(key)
            .timeout(TokioDuration::from_secs(60))
            .send().await;
        match response {
            Ok(response) if response.status().is_success() => {
                return response.json::<T>().await.map_err(|error|
                    collector_error(format!("{label}: invalid JSON: {error}")));
            }
            Ok(response) if retryable(response.status()) && attempt < 2 => {
                let wait = 2_u64.pow(attempt + 1);
                eprintln!("   {label}: HTTP {} — retry in {wait}s", response.status());
                sleep(TokioDuration::from_secs(wait)).await;
            }
            Ok(response) => {
                let status = response.status();
                let body = response.text().await.unwrap_or_default();
                return Err(collector_error(format!("{label}: HTTP {status}: {}",
                    body.chars().take(400).collect::<String>())));
            }
            Err(error) if attempt < 2 => {
                let wait = 2_u64.pow(attempt + 1);
                eprintln!("   {label}: {error} — retry in {wait}s");
                sleep(TokioDuration::from_secs(wait)).await;
            }
            Err(error) => return Err(Box::new(error)),
        }
    }
    Err(collector_error(format!("{label}: retry loop exhausted")))
}

async fn load_cards(client: &Client, base: &str, key: &str) -> CollectorResult<Vec<CardRecord>> {
    let mut result = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let mut url = format!(
            "{}/rest/v1/cards?select=id,name_en,category&active=eq.true&category=in.(player,woman)&name_en=not.is.null&order=id.asc&limit={}",
            base.trim_end_matches('/'), PAGE_ROWS
        );
        if let Some(last) = &cursor {
            url.push_str(&format!("&id=gt.{last}"));
        }
        let page: Vec<CardRecord> = supabase_get(client, &url, key, "cards").await?;
        if page.is_empty() { break; }
        let count = page.len();
        cursor = page.last().map(|card| card.id.clone());
        result.extend(page);
        if count < PAGE_ROWS { break; }
    }
    Ok(result)
}

async fn load_current_club_ids(
    client: &Client, base: &str, key: &str
) -> CollectorResult<HashSet<String>> {
    let mut result = HashSet::new();
    let mut cursor: Option<String> = None;
    loop {
        let mut url = format!(
            "{}/rest/v1/card_current_club?select=card_id&order=card_id.asc&limit={}",
            base.trim_end_matches('/'), PAGE_ROWS
        );
        if let Some(last) = &cursor {
            url.push_str(&format!("&card_id=gt.{last}"));
        }
        let page: Vec<ClubCardRecord> = supabase_get(client, &url, key, "card_current_club").await?;
        if page.is_empty() { break; }
        let count = page.len();
        cursor = page.last().map(|row| row.card_id.clone());
        result.extend(page.into_iter().map(|row| row.card_id));
        if count < PAGE_ROWS { break; }
    }
    Ok(result)
}

async fn fetch_espn(client: &Client, url: &str) -> Option<Value> {
    let response = match client.get(url)
        .header("User-Agent", USER_AGENT)
        .timeout(TokioDuration::from_secs(30))
        .send().await {
        Ok(response) if response.status().is_success() => response,
        Ok(response) => {
            eprintln!("   !! ESPN HTTP {} {}", response.status(), url);
            return None;
        }
        Err(error) => {
            eprintln!("   !! ESPN {url}: {error}");
            return None;
        }
    };
    match response.json::<Value>().await {
        Ok(value) => Some(value),
        Err(error) => {
            eprintln!("   !! ESPN invalid JSON {url}: {error}");
            None
        }
    }
}

async fn upsert_batch(
    client: &Client,
    base: &str,
    key: &str,
    batch: &[PlayerMatchStat],
) -> CollectorResult<()> {
    let url = format!(
        "{}/rest/v1/player_match_stats?on_conflict=card_id,match_date,tournament",
        base.trim_end_matches('/')
    );
    for attempt in 0..3 {
        let response = client.post(&url)
            .header("apikey", key)
            .bearer_auth(key)
            .header("Prefer", "resolution=merge-duplicates,return=minimal")
            .timeout(TokioDuration::from_secs(90))
            .json(batch)
            .send().await;
        match response {
            Ok(response) if response.status().is_success() => return Ok(()),
            Ok(response) if retryable(response.status()) && attempt < 2 => {
                let wait = 2_u64.pow(attempt + 1);
                eprintln!("   player_match_stats upsert: HTTP {} — retry in {wait}s",
                    response.status());
                sleep(TokioDuration::from_secs(wait)).await;
            }
            Ok(response) => {
                let status = response.status();
                let body = response.text().await.unwrap_or_default();
                return Err(collector_error(format!("player_match_stats upsert HTTP {status}: {}",
                    body.chars().take(400).collect::<String>())));
            }
            Err(error) if attempt < 2 => {
                let wait = 2_u64.pow(attempt + 1);
                eprintln!("   player_match_stats upsert: {error} — retry in {wait}s");
                sleep(TokioDuration::from_secs(wait)).await;
            }
            Err(error) => return Err(Box::new(error)),
        }
    }
    Err(collector_error("player_match_stats upsert retry loop exhausted"))
}

async fn write_rows(
    client: &Client, base: &str, key: &str, rows: Vec<PlayerMatchStat>
) -> CollectorResult<usize> {
    let mut seen = HashSet::new();
    let mut unique = Vec::new();
    for row in rows {
        let identity = (row.card_id.clone(), row.match_date, row.tournament.clone());
        if seen.insert(identity) { unique.push(row); }
    }
    for batch in unique.chunks(UPSERT_BATCH) {
        upsert_batch(client, base, key, batch).await?;
    }
    Ok(unique.len())
}

fn selected_leagues(input: Option<&str>) -> CollectorResult<Vec<(&'static str, &'static str)>> {
    let Some(input) = input else { return Ok(LEAGUES.to_vec()); };
    let mut selected = Vec::new();
    for code in input.split(',').map(str::trim).filter(|code| !code.is_empty()) {
        let league = LEAGUES.iter().copied().find(|(known, _)| *known == code)
            .ok_or_else(|| collector_error(format!("unknown ESPN league code: {code}")))?;
        if !selected.iter().any(|(known, _)| *known == league.0) {
            selected.push(league);
        }
    }
    Ok(selected)
}

pub async fn collect(days: i64, dry_run: bool, only: Option<&str>) -> i32 {
    let leagues = match selected_leagues(only) {
        Ok(value) => value,
        Err(error) => { eprintln!("{error}"); return 2; }
    };
    let base = env::var("SUPABASE_URL").unwrap_or_default();
    let key = env::var("SUPABASE_KEY").unwrap_or_default();
    if base.trim().is_empty() || key.trim().is_empty() {
        eprintln!("SUPABASE_URL / SUPABASE_KEY are required");
        return 2;
    }
    let client = match Client::builder().user_agent(USER_AGENT).build() {
        Ok(client) => client,
        Err(error) => { eprintln!("cannot create HTTP client: {error}"); return 2; }
    };
    let cards = match load_cards(&client, &base, &key).await {
        Ok(value) => value,
        Err(error) => { eprintln!("cards read failed: {error}"); return 1; }
    };
    let clubs = match load_current_club_ids(&client, &base, &key).await {
        Ok(value) => value,
        Err(error) => { eprintln!("card_current_club read failed: {error}"); return 1; }
    };
    let men_cards = cards.iter().filter(|card| card.category.as_deref() == Some("player")).cloned().collect::<Vec<_>>();
    let women_cards = cards.iter().filter(|card| card.category.as_deref() == Some("woman")).cloned().collect::<Vec<_>>();
    let men = active_cards_by_key(&men_cards, &clubs);
    let women = active_cards_by_key(&women_cards, &clubs);
    println!("cards eligible for exact matching: men={}, women={}", men.len(), women.len());

    let today = chrono::Utc::now().date_naive();
    let days = days.max(1);
    let first = today - Duration::days(days - 1);
    let windows = month_windows(days, today);
    let mut total_rows = 0_usize;
    let mut seen_events = 0_usize;
    let mut unmatched = 0_usize;
    let mut written = 0_usize;
    let mut failed = Vec::new();

    for (league, _) in leagues {
        let eligible = if WOMEN_LEAGUES.contains(&league) { &women } else { &men };
        let mut ids = Vec::new();
        let mut seen_ids = HashSet::new();
        let mut league_failed = false;

        for month in &windows {
            let url = format!("{ESPN_BASE}/{league}/scoreboard?dates={month}&limit=1000");
            let board = fetch_espn(&client, &url).await;
            sleep(TokioDuration::from_millis(SOURCE_DELAY_MS)).await;
            let Some(board) = board.filter(scoreboard_is_valid) else {
                eprintln!("   !! {league}: invalid or unavailable scoreboard");
                league_failed = true;
                continue;
            };
            for (event_id, event_date) in completed_events(&board) {
                if seen_ids.contains(&event_id) { continue; }
                if !within_span(event_date.as_deref(), first, today) { continue; }
                seen_ids.insert(event_id.clone());
                ids.push(event_id);
            }
        }

        let mut rows = Vec::new();
        for event_id in &ids {
            let url = format!("{ESPN_BASE}/{league}/summary?event={event_id}");
            let summary = fetch_espn(&client, &url).await;
            sleep(TokioDuration::from_millis(SOURCE_DELAY_MS)).await;
            let Some(summary) = summary else {
                eprintln!("   !! {league} event {event_id}: summary unavailable");
                league_failed = true;
                continue;
            };
            let Some(meta) = parse_match_meta(&summary).filter(|_| has_roster_data(&summary)) else {
                eprintln!("   !! {league} event {event_id}: incomplete summary (metadata/rosters)");
                league_failed = true;
                continue;
            };
            seen_events += 1;
            for player in parse_player_rows(&summary).into_iter().filter(|player| player.played) {
                let card_key = card_key(&player.name);
                let Some(card) = eligible.get(&card_key) else {
                    unmatched += 1;
                    continue;
                };
                rows.push(PlayerMatchStat {
                    card_id: card.id.clone(),
                    match_date: meta.date,
                    tournament: if meta.league.is_empty() { league.to_owned() } else { meta.league.clone() },
                    home_team: meta.home.clone(),
                    away_team: meta.away.clone(),
                    home_score: meta.home_score,
                    away_score: meta.away_score,
                    minutes: None,
                    goals: player.goals,
                    assists: player.assists,
                    yellow: player.yellow,
                    red: player.red,
                    source: "espn",
                });
            }
        }

        total_rows += rows.len();
        println!("  {:22} matches {:4}  rows {:5}", league, ids.len(), rows.len());
        if dry_run {
            for row in rows.iter().take(3) {
                println!("     {} {} {} g{} a{}", row.match_date, row.tournament,
                    &row.card_id[..row.card_id.len().min(8)], row.goals, row.assists);
            }
        } else if !rows.is_empty() {
            match write_rows(&client, &base, &key, rows).await {
                Ok(count) => written += count,
                Err(error) => {
                    eprintln!("   !! {league} write failed: {error}");
                    league_failed = true;
                }
            }
        }
        if league_failed && !failed.contains(&league.to_owned()) {
            failed.push(league.to_owned());
        }
    }

    println!("matches read: {seen_events}, rows for our cards: {total_rows}, players not in the deck: {unmatched}");
    if dry_run { println!("dry-run: no rows written"); } else { println!("written: {written}"); }
    if failed.is_empty() {
        0
    } else {
        eprintln!("FAILED LEAGUES: {}", failed.join(", "));
        1
    }
}

pub fn run_cli() -> i32 {
    let mut days = 2_i64;
    let mut dry_run = false;
    let mut leagues: Option<String> = None;
    let mut args = env::args().skip(1);
    while let Some(argument) = args.next() {
        match argument.as_str() {
            "--days" => {
                let Some(value) = args.next() else { eprintln!("--days requires a value"); return 2; };
                match value.parse::<i64>() {
                    Ok(parsed) => days = parsed.max(1),
                    Err(_) => { eprintln!("--days must be an integer"); return 2; }
                }
            }
            "--leagues" => {
                let Some(value) = args.next() else { eprintln!("--leagues requires codes"); return 2; };
                leagues = Some(value);
            }
            "--dry-run" => dry_run = true,
            "--help" | "-h" => {
                println!("espn_stats [--days N] [--leagues code,code] [--dry-run]");
                return 0;
            }
            unknown => { eprintln!("unknown argument: {unknown}"); return 2; }
        }
    }
    match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(runtime) => runtime.block_on(collect(days, dry_run, leagues.as_deref())),
        Err(error) => { eprintln!("cannot start async runtime: {error}"); 2 }
    }
}
