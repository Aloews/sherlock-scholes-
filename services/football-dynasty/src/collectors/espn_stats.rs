use std::collections::{HashMap, HashSet};
use chrono::{Duration, NaiveDate};
use serde::Serialize;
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

#[derive(Debug, Clone)]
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
    let normalized=strip_diacritics(name).to_lowercase().replace('ё',"е");
    let mut tokens=Vec::new(); let mut token=String::new();
    for c in normalized.chars() {
        if is_strip_char(c) { if !token.is_empty() { tokens.push(transliterate_token(&token)); token.clear(); } }
        else { token.push(c); }
    }
    if !token.is_empty() { tokens.push(transliterate_token(&token)); }
    tokens.sort(); tokens.concat()
}
pub fn active_cards_by_key(cards:&[CardRecord], current_club_ids:&HashSet<String>, category:&str)->HashMap<String,CardRecord> {
    let mut counts=HashMap::new();
    for card in cards.iter().filter(|card|card.category.as_deref()==Some(category)) {
        if let Some(name)=card.name_en.as_deref() { *counts.entry(card_key(name)).or_insert(0_usize)+=1; }
    }
    let mut result=HashMap::new();
    for card in cards.iter().filter(|card|card.category.as_deref()==Some(category)) {
        let Some(name)=card.name_en.as_deref() else {continue};
        let key=card_key(name); let has_club=current_club_ids.contains(&card.id);
        let unique_woman=category=="woman" && counts.get(&key)==Some(&1);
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
        event.get("id").is_some() && event.get("status").and_then(|status|status.get("type")).is_some()))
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
        let score=side.get("score").and_then(|v|v.as_str().and_then(|v|v.parse::<i16>().ok()).or_else(||v.as_i64().map(|n|n as i16)));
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
        let men=active_cards_by_key(&cards,&clubs,"player");
        let women=active_cards_by_key(&cards,&clubs,"woman");
        assert_eq!(men.len(),1);assert!(men.contains_key(&card_key("Kylian Mbappe")));
        assert!(!men.contains_key(&card_key("Ronaldo")));assert!(women.contains_key(&card_key("Aitana Bonmati")));
        assert!(!women.contains_key(&card_key("Marta")));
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
