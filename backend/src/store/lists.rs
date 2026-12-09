//! List CRUD. `delete_list` archives any cards in the list before removing
//! the list directory (so cards become orphaned-but-archived).

use std::fs;
use std::path::Path;

use crate::errors::AppError;
use crate::fields::{ListTitle, Position};
use crate::models::List;
use crate::store::card_index::{self, CardLocation};
use crate::store::cards::{read_card, write_card};
use crate::store::io::{
    now_timestamp, read_dir_live, read_json, remove_dir_if_empty, track, write_json,
};
use crate::store::names::{is_noise, is_own_temp, json_file_id};
use crate::store::paths::*;
use crate::store::walk;

pub(crate) fn find_board_for_list(data_dir: &Path, list_id: &str) -> Result<String, AppError> {
    check_id(list_id)?;
    for board_id in walk::board_ids(data_dir)? {
        if list_json(data_dir, &board_id, list_id).exists() {
            return Ok(board_id);
        }
    }
    Err(AppError::NotFound("List not found".into()))
}

pub fn create_list(data_dir: &Path, board_id: &str, title: &ListTitle) -> Result<List, AppError> {
    check_id(board_id)?;
    if !board_json(data_dir, board_id).exists() {
        return Err(AppError::NotFound("Board not found".into()));
    }

    let id = uuid::Uuid::new_v4().to_string();
    let max_pos = max_position(data_dir, board_id)?;
    fs::create_dir_all(cards_dir(data_dir, board_id, &id))?;

    let list = List {
        id,
        board_id: board_id.to_string(),
        title: title.to_string(),
        position: max_pos + 1.0,
        created_at: now_timestamp(),
        collapsed: false,
    };
    write_json(&list_json(data_dir, board_id, &list.id), &list)?;
    Ok(list)
}

fn max_position(data_dir: &Path, board_id: &str) -> Result<f64, AppError> {
    Ok(walk::lists(data_dir, board_id)?
        .iter()
        .map(|l| l.position)
        .fold(0.0, f64::max))
}

pub fn update_list(
    data_dir: &Path,
    list_id: &str,
    title: Option<&ListTitle>,
    position: Option<Position>,
    collapsed: Option<bool>,
) -> Result<List, AppError> {
    let board_id = find_board_for_list(data_dir, list_id)?;
    let path = list_json(data_dir, &board_id, list_id);
    let mut list: List = read_json(&path)?;

    if let Some(t) = title {
        list.title = t.to_string();
    }
    if let Some(p) = position {
        list.position = *p;
    }
    if let Some(c) = collapsed {
        list.collapsed = c;
    }
    write_json(&path, &list)?;
    Ok(list)
}

pub fn delete_list(data_dir: &Path, list_id: &str) -> Result<(), AppError> {
    let board_id = find_board_for_list(data_dir, list_id)?;
    let orphaned_card_ids = archive_into_orphans(data_dir, &board_id, list_id)?;
    let dir = list_dir(data_dir, &board_id, list_id);
    track("deleted dir", &dir);
    fs::remove_dir_all(&dir)?;
    remove_dir_if_empty(&lists_dir(data_dir, &board_id));
    for cid in orphaned_card_ids {
        card_index::record(
            &cid,
            CardLocation::Orphaned {
                board_id: board_id.clone(),
            },
        );
    }
    Ok(())
}

/// Copies every card of the list, archived, into `archived_cards/`; returns their ids.
fn archive_into_orphans(
    data_dir: &Path,
    board_id: &str,
    list_id: &str,
) -> Result<Vec<String>, AppError> {
    let archive_dir = archived_cards_dir(data_dir, board_id);
    let mut ids = Vec::new();
    // Strict, unlike board reads, and all read before any write: a card that
    // can't be read stops the delete before anything is copied, rather than
    // vanishing with its list or leaving duplicates in the archive.
    let cards = walk::card_paths(&cards_dir(data_dir, board_id, list_id))?
        .iter()
        .map(|path| read_card(path))
        .collect::<Result<Vec<_>, _>>()?;
    refuse_unmanaged_files(data_dir, board_id, list_id, &cards)?;
    for mut card in cards {
        card.archived = true;
        card.archived_at = Some(now_timestamp());
        fs::create_dir_all(&archive_dir)?;
        write_card(&archive_dir.join(format!("{}.json", card.id)), &mut card)?;
        ids.push(card.id);
    }
    Ok(ids)
}

/// Deleting a list removes its folder, so anything in it that isn't ours to
/// drop — sync-conflict copies, strays, a card stored under another card's
/// name (archiving would overwrite that card) — stops the delete (ADR-0040:
/// never delete what the user may need). Noise and our temp files may go.
fn refuse_unmanaged_files(
    data_dir: &Path,
    board_id: &str,
    list_id: &str,
    cards: &[crate::models::Card],
) -> Result<(), AppError> {
    let disposable = |name: &str| is_noise(name) || is_own_temp(name);
    let mut found = Vec::new();
    for entry in read_dir_live(&list_dir(data_dir, board_id, list_id))? {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name != "list.json" && name != "cards" && !disposable(&name) {
            found.push(name);
        }
    }
    for entry in read_dir_live(&cards_dir(data_dir, board_id, list_id))? {
        let name = entry.file_name().to_string_lossy().into_owned();
        let misnamed = json_file_id(&name).is_some_and(|id| !cards.iter().any(|c| c.id == id));
        if (json_file_id(&name).is_none() && !disposable(&name)) || misnamed {
            found.push(format!("cards/{name}"));
        }
    }
    if found.is_empty() {
        return Ok(());
    }
    found.sort();
    Err(AppError::Conflict(format!(
        "The list folder also holds files Synkban doesn't manage ({}). \
         Resolve or move them first (see the warnings banner), then delete the list.",
        found.join(", ")
    )))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fields::{valid, Position};
    use crate::store::boards::{create_board, get_board};
    use crate::store::cards::{create_card, get_archived_cards};
    use crate::store::io::drain_file_ops;
    use tempfile::TempDir;

    fn tmp() -> TempDir {
        let d = TempDir::new().unwrap();
        drain_file_ops(d.path());
        d
    }

    #[test]
    fn create_list_basic() {
        let d = tmp();
        let b = create_board(d.path(), &valid("Board")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("To Do")).unwrap();
        assert_eq!(l.title, "To Do");
        assert_eq!(l.board_id, b.id);
        assert_eq!(l.position, 1.0);
    }

    #[test]
    fn create_list_position_increments() {
        let d = tmp();
        let b = create_board(d.path(), &valid("Board")).unwrap();
        let l1 = create_list(d.path(), &b.id, &valid("A")).unwrap();
        let l2 = create_list(d.path(), &b.id, &valid("B")).unwrap();
        let l3 = create_list(d.path(), &b.id, &valid("C")).unwrap();
        assert_eq!(l1.position, 1.0);
        assert_eq!(l2.position, 2.0);
        assert_eq!(l3.position, 3.0);
    }

    #[test]
    fn create_list_board_not_found() {
        let d = tmp();
        let err = create_list(d.path(), "fake", &valid("List")).unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));
    }

    #[test]
    fn update_list_title() {
        let d = tmp();
        let b = create_board(d.path(), &valid("Board")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("Old")).unwrap();
        let updated = update_list(d.path(), &l.id, Some(&valid("New")), None, None).unwrap();
        assert_eq!(updated.title, "New");
        assert_eq!(updated.position, l.position);
    }

    #[test]
    fn update_list_position() {
        let d = tmp();
        let b = create_board(d.path(), &valid("Board")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("List")).unwrap();
        let updated = update_list(
            d.path(),
            &l.id,
            None,
            Some(Position::try_from(5.5).unwrap()),
            None,
        )
        .unwrap();
        assert_eq!(updated.position, 5.5);
        assert_eq!(updated.title, "List");
    }

    #[test]
    fn update_list_collapsed_persists_and_defaults_to_expanded() {
        let d = tmp();
        let b = create_board(d.path(), &valid("B")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("L")).unwrap();
        assert!(!l.collapsed);
        assert!(
            update_list(d.path(), &l.id, None, None, Some(true))
                .unwrap()
                .collapsed
        );
        // Other updates leave it alone.
        let renamed = update_list(d.path(), &l.id, Some(&valid("R")), None, None).unwrap();
        assert!(renamed.collapsed);
        assert!(get_board(d.path(), &b.id).unwrap().lists[0].collapsed);
    }

    #[test]
    fn update_list_not_found() {
        let d = tmp();
        let err = update_list(d.path(), "fake", Some(&valid("X")), None, None).unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));
    }

    #[test]
    fn delete_list_empty() {
        let d = tmp();
        let b = create_board(d.path(), &valid("Board")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("List")).unwrap();
        delete_list(d.path(), &l.id).unwrap();
        assert!(get_board(d.path(), &b.id).unwrap().lists.is_empty());
    }

    #[test]
    fn delete_list_archives_cards() {
        let d = tmp();
        let b = create_board(d.path(), &valid("Board")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("List")).unwrap();
        create_card(d.path(), &l.id, &valid("Card 1")).unwrap();
        create_card(d.path(), &l.id, &valid("Card 2")).unwrap();
        create_card(d.path(), &l.id, &valid("Card 3")).unwrap();
        delete_list(d.path(), &l.id).unwrap();

        assert!(!list_dir(d.path(), &b.id, &l.id).exists());
        let archived = get_archived_cards(d.path(), &b.id).unwrap();
        assert_eq!(archived.len(), 3);
        assert!(archived.iter().all(|c| c.archived));
    }

    #[test]
    fn delete_list_with_unreadable_card_fails_and_keeps_the_list() {
        let d = tmp();
        let b = create_board(d.path(), &valid("Board")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("List")).unwrap();
        create_card(d.path(), &l.id, &valid("Card")).unwrap();
        let corrupt = cards_dir(d.path(), &b.id, &l.id).join("corrupt.json");
        fs::write(&corrupt, b"{ broken").unwrap();

        assert!(delete_list(d.path(), &l.id).is_err());
        assert!(list_dir(d.path(), &b.id, &l.id).exists());
        assert!(corrupt.exists());
        assert!(
            !archived_cards_dir(d.path(), &b.id).exists(),
            "nothing copied before the failure"
        );
    }

    #[test]
    fn delete_list_refuses_files_it_would_lose() {
        let d = tmp();
        let b = create_board(d.path(), &valid("Board")).unwrap();
        for (i, stray) in [
            "cards/a.sync-conflict-20260101-120000-ABCDEFG.json",
            "cards/notes.txt",
            "cards/.0b7e6c5a-1d2f-4a3b-9c8d-7e6f5a4b3c2d.json.icloud",
            "list.json.orig",
        ]
        .into_iter()
        .enumerate()
        {
            let l = create_list(d.path(), &b.id, &valid(&format!("L{i}"))).unwrap();
            let c = create_card(d.path(), &l.id, &valid("Card")).unwrap();
            let dir = list_dir(d.path(), &b.id, &l.id);
            fs::write(dir.join(stray), b"{}").unwrap();

            let err = delete_list(d.path(), &l.id).unwrap_err();
            assert!(
                matches!(&err, AppError::Conflict(m) if m.contains(stray)),
                "{stray}: {err}"
            );
            assert!(dir.join(stray).exists(), "{stray} kept");
            assert!(cards_dir(d.path(), &b.id, &l.id)
                .join(format!("{}.json", c.id))
                .exists());
            assert!(
                !archived_cards_dir(d.path(), &b.id).exists(),
                "{stray}: nothing archived"
            );
        }
    }

    #[test]
    fn delete_list_refuses_card_stored_under_another_name() {
        let d = tmp();
        let b = create_board(d.path(), &valid("Board")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("L")).unwrap();
        let c = create_card(d.path(), &l.id, &valid("Card")).unwrap();
        let cdir = cards_dir(d.path(), &b.id, &l.id);
        // A OneDrive-style copy holding the same id: archiving both would
        // write one over the other.
        fs::copy(
            cdir.join(format!("{}.json", c.id)),
            cdir.join(format!("{}-HOST.json", c.id)),
        )
        .unwrap();

        let err = delete_list(d.path(), &l.id).unwrap_err();
        assert!(
            matches!(&err, AppError::Conflict(m) if m.contains("-HOST.json")),
            "{err}"
        );
        assert!(list_dir(d.path(), &b.id, &l.id).exists());
    }

    #[test]
    fn delete_list_ignores_noise_and_own_temp_files() {
        let d = tmp();
        let b = create_board(d.path(), &valid("Board")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("L")).unwrap();
        create_card(d.path(), &l.id, &valid("Card")).unwrap();
        let dir = list_dir(d.path(), &b.id, &l.id);
        fs::write(dir.join(".DS_Store"), b"x").unwrap();
        fs::write(dir.join("cards/Thumbs.db"), b"x").unwrap();
        let temp = crate::store::io::tmp_sibling(&dir.join("list.json"));
        fs::write(&temp, b"x").unwrap();

        delete_list(d.path(), &l.id).unwrap();
        assert!(!dir.exists());
        assert_eq!(get_archived_cards(d.path(), &b.id).unwrap().len(), 1);
    }

    #[test]
    fn delete_list_not_found() {
        let d = tmp();
        let err = delete_list(d.path(), "fake").unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));
    }

    #[test]
    fn delete_last_list_removes_lists_parent_dir() {
        let d = tmp();
        let b = create_board(d.path(), &valid("B")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("L")).unwrap();
        let lists_parent = lists_dir(d.path(), &b.id);
        assert!(lists_parent.exists());
        delete_list(d.path(), &l.id).unwrap();
        assert!(
            !lists_parent.exists(),
            "lists/ parent should be cleaned up when empty"
        );
    }

    #[test]
    fn lists_parent_kept_with_remaining_lists() {
        let d = tmp();
        let b = create_board(d.path(), &valid("B")).unwrap();
        let l1 = create_list(d.path(), &b.id, &valid("L1")).unwrap();
        let _l2 = create_list(d.path(), &b.id, &valid("L2")).unwrap();
        delete_list(d.path(), &l1.id).unwrap();
        assert!(
            lists_dir(d.path(), &b.id).exists(),
            "lists/ kept while l2 remains"
        );
    }
}
