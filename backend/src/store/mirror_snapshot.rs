//! Read-only workspace snapshot for the Readable Mirror exporter (ADR-0035).

use std::cmp::Ordering;
use std::collections::HashMap;
use std::path::Path;

use crate::errors::AppError;
use crate::models::{BoardMode, Card, Label};
use crate::store::boards::{cmp_position, BoardFile};
use crate::store::{attachments, io, walk};

#[derive(Debug, Clone)]
pub struct MirrorSnapshot {
    pub active_boards: Vec<MirrorBoard>,
    pub archived_boards: Vec<MirrorBoard>,
    /// Unreadable files the walk skipped (the mirror aborts on any).
    pub warnings: Vec<crate::models::Warning>,
}

#[derive(Debug, Clone)]
pub struct MirrorBoard {
    pub id: String,
    pub title: String,
    pub created_at: String,
    pub color: Option<String>,
    pub archived: bool,
    pub archived_at: Option<String>,
    pub position: f64,
    pub mode: BoardMode,
    pub labels: Vec<Label>,
    pub lists: Vec<MirrorList>,
    pub archived_cards: Vec<MirrorArchivedCard>,
}

#[derive(Debug, Clone)]
pub struct MirrorList {
    pub id: String,
    pub title: String,
    pub position: f64,
    pub created_at: String,
    pub cards: Vec<Card>,
}

#[derive(Debug, Clone)]
pub struct MirrorArchivedCard {
    pub card: Card,
    pub origin_list_title: Option<String>,
}

/// UI order of lists and cards — `(position, created_at, id)` — made total
/// so repeated exports render identically.
fn cmp_ui_order(a: (f64, &str, &str), b: (f64, &str, &str)) -> Ordering {
    cmp_position(a.0, b.0)
        .then_with(|| a.1.cmp(b.1))
        .then_with(|| a.2.cmp(b.2))
}

/// Sort key for "newest archived first"; legacy entries lack `archived_at`.
fn archival_key<'a>(archived_at: &'a Option<String>, created_at: &'a str) -> &'a str {
    archived_at.as_deref().unwrap_or(created_at)
}

/// Gather every board (active and archived), list, active card, archived card,
/// and attachment metadata from `data_dir` in deterministic UI order, along
/// with any corrupt-file warnings encountered while walking the tree.
pub fn snapshot_for_mirror(data_dir: &Path) -> Result<MirrorSnapshot, AppError> {
    let _ = io::drain_warnings();

    let mut active_boards = Vec::new();
    let mut archived_boards = Vec::new();
    for bf in walk::board_files(data_dir)? {
        let board = snapshot_board(data_dir, bf)?;
        if board.archived {
            archived_boards.push(board);
        } else {
            active_boards.push(board);
        }
    }
    active_boards.sort_by(|a, b| {
        cmp_position(a.position, b.position)
            .then_with(|| b.created_at.cmp(&a.created_at))
            .then_with(|| a.id.cmp(&b.id))
    });
    archived_boards.sort_by(|a, b| {
        archival_key(&b.archived_at, &b.created_at)
            .cmp(archival_key(&a.archived_at, &a.created_at))
            .then_with(|| a.id.cmp(&b.id))
    });

    let mut warnings = io::drain_warnings();
    warnings.sort_by(|a, b| a.path.cmp(&b.path));

    Ok(MirrorSnapshot {
        active_boards,
        archived_boards,
        warnings,
    })
}

fn snapshot_board(data_dir: &Path, bf: BoardFile) -> Result<MirrorBoard, AppError> {
    let mut raw_lists = walk::lists(data_dir, &bf.id)?;
    raw_lists.sort_by(|a, b| {
        cmp_ui_order(
            (a.position, &a.created_at, &a.id),
            (b.position, &b.created_at, &b.id),
        )
    });
    let list_titles: HashMap<String, String> = raw_lists
        .iter()
        .map(|l| (l.id.clone(), l.title.clone()))
        .collect();

    let mut lists = Vec::with_capacity(raw_lists.len());
    let mut archived_cards = Vec::new();
    for list in raw_lists {
        let mut active = Vec::new();
        for card in
            cards_with_attachments(data_dir, &bf.id, walk::cards(data_dir, &bf.id, &list.id)?)
        {
            if card.archived {
                let origin_list_title = list_titles.get(&card.list_id).cloned();
                archived_cards.push(MirrorArchivedCard {
                    card,
                    origin_list_title,
                });
            } else {
                active.push(card);
            }
        }
        active.sort_by(|a, b| {
            cmp_ui_order(
                (a.position, &a.created_at, &a.id),
                (b.position, &b.created_at, &b.id),
            )
        });
        lists.push(MirrorList {
            id: list.id,
            title: list.title,
            position: list.position,
            created_at: list.created_at,
            cards: active,
        });
    }
    let orphans = walk::orphaned_cards(data_dir, &bf.id)?;
    archived_cards.extend(
        cards_with_attachments(data_dir, &bf.id, orphans).map(|card| MirrorArchivedCard {
            card,
            origin_list_title: None,
        }),
    );
    archived_cards.sort_by(|a, b| {
        archival_key(&b.card.archived_at, &b.card.created_at)
            .cmp(archival_key(&a.card.archived_at, &a.card.created_at))
            .then_with(|| a.card.id.cmp(&b.card.id))
    });

    // Catch corrupt attachment sidecars even if not loaded via a card dir.
    walk::scan_attachment_sidecars(data_dir, &bf.id);

    Ok(MirrorBoard {
        id: bf.id,
        title: bf.title,
        created_at: bf.created_at,
        color: bf.color,
        archived: bf.archived,
        archived_at: bf.archived_at,
        position: bf.position,
        mode: bf.mode,
        labels: bf.labels,
        lists,
        archived_cards,
    })
}

fn cards_with_attachments<'a>(
    data_dir: &'a Path,
    board_id: &'a str,
    cards: Vec<Card>,
) -> impl Iterator<Item = Card> + 'a {
    cards.into_iter().map(move |mut card| {
        card.attachments = attachments::load_attachments(data_dir, board_id, &card.id);
        card
    })
}
