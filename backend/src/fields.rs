//! Validated request fields (ADR-0038): parse, don't validate. Each rule
//! lives in one `TryFrom`, which serde runs at extraction, so a bad value is
//! a 400 before any handler code and holding one proves it valid; store
//! functions take these instead of re-checking. Persisted models keep plain
//! `String`/`f64`/`Vec`: old or hand-edited files must keep loading.

use std::collections::HashSet;
use std::fmt;
use std::ops::Deref;

use serde::{de, Deserialize, Deserializer, Serialize, Serializer};

use crate::models::ChecklistItem;

/// The broken rule, phrased for the user: the whole 400 message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FieldError(pub &'static str);

impl fmt::Display for FieldError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.0)
    }
}

impl std::error::Error for FieldError {}

/// `$name($inner)`, built only by `$parse` (`None`: `$msg`). (De)serializes
/// and maps to TypeScript as `$inner`.
macro_rules! field {
    ($(#[$doc:meta])* $name:ident($inner:ty) = $parse:expr, $msg:literal) => {
        $(#[$doc])*
        #[derive(Debug, Clone, PartialEq)]
        pub struct $name($inner);

        impl TryFrom<$inner> for $name {
            type Error = FieldError;
            fn try_from(v: $inner) -> Result<Self, FieldError> {
                let parse: fn($inner) -> Option<$inner> = $parse;
                parse(v).map(Self).ok_or(FieldError($msg))
            }
        }

        impl $name {
            pub fn into_inner(self) -> $inner {
                self.0
            }
        }

        impl Deref for $name {
            type Target = $inner;
            fn deref(&self) -> &$inner {
                &self.0
            }
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                <$inner>::deserialize(d)?
                    .try_into()
                    .map_err(de::Error::custom)
            }
        }

        impl Serialize for $name {
            fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
                self.0.serialize(s)
            }
        }

        #[cfg(test)]
        impl ts_rs::TS for $name {
            type WithoutGenerics = Self;
            type OptionInnerType = Self;
            fn name(cfg: &ts_rs::Config) -> String {
                <$inner as ts_rs::TS>::name(cfg)
            }
            fn inline(cfg: &ts_rs::Config) -> String {
                <$inner as ts_rs::TS>::inline(cfg)
            }
            fn visit_dependencies(v: &mut impl ts_rs::TypeVisitor)
            where
                Self: 'static,
            {
                <$inner as ts_rs::TS>::visit_dependencies(v)
            }
        }
    };
}

/// More than whitespace; kept as typed.
fn non_blank(s: String) -> Option<String> {
    (!s.trim().is_empty()).then_some(s)
}

/// More than whitespace; trimmed (paths).
fn trimmed(s: String) -> Option<String> {
    let t = s.trim();
    (!t.is_empty()).then(|| t.to_owned())
}

fn hex_color(s: String) -> Option<String> {
    let ok = s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit());
    ok.then_some(s)
}

fn iso_date(s: String) -> Option<String> {
    is_iso_date(&s).then_some(s)
}

/// `YYYY-MM-DD`, a real calendar day (month lengths, leap years), year ≥ 1.
fn is_iso_date(s: &str) -> bool {
    let b = s.as_bytes();
    let shape = b.len() == 10
        && b.iter().enumerate().all(|(i, c)| {
            if i == 4 || i == 7 {
                *c == b'-'
            } else {
                c.is_ascii_digit()
            }
        });
    if !shape {
        return false;
    }
    // Digits only (`u32::from_str` alone would take a `+` sign).
    let num = |r: std::ops::Range<usize>| s[r].parse::<u32>().unwrap_or(0);
    let (y, m, d) = (num(0..4), num(5..7), num(8..10));
    let leap = (y.is_multiple_of(4) && !y.is_multiple_of(100)) || y.is_multiple_of(400);
    let max_day = match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    y >= 1 && (1..=max_day).contains(&d)
}

fn finite(p: f64) -> Option<f64> {
    p.is_finite().then_some(p)
}

fn checklist(items: Vec<ChecklistItem>) -> Option<Vec<ChecklistItem>> {
    let mut seen = HashSet::with_capacity(items.len());
    let ok = items.iter().all(|i| {
        !i.id.trim().is_empty() && !i.text.trim().is_empty() && seen.insert(i.id.as_str())
    });
    ok.then_some(items)
}

field!(
    BoardTitle(String) = non_blank,
    "board title must not be empty"
);
field!(
    ListTitle(String) = non_blank,
    "list title must not be empty"
);
field!(
    CardTitle(String) = non_blank,
    "card title must not be empty"
);
field!(
    LabelName(String) = non_blank,
    "label name must not be empty"
);
field!(
    /// `#RRGGBB`, either case, kept as typed.
    HexColor(String) = hex_color,
    "color must be in #RRGGBB format"
);
field!(
    DueDate(String) = iso_date,
    "due_date must be in YYYY-MM-DD format"
);
field!(
    /// The client's local date (`GET /api/boards?today=`), what "overdue" is
    /// measured against.
    Today(String) = iso_date,
    "today must be in YYYY-MM-DD format"
);
field!(
    /// A list's or card's fractional position: any finite number.
    Position(f64) = finite,
    "position must be a finite number"
);
field!(
    /// Items with unique non-blank ids and non-blank text.
    Checklist(Vec<ChecklistItem>) = checklist,
    "checklist items must have unique non-empty ids and non-empty text"
);
field!(DataDir(String) = trimmed, "data_dir must not be empty");
field!(MirrorDir(String) = trimmed, "mirror_dir must not be empty");

impl Copy for Position {}

/// `s` as a validated field; panics if it breaks the rule.
#[cfg(test)]
pub(crate) fn valid<T: TryFrom<String, Error = FieldError>>(s: &str) -> T {
    T::try_from(s.to_owned()).unwrap_or_else(|e| panic!("{s:?}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn err<T: TryFrom<String, Error = FieldError>>(s: &str) -> String {
        match T::try_from(s.to_owned()) {
            Ok(_) => panic!("{s:?} accepted"),
            Err(e) => e.to_string(),
        }
    }

    #[test]
    fn titles_and_names_need_more_than_whitespace_and_keep_it() {
        for s in ["x", " x ", "**b**", "-"] {
            assert_eq!(valid::<CardTitle>(s).as_str(), s);
        }
        for s in ["", " ", "\t\n", "\u{3000}"] {
            assert_eq!(err::<BoardTitle>(s), "board title must not be empty");
            assert_eq!(err::<ListTitle>(s), "list title must not be empty");
            assert_eq!(err::<CardTitle>(s), "card title must not be empty");
            assert_eq!(err::<LabelName>(s), "label name must not be empty");
        }
    }

    #[test]
    fn dirs_are_trimmed_and_non_blank() {
        assert_eq!(valid::<DataDir>("  /data \n").as_str(), "/data");
        assert_eq!(err::<DataDir>(" "), "data_dir must not be empty");
        assert_eq!(err::<MirrorDir>(""), "mirror_dir must not be empty");
    }

    #[test]
    fn hex_colors_are_six_digits_either_case() {
        for s in ["#abcdef", "#ABCDEF", "#0aF09b", "#000000"] {
            assert_eq!(valid::<HexColor>(s).as_str(), s);
        }
        for s in [
            "#abc",
            "abcdef",
            "#abcdeg",
            "#abcdef0",
            "#12345",
            "",
            "red",
            " #abcdef",
            "#ab cde",
            "#ａｂｃ",
        ] {
            assert_eq!(err::<HexColor>(s), "color must be in #RRGGBB format", "{s}");
        }
    }

    #[test]
    fn dates_are_real_calendar_days() {
        for s in [
            "2024-01-01",
            "2024-12-31",
            "2024-02-29",
            "2000-02-29",
            "1999-06-15",
            "0001-01-01",
            "9999-12-31",
        ] {
            assert_eq!(valid::<DueDate>(s).as_str(), s);
        }
        for s in [
            "2023-02-29",
            "2025-02-29",
            "1900-02-29",
            "2026-02-30",
            "2026-04-31",
            "2024-01-32",
            "2024-00-01",
            "2024-13-01",
            "2024-01-00",
            "0000-01-01",
            "2024-1-1",
            "2024/01/01",
            "20240101",
            "2024-01-01T00:00",
            " 2024-01-01",
            "+024-01-01",
            "2024-+1-01",
            "not-a-date",
            "",
            "２０２４-01-01",
        ] {
            assert_eq!(
                err::<DueDate>(s),
                "due_date must be in YYYY-MM-DD format",
                "{s}"
            );
            assert_eq!(err::<Today>(s), "today must be in YYYY-MM-DD format", "{s}");
        }
    }

    #[test]
    fn positions_are_finite() {
        for p in [0.0, -1.5, 1e300, f64::MIN_POSITIVE, f64::MAX] {
            assert_eq!(*Position::try_from(p).unwrap(), p);
        }
        for p in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert_eq!(
                Position::try_from(p).unwrap_err().0,
                "position must be a finite number"
            );
        }
    }

    #[test]
    fn checklists_need_unique_non_blank_ids_and_text() {
        let item = |id: &str, text: &str| ChecklistItem {
            id: id.into(),
            text: text.into(),
            done: false,
        };
        assert!(Checklist::try_from(vec![]).is_ok());
        assert!(Checklist::try_from(vec![item("a", "x"), item("b", "x")]).is_ok());
        for bad in [
            vec![item("", "x")],
            vec![item(" ", "x")],
            vec![item("a", "")],
            vec![item("a", "\t")],
            vec![item("a", "x"), item("a", "y")],
        ] {
            assert_eq!(
                Checklist::try_from(bad).unwrap_err().0,
                "checklist items must have unique non-empty ids and non-empty text"
            );
        }
    }

    #[test]
    fn deserialize_runs_the_rule_and_serialize_is_transparent() {
        let t: CardTitle = serde_json::from_value(json!(" x ")).unwrap();
        assert_eq!(serde_json::to_value(&t).unwrap(), json!(" x "));
        let p: Position = serde_json::from_value(json!(2.5)).unwrap();
        assert_eq!(serde_json::to_value(p).unwrap(), json!(2.5));
        let e = serde_json::from_str::<CardTitle>(r#"" ""#).unwrap_err();
        assert_eq!(e.classify(), serde_json::error::Category::Data);
        assert!(e.to_string().starts_with("card title must not be empty"));
        // Type errors are still serde's own.
        let e = serde_json::from_value::<HexColor>(json!(7)).unwrap_err();
        assert!(e.to_string().contains("invalid type"), "{e}");
        let d: Option<Today> = serde_json::from_value(json!(null)).unwrap();
        assert!(d.is_none());
    }
}
