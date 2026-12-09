//! Directory-tree walker for the `boards/` data tree. The single place that
//! defines what counts as a valid entry at each level (names: `names.rs`):
//!
//! - a *board* is a directory `boards/{id}/` containing `board.json` with that `id`
//! - a *list* is a directory `boards/{bid}/lists/{id}/` containing `list.json`
//!   with that `id`
//! - a *card* is a `{id}.json` file holding that `id` under a list's `cards/`
//!   dir (or under `archived_cards/` for orphans)
//!
//! `{id}` is a valid id (`check_id`) that isn't a sync-conflict name, so
//! conflict copies and other strays are never loaded (they'd show up as a
//! second card with the same id); `health.rs` reports them (ADR-0040).
//! Missing directories yield empty results, never errors — including ones
//! (and files) a concurrent request deletes mid-walk (`read_dir_live`). Every other store
//! module that needs to enumerate entities goes through these functions
//! instead of hand-rolling `fs::read_dir` loops.

use std::fs;
use std::path::{Path, PathBuf};

use crate::errors::AppError;
use crate::models::{Card, List};
use crate::store::boards::BoardFile;
use crate::store::cards::read_card;
use crate::store::io::{is_dir_live, is_gone, read_dir_live, read_json, warn_skip};
use crate::store::names::{is_entity_id, json_file_id};
use crate::store::paths::*;

/// Names of the subdirectories of `dir` that are valid ids and contain `marker`.
fn marked_dirs(dir: &Path, marker: &str) -> Result<Vec<String>, AppError> {
    let mut ids = Vec::new();
    for entry in read_dir_live(dir)? {
        let name = entry.file_name().to_string_lossy().into_owned();
        if is_entity_id(&name) && is_dir_live(&entry)? && entry.path().join(marker).exists() {
            ids.push(name);
        }
    }
    Ok(ids)
}

/// IDs (= directory names) of all board directories that contain a `board.json`.
pub(crate) fn board_ids(data_dir: &Path) -> Result<Vec<String>, AppError> {
    marked_dirs(&boards_dir(data_dir), "board.json")
}

/// All `board.json` records (archived and active alike). A board whose
/// `board.json` cannot be parsed is skipped (with a warning) rather than
/// failing the whole scan — one corrupt file must not hide every board.
/// One whose `id` isn't its directory name is skipped too (unreachable by id).
pub(crate) fn board_files(data_dir: &Path) -> Result<Vec<BoardFile>, AppError> {
    let mut boards = Vec::new();
    for id in board_ids(data_dir)? {
        let path = board_json(data_dir, &id);
        match read_json::<BoardFile>(&path) {
            Ok(bf) if bf.id == id => boards.push(bf),
            Ok(_) => {}
            Err(e) if is_gone(&e) => {}
            Err(e) => warn_skip(data_dir, &path, "board", &e),
        }
    }
    Ok(boards)
}

/// IDs (= directory names) of all list directories of a board that contain a
/// `list.json`.
pub(crate) fn list_ids(data_dir: &Path, board_id: &str) -> Result<Vec<String>, AppError> {
    marked_dirs(&lists_dir(data_dir, board_id), "list.json")
}

/// All `list.json` records of a board. A list whose `list.json` cannot be
/// parsed is skipped (with a warning) so one corrupt list doesn't take the
/// whole board down with it; one whose `id` isn't its directory name too.
pub(crate) fn lists(data_dir: &Path, board_id: &str) -> Result<Vec<List>, AppError> {
    let mut out = Vec::new();
    for id in list_ids(data_dir, board_id)? {
        let path = list_json(data_dir, board_id, &id);
        match read_json::<List>(&path) {
            Ok(list) if list.id == id => out.push(list),
            Ok(_) => {}
            Err(e) if is_gone(&e) => {}
            Err(e) => warn_skip(data_dir, &path, "list", &e),
        }
    }
    Ok(out)
}

/// All cards in a list (archived-in-place ones included — callers filter).
pub(crate) fn cards(data_dir: &Path, board_id: &str, list_id: &str) -> Result<Vec<Card>, AppError> {
    read_cards_in(data_dir, &cards_dir(data_dir, board_id, list_id))
}

/// All orphaned cards of a board (their list was deleted).
pub(crate) fn orphaned_cards(data_dir: &Path, board_id: &str) -> Result<Vec<Card>, AppError> {
    read_cards_in(data_dir, &archived_cards_dir(data_dir, board_id))
}

/// Paths of the card files (`{id}.json`, `names::json_file_id`) in a
/// `cards/` or `archived_cards/` dir.
pub(crate) fn card_paths(dir: &Path) -> Result<Vec<PathBuf>, AppError> {
    Ok(read_dir_live(dir)?
        .into_iter()
        .filter(|entry| json_file_id(&entry.file_name().to_string_lossy()).is_some())
        .map(|entry| entry.path())
        .collect())
}

/// The id a card file's name promises (`{id}.json`).
pub(crate) fn card_file_id(path: &Path) -> Option<&str> {
    path.file_name()
        .and_then(|n| n.to_str())
        .and_then(json_file_id)
}

/// Reads every card file in `dir`, skipping (with a warning) any single
/// card file that fails to parse so the rest of the list still loads, and
/// any whose `id` isn't its file name (edits would go to `{id}.json`).
/// Change history is dropped from the result: these cards feed API responses
/// (history is served on demand) and are never written back from here.
fn read_cards_in(data_dir: &Path, dir: &Path) -> Result<Vec<Card>, AppError> {
    let mut out = Vec::new();
    for path in card_paths(dir)? {
        match read_card(&path) {
            Ok(mut card) if card_file_id(&path) == Some(card.id.as_str()) => {
                card.history = Vec::new();
                out.push(card);
            }
            Ok(_) => {}
            // Moved or deleted since listed: not corrupt.
            Err(e) if is_gone(&e) => {}
            Err(e) => warn_skip(data_dir, &path, "card", &e),
        }
    }
    Ok(out)
}

/// Try-parse every attachment sidecar under a board, warning on any that fail.
/// Sidecars are read lazily during card responses (`attachments::load_attachments`),
/// so the mirror walks them explicitly to abort on a corrupt one even when
/// no card references it.
pub(crate) fn scan_attachment_sidecars(data_dir: &Path, board_id: &str) {
    let root = board_dir(data_dir, board_id).join("attachments");
    let Ok(card_dirs) = fs::read_dir(&root) else {
        return;
    };
    for cd in card_dirs.flatten() {
        if !cd.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let Ok(files) = fs::read_dir(cd.path()) else {
            continue;
        };
        for f in files.flatten() {
            if json_file_id(&f.file_name().to_string_lossy()).is_some() {
                let path = f.path();
                if let Err(e) = read_json::<crate::models::Attachment>(&path) {
                    warn_skip(data_dir, &path, "attachment", &e);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fields::valid;
    use crate::store::boards::create_board;
    use crate::store::cards::create_card;
    use crate::store::io::drain_file_ops;
    use crate::store::lists::create_list;
    use tempfile::TempDir;

    fn tmp() -> TempDir {
        let d = TempDir::new().unwrap();
        drain_file_ops(d.path());
        d
    }

    #[test]
    fn empty_data_dir_yields_empty_everything() {
        let d = tmp();
        assert!(board_ids(d.path()).unwrap().is_empty());
        assert!(board_files(d.path()).unwrap().is_empty());
        assert!(list_ids(d.path(), "nope").unwrap().is_empty());
        assert!(cards(d.path(), "nope", "nope").unwrap().is_empty());
        assert!(orphaned_cards(d.path(), "nope").unwrap().is_empty());
    }

    /// Scans racing deletes (other clients, parallel e2e specs) must neither
    /// fail (`GET /api/boards` 500ed, emptying the board dock) nor report the
    /// vanished files as corrupt.
    #[test]
    fn scans_tolerate_concurrent_deletes() {
        use crate::store::boards::{delete_board, list_boards_with_stats, update_board};
        use crate::store::io::{drain_warnings, get_latest_mtime, get_per_board_mtimes};
        use std::sync::atomic::{AtomicBool, Ordering};

        let d = tmp();
        let data = d.path().to_path_buf();
        let done = AtomicBool::new(false);
        std::thread::scope(|s| {
            s.spawn(|| {
                for _ in 0..150 {
                    let b = create_board(&data, &valid("Churn")).unwrap();
                    for _ in 0..3 {
                        let l = create_list(&data, &b.id, &valid("L")).unwrap();
                        create_card(&data, &l.id, &valid("C")).unwrap();
                    }
                    update_board(&data, &b.id, None, None, Some(true), None).unwrap();
                    delete_board(&data, &b.id).unwrap();
                }
                done.store(true, Ordering::Relaxed);
            });
            let mut scans = 0;
            while !done.load(Ordering::Relaxed) || scans == 0 {
                list_boards_with_stats(&data, Some(&valid("2026-01-01"))).unwrap();
                get_per_board_mtimes(&data).unwrap();
                get_latest_mtime(&data).unwrap();
                assert_eq!(crate::store::health::collect_warnings(&data), []);
                assert_eq!(drain_warnings(), []);
                scans += 1;
            }
        });
    }

    #[test]
    fn vanished_dir_is_empty() {
        let d = tmp();
        assert!(read_dir_live(&d.path().join("gone")).unwrap().is_empty());
    }

    #[test]
    fn card_paths_lists_only_json_and_tolerates_missing_dir() {
        let d = tmp();
        assert!(card_paths(&d.path().join("gone")).unwrap().is_empty());
        for name in [
            "a.json",
            "b.json",
            "stray.tmp",
            "noext",
            "C.JSON",
            "a.sync-conflict-20260101-120000-ABCDEFG.json",
            "a (conflicted copy 2026-01-01).json",
            "a_conflict-20260101-120000.json",
            "a (1).json",
            "a b.json",
            ".a.json.0b7e6c5a-1d2f-4a3b-9c8d-7e6f5a4b3c2d.tmp",
            "._a.json",
            ".DS_Store",
        ] {
            fs::write(d.path().join(name), b"{}").unwrap();
        }
        let mut names: Vec<_> = card_paths(d.path())
            .unwrap()
            .iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(names, ["a.json", "b.json"]);
    }

    /// A conflict copy holds the same id: loading it showed the card twice
    /// (duplicate keys in the UI, edits going to `{id}.json` only).
    #[test]
    fn conflict_copies_and_misnamed_cards_are_not_loaded() {
        let d = tmp();
        let b = create_board(d.path(), &valid("B")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("L")).unwrap();
        let c = create_card(d.path(), &l.id, &valid("C")).unwrap();
        let dir = cards_dir(d.path(), &b.id, &l.id);
        let original = fs::read(dir.join(format!("{}.json", c.id))).unwrap();
        for copy in [
            format!("{}.sync-conflict-20260101-120000-ABCDEFG.json", c.id),
            format!("{} (conflicted copy 2026-01-01).json", c.id),
            format!("{}_conflict-20260101-120000.json", c.id),
            format!("{}-DESKTOP1.json", c.id), // OneDrive: a valid id, but not this card's
            "other.json".into(),
        ] {
            fs::write(dir.join(copy), &original).unwrap();
        }
        let found = cards(d.path(), &b.id, &l.id).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].id, c.id);
        assert!(drain_warnings_here().is_empty(), "not unreadable");
    }

    fn drain_warnings_here() -> Vec<crate::models::Warning> {
        crate::store::io::drain_warnings()
    }

    #[test]
    fn boards_and_lists_need_valid_dir_names_matching_their_id() {
        let d = tmp();
        let b = create_board(d.path(), &valid("B")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("L")).unwrap();
        let copy = |from: &Path, to: &Path| {
            fs::create_dir_all(to).unwrap();
            for e in fs::read_dir(from).unwrap().flatten() {
                if e.file_type().unwrap().is_file() {
                    fs::copy(e.path(), to.join(e.file_name())).unwrap();
                }
            }
        };
        let bdir = board_dir(d.path(), &b.id);
        copy(&bdir, &boards_dir(d.path()).join(format!("{} (1)", b.id)));
        copy(&bdir, &boards_dir(d.path()).join("renamed"));
        let ldir = list_dir(d.path(), &b.id, &l.id);
        copy(
            &ldir,
            &lists_dir(d.path(), &b.id).join(format!("{} copy", l.id)),
        );
        copy(&ldir, &lists_dir(d.path(), &b.id).join("renamed"));

        let mut ids = board_ids(d.path()).unwrap();
        ids.sort();
        let mut expected = vec![b.id.clone(), "renamed".to_string()];
        expected.sort();
        assert_eq!(
            ids, expected,
            "valid names are boards, conflict names aren't"
        );
        let files = board_files(d.path()).unwrap();
        assert_eq!(files.len(), 1, "a board.json for another id is skipped");
        assert_eq!(files[0].id, b.id);
        let found = lists(d.path(), &b.id).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].id, l.id);
    }

    #[test]
    fn board_without_board_json_is_not_a_board() {
        let d = tmp();
        let b = create_board(d.path(), &valid("Real")).unwrap();
        fs::create_dir_all(boards_dir(d.path()).join("half-written")).unwrap();
        let ids = board_ids(d.path()).unwrap();
        assert_eq!(ids, vec![b.id]);
    }

    #[test]
    fn list_without_list_json_is_not_a_list() {
        let d = tmp();
        let b = create_board(d.path(), &valid("B")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("Real")).unwrap();
        fs::create_dir_all(lists_dir(d.path(), &b.id).join("half-written")).unwrap();
        let ids = list_ids(d.path(), &b.id).unwrap();
        assert_eq!(ids, vec![l.id]);
    }

    #[test]
    fn cards_skips_non_json_files() {
        let d = tmp();
        let b = create_board(d.path(), &valid("B")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("L")).unwrap();
        let c = create_card(d.path(), &l.id, &valid("C")).unwrap();
        fs::write(cards_dir(d.path(), &b.id, &l.id).join("stray.tmp"), b"x").unwrap();
        let found = cards(d.path(), &b.id, &l.id).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].id, c.id);
    }

    #[test]
    fn corrupt_board_json_is_skipped_not_fatal() {
        let d = tmp();
        let good = create_board(d.path(), &valid("Good")).unwrap();
        // A second board dir with a marker file present but unparseable.
        let bad = boards_dir(d.path()).join("corrupt");
        fs::create_dir_all(&bad).unwrap();
        fs::write(bad.join("board.json"), b"{ not valid json").unwrap();

        let boards = board_files(d.path()).unwrap();
        assert_eq!(boards.len(), 1, "good board still loads");
        assert_eq!(boards[0].id, good.id);
    }

    #[test]
    fn corrupt_card_is_skipped_not_fatal() {
        let d = tmp();
        let b = create_board(d.path(), &valid("B")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("L")).unwrap();
        let good = create_card(d.path(), &l.id, &valid("Good")).unwrap();
        fs::write(
            cards_dir(d.path(), &b.id, &l.id).join("broken.json"),
            b"{ oops",
        )
        .unwrap();

        let found = cards(d.path(), &b.id, &l.id).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].id, good.id);
    }
}
