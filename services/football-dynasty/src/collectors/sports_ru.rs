use std::{collections::HashMap, sync::OnceLock};

use chrono::NaiveDate;
use regex::Regex;
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

const STRIP_CHARS: &str = " \t\n\r-‐‑‒–—_.,()[]{}'\"\x60«»·•/\\|";
const TRANSLIT: &[(&str, &str)] = &[
    ("shch", "щ"),
    ("sch", "щ"),
    ("zh", "ж"),
    ("kh", "х"),
    ("ch", "ч"),
    ("sh", "ш"),
    ("ts", "ц"),
    ("ya", "я"),
    ("yu", "ю"),
    ("yo", "ё"),
    ("ye", "е"),
    ("ph", "ф"),
    ("th", "т"),
    ("ck", "к"),
    ("ee", "и"),
    ("oo", "у"),
    ("ou", "у"),
    ("a", "а"),
    ("b", "б"),
    ("c", "к"),
    ("d", "д"),
    ("e", "е"),
    ("f", "ф"),
    ("g", "г"),
    ("h", "х"),
    ("i", "и"),
    ("j", "ж"),
    ("k", "к"),
    ("l", "л"),
    ("m", "м"),
    ("n", "н"),
    ("o", "о"),
    ("p", "п"),
    ("q", "к"),
    ("r", "р"),
    ("s", "с"),
    ("t", "т"),
    ("u", "у"),
    ("v", "в"),
    ("w", "в"),
    ("x", "кс"),
    ("y", "й"),
    ("z", "з"),
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SquadPlayer {
    pub slug: String,
    pub name_ru: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PersonNames {
    pub name_ru: Option<String>,
    pub name_latin: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MatchRow {
    pub date: NaiveDate,
    pub tournament: String,
    pub home: String,
    pub away: String,
    pub home_score: Option<i16>,
    pub away_score: Option<i16>,
    pub minutes: i16,
    pub goals: i16,
    pub assists: i16,
    pub yellow: i16,
    pub red: i16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StatTotals {
    pub goals: i64,
    pub assists: i64,
    pub yellow: i64,
    pub red: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatMismatch {
    pub field: &'static str,
    pub summed: i64,
    pub printed: i64,
}

fn re(pattern: &'static str, cache: &'static OnceLock<Regex>) -> &'static Regex {
    cache.get_or_init(|| Regex::new(pattern).expect("static Sports.ru regex is valid"))
}

fn html_text(html: &str) -> String {
    static TAG: OnceLock<Regex> = OnceLock::new();
    let no_tags = re(r"<[^>]+>", &TAG).replace_all(html, " ");
    no_tags
        .replace("&minus;", "−")
        .replace("&mdash;", "—")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#039;", "'")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn parse_int(value: &str) -> i16 {
    static INT: OnceLock<Regex> = OnceLock::new();
    re(r"-?\d+", &INT)
        .find(value)
        .and_then(|m| m.as_str().parse::<i16>().ok())
        .unwrap_or(0)
}

pub fn parse_ru_date(value: &str) -> Option<NaiveDate> {
    static DATE: OnceLock<Regex> = OnceLock::new();
    let capture = re(r"(\d{2})\.(\d{2})\.(\d{4})", &DATE).captures(value)?;
    let day = capture.get(1)?.as_str().parse::<u32>().ok()?;
    let month = capture.get(2)?.as_str().parse::<u32>().ok()?;
    let year = capture.get(3)?.as_str().parse::<i32>().ok()?;
    NaiveDate::from_ymd_opt(year, month, day)
}

pub fn parse_club_slugs(html: &str) -> Vec<String> {
    static CLUB: OnceLock<Regex> = OnceLock::new();
    let regex = re(
        r#"href="https?://[a-z.]*sports\.ru/football/club/([a-z0-9-]+)/""#,
        &CLUB,
    );
    let mut seen = std::collections::HashSet::new();
    regex
        .captures_iter(html)
        .filter_map(|capture| capture.get(1).map(|m| m.as_str().to_owned()))
        .filter(|slug| seen.insert(slug.clone()))
        .collect()
}

pub fn parse_squad(html: &str) -> Vec<SquadPlayer> {
    static BLOCK: OnceLock<Regex> = OnceLock::new();
    static PERSON: OnceLock<Regex> = OnceLock::new();
    let Some(block) = re(
        r#"(?s)b-tag-team-squad__content">(.*?)(?:</section>|<div class="b-up-button)"#,
        &BLOCK,
    )
    .captures(html)
    .and_then(|capture| capture.get(1)) else {
        return Vec::new();
    };

    let regex = re(
        r#"href="https?://[a-z.]*sports\.ru/football/person/([a-z0-9-]+)/"[^>]*>\s*([^<]{1,80}?)\s*<"#,
        &PERSON,
    );
    let mut seen = std::collections::HashSet::new();
    let mut result = Vec::new();
    for capture in regex.captures_iter(block.as_str()) {
        let Some(slug) = capture.get(1).map(|m| m.as_str().to_owned()) else {
            continue;
        };
        let name_ru = capture
            .get(2)
            .map(|m| html_text(m.as_str()))
            .unwrap_or_default();
        if !name_ru.is_empty() && seen.insert(slug.clone()) {
            result.push(SquadPlayer { slug, name_ru });
        }
    }
    result
}

pub fn fold_latin(value: &str) -> String {
    let decomposed = value
        .nfkd()
        .filter(|ch| !is_combining_mark(*ch))
        .collect::<String>();
    let mut output = String::new();
    for ch in decomposed.chars() {
        let replacement = match ch {
            'ø' => "o",
            'Ø' => "O",
            'đ' => "d",
            'Đ' => "D",
            'ł' => "l",
            'Ł' => "L",
            'ı' => "i",
            'İ' => "I",
            'ŀ' => "l",
            'ß' => "ss",
            'þ' => "th",
            'Þ' => "Th",
            'ð' => "d",
            'Ð' => "D",
            'æ' => "ae",
            'Æ' => "Ae",
            'œ' => "oe",
            'Œ' => "Oe",
            _ => {
                output.push(ch);
                continue;
            }
        };
        output.push_str(replacement);
    }
    output
}

pub fn parse_person_names(html: &str) -> PersonNames {
    static H1: OnceLock<Regex> = OnceLock::new();
    static ALT: OnceLock<Regex> = OnceLock::new();
    static SUFFIX: OnceLock<Regex> = OnceLock::new();
    let mut name_ru = re(r"(?s)<h1[^>]*>(.*?)</h1>", &H1)
        .captures(html)
        .and_then(|capture| capture.get(1))
        .map(|m| html_text(m.as_str()));
    if let Some(name) = name_ru.as_mut() {
        *name = re(r"\s*[-–—]\s*статистика\s*$", &SUFFIX)
            .replace(name, "")
            .trim()
            .to_owned();
        if name.is_empty() {
            name_ru = None;
        }
    }
    let name_latin = re(r#"(?s)tag-name-alt-name[^>]*>(.*?)</"#, &ALT)
        .captures(html)
        .and_then(|capture| capture.get(1))
        .map(|m| html_text(m.as_str()))
        .filter(|value| !value.is_empty());
    PersonNames {
        name_ru,
        name_latin,
    }
}

pub fn slug_candidates(name_latin: &str) -> Vec<String> {
    let folded = fold_latin(name_latin).to_lowercase();
    let parts = folded
        .split(|ch: char| !ch.is_ascii_alphanumeric())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>();
    if parts.is_empty() {
        return Vec::new();
    }
    let mut result = vec![parts.join("-")];
    if parts.len() > 1 {
        for value in [
            parts[1..].join("-"),
            parts[parts.len() - 1].to_owned(),
            parts[0].to_owned(),
        ] {
            if !result.contains(&value) {
                result.push(value);
            }
        }
    }
    result
}

fn folded_tokens(name: &str) -> Vec<String> {
    let folded = name
        .to_lowercase()
        .replace(['ß', 'ẞ'], "ss")
        .replace('ς', "σ")
        .replace('ſ', "s")
        .replace('ﬀ', "ff")
        .replace('ﬁ', "fi")
        .replace('ﬂ', "fl")
        .replace('ﬃ', "ffi")
        .replace('ﬄ', "ffl")
        .replace(['ﬅ', 'ﬆ'], "st")
        .replace('ё', "е");
    let mut tokens = Vec::new();
    let mut current = String::new();
    for ch in folded.chars() {
        if STRIP_CHARS.contains(ch) {
            if !current.is_empty() {
                tokens.push(std::mem::take(&mut current));
            }
        } else {
            current.push(ch);
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

fn transliterate_token(token: &str) -> String {
    let mut output = String::new();
    let mut offset = 0;
    while offset < token.len() {
        let rest = &token[offset..];
        let mut matched = false;
        for width in (1..=4).rev() {
            if width > rest.len() || !rest.is_char_boundary(width) {
                continue;
            }
            if let Some((_, replacement)) = TRANSLIT
                .iter()
                .find(|(source, _)| *source == &rest[..width])
            {
                output.push_str(replacement);
                offset += width;
                matched = true;
                break;
            }
        }
        if !matched {
            let ch = rest
                .chars()
                .next()
                .expect("non-empty transliteration remainder");
            output.push(ch);
            offset += ch.len_utf8();
        }
    }
    output
}

pub fn canonical_key(name: &str) -> String {
    let mut tokens = folded_tokens(name)
        .iter()
        .map(|token| transliterate_token(token))
        .collect::<Vec<_>>();
    tokens.sort();
    tokens.concat()
}

fn longest_common_block(a: &[char], b: &[char]) -> (usize, usize, usize) {
    // difflib.SequenceMatcher tie-breaks by earliest position in a, then b.
    let mut previous = vec![0_usize; b.len() + 1];
    let mut best = (0_usize, 0_usize, 0_usize);
    for (i, left) in a.iter().enumerate() {
        let mut current = vec![0_usize; b.len() + 1];
        for (j, right) in b.iter().enumerate() {
            if left == right {
                current[j + 1] = previous[j] + 1;
                if current[j + 1] > best.2 {
                    best = (
                        i + 1 - current[j + 1],
                        j + 1 - current[j + 1],
                        current[j + 1],
                    );
                }
            }
        }
        previous = current;
    }
    best
}

fn matching_chars(a: &[char], b: &[char]) -> usize {
    if a.is_empty() || b.is_empty() {
        return 0;
    }
    let (a_start, b_start, size) = longest_common_block(a, b);
    if size == 0 {
        return 0;
    }
    matching_chars(&a[..a_start], &b[..b_start])
        + size
        + matching_chars(&a[a_start + size..], &b[b_start + size..])
}

pub fn similarity(a: &str, b: &str) -> f64 {
    let left = a.chars().collect::<Vec<_>>();
    let right = b.chars().collect::<Vec<_>>();
    if left.is_empty() && right.is_empty() {
        return 1.0;
    }
    let denominator = left.len() + right.len();
    let real_quick = 2 * left.len().min(right.len());
    if denominator == 0 {
        return 1.0;
    }
    let real_quick_ratio = real_quick as f64 / denominator as f64;
    // Match difflib.SequenceMatcher: this is a cheap upper bound, not an
    // approximation of the final score.
    if real_quick_ratio < 0.85 {
        return real_quick_ratio;
    }

    let mut counts = HashMap::<char, usize>::new();
    for ch in &right {
        *counts.entry(*ch).or_default() += 1;
    }
    let mut available = counts;
    let mut quick_matches = 0_usize;
    for ch in &left {
        if let Some(count) = available.get_mut(ch)
            && *count > 0
        {
            *count -= 1;
            quick_matches += 1;
        }
    }
    let quick_ratio = (2 * quick_matches) as f64 / denominator as f64;
    if quick_ratio < 0.85 {
        return quick_ratio;
    }
    (2 * matching_chars(&left, &right)) as f64 / denominator as f64
}

pub fn parse_match_rows(html: &str) -> Vec<MatchRow> {
    static ROW: OnceLock<Regex> = OnceLock::new();
    static DETAILS: OnceLock<Regex> = OnceLock::new();
    static DATE: OnceLock<Regex> = OnceLock::new();
    static HEADING: OnceLock<Regex> = OnceLock::new();
    static SCORE: OnceLock<Regex> = OnceLock::new();
    static CELL: OnceLock<Regex> = OnceLock::new();

    let row_regex = re(
        r#"(?s)<li class="b-tag-player-stats__table-list-item">(.*?)</li>"#,
        &ROW,
    );
    let details_regex = re(r#"(?s)item-details">(.*?)</div>"#, &DETAILS);
    let date_regex = re(r"(\d{2}\.\d{2}\.\d{4})", &DATE);
    let heading_regex = re(
        r#"(?s)item-heading">(.*?)(?:<div class="b-tag-player-stats__table-score">(.*?)</div>)?\s*</div>"#,
        &HEADING,
    );
    let score_regex = re(r"(\d+)\s*:\s*(\d+)", &SCORE);
    let cell_regex = re(
        r#"(?s)<div class="[^"]*table-list-item-stats-item[^"]*"[^>]*>(.*?)</div>"#,
        &CELL,
    );

    let mut rows = Vec::new();
    for row_capture in row_regex.captures_iter(html) {
        let Some(chunk) = row_capture.get(1).map(|m| m.as_str()) else {
            continue;
        };
        let detail_text = details_regex
            .captures(chunk)
            .and_then(|capture| capture.get(1))
            .map(|m| html_text(m.as_str()))
            .unwrap_or_default();
        let Some(date_capture) = date_regex.captures(&detail_text) else {
            continue;
        };
        let Some(date) = parse_ru_date(date_capture.get(0).map(|m| m.as_str()).unwrap_or_default())
        else {
            continue;
        };
        let tournament = date_regex
            .replace(&detail_text, "")
            .trim_matches(|ch| matches!(ch, ' ' | '·' | '-' | '–' | '—'))
            .trim()
            .to_owned();

        let heading = heading_regex.captures(chunk);
        let teams_text = heading
            .as_ref()
            .and_then(|capture| capture.get(1))
            .map(|m| html_text(m.as_str()))
            .unwrap_or_default();
        let score_text = heading
            .as_ref()
            .and_then(|capture| capture.get(2))
            .map(|m| html_text(m.as_str()))
            .unwrap_or_default();
        let (home, away) = teams_text
            .split_once(" — ")
            .map(|(home, away)| (home.trim().to_owned(), away.trim().to_owned()))
            .unwrap_or((teams_text, String::new()));
        let score = score_regex.captures(&score_text);
        let home_score = score
            .as_ref()
            .and_then(|capture| capture.get(1))
            .and_then(|m| m.as_str().parse::<i16>().ok());
        let away_score = score
            .as_ref()
            .and_then(|capture| capture.get(2))
            .and_then(|m| m.as_str().parse::<i16>().ok());
        let cells = cell_regex
            .captures_iter(chunk)
            .filter_map(|capture| capture.get(1).map(|m| m.as_str().to_owned()))
            .collect::<Vec<_>>();
        let card_html = cells.first().map(String::as_str).unwrap_or_default();

        rows.push(MatchRow {
            date,
            tournament,
            home,
            away,
            home_score,
            away_score,
            minutes: cells
                .get(1)
                .map(|value| parse_int(&html_text(value)))
                .unwrap_or(0),
            goals: cells
                .get(2)
                .map(|value| parse_int(&html_text(value)))
                .unwrap_or(0),
            assists: cells
                .get(3)
                .map(|value| parse_int(&html_text(value)))
                .unwrap_or(0),
            yellow: card_html.matches("m-type_yellow").count() as i16,
            red: card_html.matches("m-type_red").count() as i16,
        });
    }
    rows
}

fn card_total(cell_html: &str, kind: &str) -> i64 {
    let pattern = format!(
        r#"(?s)<span class="[^"]*{}[^"]*"[^>]*>(.*?)</span>"#,
        regex::escape(kind)
    );
    Regex::new(&pattern)
        .ok()
        .and_then(|regex| regex.captures(cell_html))
        .and_then(|capture| capture.get(1))
        .map(|m| parse_int(&html_text(m.as_str())) as i64)
        .unwrap_or(0)
}

pub fn parse_totals(html: &str) -> Option<StatTotals> {
    static BLOCK: OnceLock<Regex> = OnceLock::new();
    static CELL: OnceLock<Regex> = OnceLock::new();
    let block = re(r#"(?s)table-sum">(.*?)</div>\s*<ul"#, &BLOCK)
        .captures(html)
        .and_then(|capture| capture.get(1))?;
    let cells = re(
        r#"(?s)<div class="[^"]*table-sum-item[^"]*"[^>]*>(.*?)</div>"#,
        &CELL,
    )
    .captures_iter(block.as_str())
    .filter_map(|capture| capture.get(1).map(|m| m.as_str().to_owned()))
    .collect::<Vec<_>>();
    if cells.len() < 4 {
        return None;
    }
    Some(StatTotals {
        goals: parse_int(&html_text(&cells[2])) as i64,
        assists: parse_int(&html_text(&cells[3])) as i64,
        yellow: card_total(&cells[1], "m-type_yellow"),
        red: card_total(&cells[1], "m-type_red"),
    })
}

pub fn totals_disagreement(rows: &[MatchRow], totals: Option<StatTotals>) -> Vec<StatMismatch> {
    let Some(totals) = totals else {
        return Vec::new();
    };
    let summed = StatTotals {
        goals: rows.iter().map(|row| row.goals as i64).sum(),
        assists: rows.iter().map(|row| row.assists as i64).sum(),
        yellow: rows.iter().map(|row| row.yellow as i64).sum(),
        red: rows.iter().map(|row| row.red as i64).sum(),
    };
    let mut result = Vec::new();
    for (field, sum, printed) in [
        ("goals", summed.goals, totals.goals),
        ("assists", summed.assists, totals.assists),
        ("yellow", summed.yellow, totals.yellow),
        ("red", summed.red, totals.red),
    ] {
        if sum != printed {
            result.push(StatMismatch {
                field,
                summed: sum,
                printed,
            });
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cell(value: &str) -> String {
        let mut class = "b-tag-player-stats__table-list-item-stats-item".to_owned();
        if value == "0" {
            class.push_str(" m-value_0");
        }
        format!("<div class=\"{class}\" style=\"width:22px\">{value}</div>")
    }

    fn row(
        date: &str,
        tournament: &str,
        heading: &str,
        score: &str,
        stats: (&str, &str, &str, &str),
    ) -> String {
        let (cards, minutes, goals, assists) = stats;
        format!(
            "<li class=\"b-tag-player-stats__table-list-item\">\
             <div class=\"b-tag-player-stats__table-list-item-heading\"> {heading} \
             <div class=\"b-tag-player-stats__table-score\"> <i> </i> {score} <i> </i> </div></div>\
             <div class=\"b-tag-player-stats__table-list-item-details\"> {date} \
             <span class=\"g-delimiter-a\"></span> {tournament} </div>\
             <div class=\"b-tag-player-stats__table-list-item-stats\">\
             <div class=\"b-tag-player-stats__table-list-item-stats-item\"> {cards} </div>\
             {}{}{}\
             </div></li>",
            cell(minutes),
            cell(goals),
            cell(assists)
        )
    }

    const YELLOW: &str = "<span class=\"b-tag-player-stats__card m-type_yellow\"></span>";

    #[test]
    fn dates_are_day_first_and_invalid_dates_fail_closed() {
        assert_eq!(
            parse_ru_date("16.08.2026").unwrap().to_string(),
            "2026-08-16"
        );
        assert_eq!(
            parse_ru_date("08.09.2026").unwrap().to_string(),
            "2026-09-08"
        );
        assert_eq!(
            parse_ru_date("x 01.02.2026 y").unwrap().to_string(),
            "2026-02-01"
        );
        assert_eq!(parse_ru_date("31.02.2026"), None);
        assert_eq!(parse_ru_date(""), None);
    }

    #[test]
    fn row_parser_keeps_zero_cells_minutes_and_match_facts() {
        let html = row(
            "16.08.2026",
            "США. МЛС",
            "Нэшвилл — Интер Майами",
            "4 : 1",
            (YELLOW, "90", "0", "1"),
        );
        let rows = parse_match_rows(&html);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].date.to_string(), "2026-08-16");
        assert_eq!(rows[0].tournament, "США. МЛС");
        assert_eq!(rows[0].home, "Нэшвилл");
        assert_eq!(rows[0].away, "Интер Майами");
        assert_eq!((rows[0].home_score, rows[0].away_score), (Some(4), Some(1)));
        assert_eq!(
            (rows[0].minutes, rows[0].goals, rows[0].assists),
            (90, 0, 1)
        );
        assert_eq!((rows[0].yellow, rows[0].red), (1, 0));
    }

    #[test]
    fn undated_rows_are_dropped_and_zero_cells_do_not_shift_columns() {
        assert!(
            parse_match_rows(&row("", "Кубок", "А — Б", "1 : 0", ("", "90", "0", "2"))).is_empty()
        );
        let rows = parse_match_rows(&row(
            "23.08.2025",
            "Лига",
            "Манчестер Сити — Тоттенхэм",
            "0 : 2",
            ("", "90", "0", "2"),
        ));
        assert_eq!(
            (rows[0].minutes, rows[0].goals, rows[0].assists),
            (90, 0, 2)
        );
    }

    #[test]
    fn missing_substitute_minutes_are_zero_and_em_dash_is_the_only_team_separator() {
        let bench = parse_match_rows(&row(
            "01.03.2026",
            "Кубок",
            "А — Б",
            "1 : 0",
            ("", "", "0", "0"),
        ));
        assert_eq!(bench[0].minutes, 0);
        let hyphen = parse_match_rows(&row(
            "03.03.2026",
            "Лига 1",
            "Сент-Этьен — Пари Сен-Жермен",
            "0 : 3",
            ("", "90", "0", "0"),
        ));
        assert_eq!(hyphen[0].home, "Сент-Этьен");
        assert_eq!(hyphen[0].away, "Пари Сен-Жермен");
    }

    #[test]
    fn totals_guard_detects_markup_shift_without_guessing() {
        let rows_html = row(
            "16.08.2026",
            "США. МЛС",
            "Нэшвилл — Интер Майами",
            "4 : 1",
            (YELLOW, "90", "0", "1"),
        ) + &row(
            "23.08.2025",
            "Англия. Премьер-лига",
            "Манчестер Сити — Тоттенхэм",
            "0 : 2",
            ("", "90", "0", "2"),
        );
        let sum = "<div class=\"b-tag-player-stats__table-sum\"><div class=\"b-tag-player-stats__table-sum-item\">Всего</div><div class=\"b-tag-player-stats__table-sum-item\"><span class=\"b-tag-player-stats__card m-type_yellow\">1</span><span class=\"b-tag-player-stats__card m-type_red\">0</span></div><div class=\"b-tag-player-stats__table-sum-item\">0</div><div class=\"b-tag-player-stats__table-sum-item\">3</div></div><ul>";
        let html = sum.to_owned() + &rows_html;
        let totals = parse_totals(&html).unwrap();
        assert_eq!(
            (totals.goals, totals.assists, totals.yellow, totals.red),
            (0, 3, 1, 0)
        );
        assert!(totals_disagreement(&parse_match_rows(&html), Some(totals)).is_empty());
        let lying = html.replace("table-sum-item\">0</div>", "table-sum-item\">99</div>");
        let bad_totals = parse_totals(&lying).unwrap();
        assert_eq!(
            totals_disagreement(&parse_match_rows(&lying), Some(bad_totals))[0].field,
            "goals"
        );
    }

    #[test]
    fn squad_is_scoped_to_roster_block_and_deduplicates_player_slugs() {
        let html = concat!(
            "<a href=\"https://m.sports.ru/football/person/messi/\">Месси</a>",
            "<div class=\"b-tag-team-squad__content\">",
            "<a href=\"https://m.sports.ru/football/person/marcilio-florencia-mota-filho/\"> Нино </a>",
            "<a href=\"https://m.sports.ru/football/person/pedro-henrique/\"> Педро </a>",
            "<a href=\"https://m.sports.ru/football/person/pedro-henrique/\"> </a>",
            "</section>",
            "<a href=\"https://m.sports.ru/football/person/cristiano-ronaldo/\">Роналду</a>"
        );
        assert_eq!(
            parse_squad(html),
            vec![
                SquadPlayer {
                    slug: "marcilio-florencia-mota-filho".into(),
                    name_ru: "Нино".into()
                },
                SquadPlayer {
                    slug: "pedro-henrique".into(),
                    name_ru: "Педро".into()
                },
            ]
        );
    }

    #[test]
    fn slug_generation_preserves_accented_and_single_name_forms() {
        assert_eq!(
            slug_candidates("Cristiano Ronaldo"),
            vec!["cristiano-ronaldo", "ronaldo", "cristiano"]
        );
        assert_eq!(
            slug_candidates("Kylian Mbappé"),
            vec!["kylian-mbappe", "mbappe", "kylian"]
        );
        assert_eq!(
            slug_candidates("Virgil van Dijk"),
            vec!["virgil-van-dijk", "van-dijk", "dijk", "virgil"]
        );
        assert_eq!(
            slug_candidates("Vinícius Júnior"),
            vec!["vinicius-junior", "junior", "vinicius"]
        );
        assert_eq!(slug_candidates(""), Vec::<String>::new());
        assert_eq!(fold_latin("Håland Æ ß œ"), "Haland Ae ss oe");
    }

    #[test]
    fn namespaced_similarity_keeps_the_same_difflib_threshold() {
        assert_eq!(
            canonical_key("Холанд, Эрлинг"),
            canonical_key("Эрлинг Холанд")
        );
        assert_eq!(
            canonical_key("Kylian Mbappe"),
            canonical_key("Mbappe Kylian")
        );
        assert_ne!(canonical_key("Лионель Месси"), canonical_key("Луис Суарес"));
        assert!(
            (similarity(
                &canonical_key("Эрлинг Холанн"),
                &canonical_key("Эрлинг Холанд")
            ) - 0.9166)
                .abs()
                < 0.01
        );
    }
}
