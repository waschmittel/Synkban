//! Filesystem path helpers and shared input validators. No I/O — only path
//! construction and pure validation.

use std::path::{Path, PathBuf};

use crate::errors::AppError;

/// Ensures an entity ID is a single safe path segment (`1..=64` ASCII
/// alphanumeric, `-`, or `_`), rejecting empty or path-traversal strings.
pub(crate) fn check_id(id: &str) -> Result<(), AppError> {
    let ok = !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    ok.then_some(())
        .ok_or_else(|| AppError::BadRequest("invalid id".into()))
}

/// Validates a `#RRGGBB` hex color string.
pub(crate) fn is_valid_hex_color(c: &str) -> bool {
    c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|ch| ch.is_ascii_hexdigit())
}

/// Validates a `YYYY-MM-DD` calendar date (including month lengths and leap years).
pub fn is_valid_iso_date(s: &str) -> bool {
    if s.len() != 10 {
        return false;
    }
    let b = s.as_bytes();
    if b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let Ok(y) = s[0..4].parse::<u32>() else {
        return false;
    };
    let Ok(m) = s[5..7].parse::<u32>() else {
        return false;
    };
    let Ok(d) = s[8..10].parse::<u32>() else {
        return false;
    };
    if y < 1 || d < 1 {
        return false;
    }
    let leap = (y.is_multiple_of(4) && !y.is_multiple_of(100)) || y.is_multiple_of(400);
    let max_day = match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    d <= max_day
}

fn bad_request(msg: &str) -> AppError {
    AppError::BadRequest(msg.into())
}

/// `what` (e.g. "card title") must contain more than whitespace.
pub(crate) fn check_non_empty(value: &str, what: &str) -> Result<(), AppError> {
    if value.trim().is_empty() {
        return Err(bad_request(&format!("{what} must not be empty")));
    }
    Ok(())
}

pub(crate) fn check_hex_color(color: &str) -> Result<(), AppError> {
    is_valid_hex_color(color)
        .then_some(())
        .ok_or_else(|| bad_request("color must be in #RRGGBB format"))
}

pub(crate) fn check_due_date(date: &str) -> Result<(), AppError> {
    is_valid_iso_date(date)
        .then_some(())
        .ok_or_else(|| bad_request("due_date must be in YYYY-MM-DD format"))
}

pub(crate) fn check_position(position: f64) -> Result<(), AppError> {
    position
        .is_finite()
        .then_some(())
        .ok_or_else(|| bad_request("position must be a finite number"))
}

pub(crate) fn boards_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("boards")
}

pub(crate) fn board_dir(data_dir: &Path, board_id: &str) -> PathBuf {
    boards_dir(data_dir).join(board_id)
}

pub(crate) fn board_json(data_dir: &Path, board_id: &str) -> PathBuf {
    board_dir(data_dir, board_id).join("board.json")
}

pub(crate) fn lists_dir(data_dir: &Path, board_id: &str) -> PathBuf {
    board_dir(data_dir, board_id).join("lists")
}

pub(crate) fn list_dir(data_dir: &Path, board_id: &str, list_id: &str) -> PathBuf {
    lists_dir(data_dir, board_id).join(list_id)
}

pub(crate) fn list_json(data_dir: &Path, board_id: &str, list_id: &str) -> PathBuf {
    list_dir(data_dir, board_id, list_id).join("list.json")
}

pub(crate) fn cards_dir(data_dir: &Path, board_id: &str, list_id: &str) -> PathBuf {
    list_dir(data_dir, board_id, list_id).join("cards")
}

pub(crate) fn attachment_dir(data_dir: &Path, board_id: &str, card_id: &str) -> PathBuf {
    board_dir(data_dir, board_id)
        .join("attachments")
        .join(card_id)
}

pub(crate) fn archived_cards_dir(data_dir: &Path, board_id: &str) -> PathBuf {
    board_dir(data_dir, board_id).join("archived_cards")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(r: Result<(), AppError>) -> String {
        match r {
            Err(AppError::BadRequest(m)) => m,
            other => panic!("expected BadRequest, got {other:?}"),
        }
    }

    #[test]
    fn validators_accept_valid_and_name_the_rule_otherwise() {
        assert!(check_non_empty(" x ", "card title").is_ok());
        assert_eq!(
            message(check_non_empty(" \t", "card title")),
            "card title must not be empty"
        );
        assert!(check_hex_color("#0aF09b").is_ok());
        assert_eq!(
            message(check_hex_color("#abc")),
            "color must be in #RRGGBB format"
        );
        assert!(check_due_date("2024-02-29").is_ok());
        assert_eq!(
            message(check_due_date("2023-02-29")),
            "due_date must be in YYYY-MM-DD format"
        );
        assert!(check_position(-1.5).is_ok());
        for p in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert_eq!(
                message(check_position(p)),
                "position must be a finite number"
            );
        }
    }
}
