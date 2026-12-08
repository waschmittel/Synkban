//! Filesystem path helpers and the id check. No I/O — only path
//! construction. Request field rules are `crate::fields` types (ADR-0038).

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
