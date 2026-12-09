//! Garbage in the data tree: one plan shared by the startup reconcile, the
//! on-demand cleanup (`POST /api/cleanup`) and the `leftover` warnings
//! (`health.rs`), so what the UI announces is exactly what gets deleted
//! (ADR-0004, ADR-0040).
//!
//! Garbage is:
//!   - attachment dirs whose card no longer exists on the board,
//!   - partial attachments — binary without sidecar, sidecar without binary,
//!     orphan thumbnail,
//!   - our own interrupted-write temp files (`.{name}.{uuid}.tmp`) anywhere
//!     under `boards/`.
//!
//! Only entries older than [`GRACE`] count, so an in-flight sync (attachment
//! arriving before its card, a half-transferred blob) or write is left
//! alone. Names the layout doesn't define — conflict copies, strays — are
//! never garbage (`names.rs`); they're warned about instead.
//!
//! The reconcile also migrates legacy attachment metadata still embedded in
//! card JSON into sidecar files (then strips it from the card).

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::errors::AppError;
use crate::store::cards::{read_card, write_card};
use crate::store::io::{is_dir_live, read_dir_live, remove_dir_if_empty, track, write_json};
use crate::store::names::{
    conflict_original, icloud_placeholder, is_entity_id, is_noise, is_own_temp, json_file_id,
};
use crate::store::paths::*;

/// Entries younger than this are skipped — they may be mid-write or mid-sync.
pub(crate) const GRACE: Duration = Duration::from_secs(300);

/// Why an entry is garbage.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Reason {
    DeletedCardAttachments,
    MissingSidecar,
    MissingBinary,
    OrphanThumbnail,
    InterruptedWrite,
}

impl Reason {
    /// What it is, for the `leftover` warning.
    pub(crate) fn message(self) -> &'static str {
        match self {
            Self::DeletedCardAttachments => {
                "Attachments of a card that no longer exists. Clean up deletes them."
            }
            Self::MissingSidecar => {
                "Attachment file without its metadata (an interrupted upload). Clean up deletes it."
            }
            Self::MissingBinary => {
                "Attachment metadata without its file, so the attachment can't be opened. \
                 Clean up deletes it."
            }
            Self::OrphanThumbnail => {
                "Thumbnail of an attachment that no longer exists. Clean up deletes it."
            }
            Self::InterruptedWrite => "Temporary file of an interrupted save. Clean up deletes it.",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Garbage {
    pub path: PathBuf,
    pub is_dir: bool,
    pub reason: Reason,
}

/// Startup reconcile: migrate legacy attachment metadata, then delete the
/// garbage. Returns the number of actions taken. A failure aborts with the
/// error so the caller can log it.
pub fn reconcile(data_dir: &Path) -> Result<usize, AppError> {
    let mut actions = 0;
    for board_id in crate::store::walk::board_ids(data_dir)? {
        actions += migrate_board(data_dir, &board_id)?;
    }
    Ok(actions + execute(&plan(data_dir)?))
}

/// Deletes the garbage now (`POST /api/cleanup`). Holds the card write lock
/// so a concurrent cross-board move (card written, attachments renamed
/// after) can't look like a deleted card's attachments.
pub fn cleanup(data_dir: &Path) -> Result<usize, AppError> {
    let _lock = crate::store::io::card_write_lock();
    Ok(execute(&plan(data_dir)?))
}

/// Everything that is garbage right now. An unreadable card dir aborts:
/// counting its cards as gone would reclaim live attachments.
pub(crate) fn plan(data_dir: &Path) -> Result<Vec<Garbage>, AppError> {
    let mut out = Vec::new();
    temp_files(&boards_dir(data_dir), &mut out)?;
    for board_id in crate::store::walk::board_ids(data_dir)? {
        attachment_garbage(data_dir, &board_id, &mut out)?;
    }
    // A temp file inside a garbage dir goes with the dir.
    let dirs: Vec<PathBuf> = out
        .iter()
        .filter(|g| g.is_dir)
        .map(|g| g.path.clone())
        .collect();
    out.retain(|g| !dirs.iter().any(|d| g.path != *d && g.path.starts_with(d)));
    Ok(out)
}

/// Deletes the planned entries still past the grace window (re-checked: the
/// plan may be stale), then empty attachment dirs. Returns the count deleted.
pub(crate) fn execute(plan: &[Garbage]) -> usize {
    let mut n = 0;
    for g in plan {
        let settled = if g.is_dir {
            dir_older_than_grace(&g.path)
        } else {
            older_than_grace(&g.path)
        };
        if !settled {
            continue;
        }
        let removed = if g.is_dir {
            track("deleted dir", &g.path);
            fs::remove_dir_all(&g.path)
        } else {
            track("deleted", &g.path);
            fs::remove_file(&g.path)
        };
        if removed.is_err() {
            continue;
        }
        n += 1;
        if g.reason != Reason::InterruptedWrite {
            // `attachments/{cid}/` and `attachments/` once empty.
            let mut parent = g.path.parent();
            if !g.is_dir {
                if let Some(card_dir) = parent {
                    remove_dir_if_empty(card_dir);
                    parent = card_dir.parent();
                }
            }
            if let Some(root) = parent {
                remove_dir_if_empty(root);
            }
        }
    }
    n
}

/// Move any attachment metadata still embedded in card JSON into sidecar files,
/// then rewrite the card (which strips the embedded copy).
fn migrate_board(data_dir: &Path, board_id: &str) -> Result<usize, AppError> {
    let mut n = 0;
    for path in card_files(data_dir, board_id)? {
        // A single corrupt card must not abort the whole startup sweep — skip
        // it (with a warning) so migration/cleanup still runs for the rest.
        let mut card = match read_card(&path) {
            Ok(card) => card,
            Err(e) => {
                crate::store::io::warn_skip(data_dir, &path, "card", &e);
                continue;
            }
        };
        if card.attachments.is_empty() {
            continue;
        }
        let att_dir = attachment_dir(data_dir, board_id, &card.id);
        fs::create_dir_all(&att_dir)?;
        for att in &card.attachments {
            let sidecar = att_dir.join(format!("{}.json", att.id));
            if !sidecar.exists() {
                write_json(&sidecar, att)?;
                n += 1;
            }
        }
        write_card(&path, &mut card)?;
    }
    Ok(n)
}

/// Our temp files past grace, anywhere under `dir` (noise dirs skipped).
fn temp_files(dir: &Path, out: &mut Vec<Garbage>) -> Result<(), AppError> {
    for entry in read_dir_live(dir)? {
        let name = entry.file_name().to_string_lossy().into_owned();
        if is_noise(&name) {
            continue;
        }
        if is_dir_live(&entry)? {
            temp_files(&entry.path(), out)?;
        } else if is_own_temp(&name) && older_than_grace(&entry.path()) {
            out.push(Garbage {
                path: entry.path(),
                is_dir: false,
                reason: Reason::InterruptedWrite,
            });
        }
    }
    Ok(())
}

/// An entry of an attachment dir, by name.
enum AttFile {
    Binary(String),
    Sidecar(String),
    Thumb(String),
    /// Noise and our temp files: neither data nor a reason to keep the dir.
    Ignorable,
    /// Conflict copies and strays: never deleted.
    Foreign,
}

fn att_file(name: &str, is_dir: bool) -> AttFile {
    // An offloaded file still exists (in iCloud): pair it like the original,
    // or its other half would look partial and be deleted.
    if let Some(original) = icloud_placeholder(name).filter(|_| !is_dir) {
        return att_file(original, false);
    }
    if is_noise(name) || (!is_dir && is_own_temp(name)) {
        AttFile::Ignorable
    } else if is_dir || conflict_original(name).is_some() {
        AttFile::Foreign
    } else if let Some(id) = json_file_id(name) {
        AttFile::Sidecar(id.to_string())
    } else if let Some(id) = name.strip_suffix("_thumb").filter(|id| is_entity_id(id)) {
        AttFile::Thumb(id.to_string())
    } else if is_entity_id(name) {
        AttFile::Binary(name.to_string())
    } else {
        AttFile::Foreign
    }
}

fn attachment_garbage(
    data_dir: &Path,
    board_id: &str,
    out: &mut Vec<Garbage>,
) -> Result<(), AppError> {
    let entries = read_dir_live(&board_dir(data_dir, board_id).join("attachments"))?;
    if entries.is_empty() {
        return Ok(());
    }
    let live = live_card_ids(data_dir, board_id)?;
    for entry in entries {
        let card_id = entry.file_name().to_string_lossy().into_owned();
        if !is_entity_id(&card_id) || !is_dir_live(&entry)? {
            continue; // reported by health.rs, never deleted
        }
        let dir = entry.path();
        let files: Vec<(PathBuf, AttFile)> = read_dir_live(&dir)?
            .into_iter()
            .map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                let is_dir = is_dir_live(&e).unwrap_or(true);
                (e.path(), att_file(&name, is_dir))
            })
            .collect();
        if live.contains(&card_id) {
            partial_attachments(&files, out);
        } else if !files.iter().any(|(_, f)| matches!(f, AttFile::Foreign)) {
            if dir_older_than_grace(&dir) {
                out.push(Garbage {
                    path: dir,
                    is_dir: true,
                    reason: Reason::DeletedCardAttachments,
                });
            }
        } else {
            // Keep the dir for what isn't ours; reclaim the rest.
            for (path, f) in files {
                let ours = matches!(
                    f,
                    AttFile::Binary(_) | AttFile::Sidecar(_) | AttFile::Thumb(_)
                );
                if ours && older_than_grace(&path) {
                    out.push(Garbage {
                        path,
                        is_dir: false,
                        reason: Reason::DeletedCardAttachments,
                    });
                }
            }
        }
    }
    Ok(())
}

/// Within a live card's attachment dir: files that aren't a complete
/// (binary + sidecar) pair.
fn partial_attachments(files: &[(PathBuf, AttFile)], out: &mut Vec<Garbage>) {
    let ids = |pick: fn(&AttFile) -> Option<&String>| -> HashSet<&String> {
        files.iter().filter_map(|(_, f)| pick(f)).collect()
    };
    let binaries = ids(|f| match f {
        AttFile::Binary(id) => Some(id),
        _ => None,
    });
    let sidecars = ids(|f| match f {
        AttFile::Sidecar(id) => Some(id),
        _ => None,
    });
    for (path, f) in files {
        let reason = match f {
            AttFile::Binary(id) if !sidecars.contains(id) => Reason::MissingSidecar,
            AttFile::Sidecar(id) if !binaries.contains(id) => Reason::MissingBinary,
            AttFile::Thumb(id) if !(binaries.contains(id) && sidecars.contains(id)) => {
                Reason::OrphanThumbnail
            }
            _ => continue,
        };
        if older_than_grace(path) {
            out.push(Garbage {
                path: path.clone(),
                is_dir: false,
                reason,
            });
        }
    }
}

/// Ids of every card file on the board, in any list dir (with or without
/// `list.json`: a list missing its marker is hidden, not gone) and orphaned,
/// plus the originals of conflict copies and of iCloud placeholders — their
/// attachments stay.
fn live_card_ids(data_dir: &Path, board_id: &str) -> Result<HashSet<String>, AppError> {
    let mut dirs = vec![archived_cards_dir(data_dir, board_id)];
    for entry in read_dir_live(&lists_dir(data_dir, board_id))? {
        if is_dir_live(&entry)? {
            dirs.push(entry.path().join("cards"));
        }
    }
    let mut ids = HashSet::new();
    for dir in &dirs {
        for entry in read_dir_live(dir)? {
            let name = entry.file_name().to_string_lossy().into_owned();
            let name = icloud_placeholder(&name).unwrap_or(&name);
            let original = conflict_original(name);
            let name = original.as_deref().unwrap_or(name);
            if let Some(id) = json_file_id(name) {
                ids.insert(id.to_string());
            }
        }
    }
    Ok(ids)
}

/// Every card JSON of the board: in its lists and orphaned.
fn card_files(data_dir: &Path, board_id: &str) -> Result<Vec<PathBuf>, AppError> {
    let mut dirs: Vec<PathBuf> = crate::store::walk::list_ids(data_dir, board_id)?
        .iter()
        .map(|list_id| cards_dir(data_dir, board_id, list_id))
        .collect();
    dirs.push(archived_cards_dir(data_dir, board_id));
    let mut files = Vec::new();
    for dir in &dirs {
        files.extend(crate::store::walk::card_paths(dir)?);
    }
    Ok(files)
}

pub(crate) fn past_grace(modified: SystemTime) -> bool {
    SystemTime::now()
        .duration_since(modified)
        .is_ok_and(|age| age > GRACE)
}

pub(crate) fn older_than_grace(path: &Path) -> bool {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .is_ok_and(past_grace)
}

/// True when every entry in the dir is older than the grace window (or the dir
/// is empty), i.e. nothing in it looks freshly synced.
fn dir_older_than_grace(dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(dir) else {
        return false;
    };
    let mut newest: Option<SystemTime> = None;
    for entry in entries.flatten() {
        if let Ok(modified) = entry.metadata().and_then(|m| m.modified()) {
            newest = Some(newest.map_or(modified, |n| n.max(modified)));
        }
    }
    newest.is_none_or(past_grace)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fields::valid;
    use crate::models::{Attachment, Card};
    use crate::store::attachments::{create_attachment, load_attachments};
    use crate::store::boards::create_board;
    use crate::store::cards::create_card;
    use crate::store::io::{drain_file_ops, read_json, write_json as raw_write_json};
    use crate::store::lists::create_list;
    use std::fs::{self, File};
    use std::time::{Duration, SystemTime};
    use tempfile::TempDir;

    fn tmp() -> TempDir {
        let d = TempDir::new().unwrap();
        drain_file_ops(d.path());
        d
    }

    /// Backdate a file's mtime past the grace window so the sweep will touch it.
    fn age(path: &Path) {
        age_by(path, GRACE + Duration::from_secs(60));
    }

    fn age_by(path: &Path, by: Duration) {
        let f = File::options().write(true).open(path).unwrap();
        f.set_modified(SystemTime::now() - by).unwrap();
    }

    fn age_all(dir: &Path) {
        for entry in fs::read_dir(dir).unwrap().flatten() {
            age(&entry.path());
        }
    }

    #[test]
    fn reconcile_removes_orphaned_attachment_dir() {
        let d = tmp();
        let b = create_board(d.path(), &valid("B")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("L")).unwrap();
        let c = create_card(d.path(), &l.id, &valid("C")).unwrap();
        create_attachment(d.path(), &c.id, "f.txt", "text/plain", b"x").unwrap();

        let att_dir = attachment_dir(d.path(), &b.id, &c.id);
        // Simulate the card being gone but its attachment dir left behind.
        fs::remove_file(cards_dir(d.path(), &b.id, &l.id).join(format!("{}.json", c.id))).unwrap();
        age_all(&att_dir);

        let n = reconcile(d.path()).unwrap();
        assert!(n >= 1);
        assert!(!att_dir.exists());
    }

    #[test]
    fn reconcile_keeps_live_card_attachments() {
        let d = tmp();
        let b = create_board(d.path(), &valid("B")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("L")).unwrap();
        let c = create_card(d.path(), &l.id, &valid("C")).unwrap();
        let att = create_attachment(d.path(), &c.id, "f.txt", "text/plain", b"x").unwrap();
        let att_dir = attachment_dir(d.path(), &b.id, &c.id);
        age_all(&att_dir);

        reconcile(d.path()).unwrap();
        assert!(att_dir.join(&att.id).exists());
        assert!(att_dir.join(format!("{}.json", att.id)).exists());
    }

    /// Replace `path` with its iCloud placeholder `.{name}.icloud`, aged.
    fn offload(path: &Path) {
        let name = path.file_name().unwrap().to_string_lossy();
        let placeholder = path.with_file_name(format!(".{name}.icloud"));
        fs::rename(path, &placeholder).unwrap();
        age(&placeholder);
    }

    #[test]
    fn icloud_offloaded_card_keeps_its_attachments() {
        let d = tmp();
        let b = create_board(d.path(), &valid("B")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("L")).unwrap();
        let c = create_card(d.path(), &l.id, &valid("C")).unwrap();
        create_attachment(d.path(), &c.id, "f.txt", "text/plain", b"x").unwrap();
        let att_dir = attachment_dir(d.path(), &b.id, &c.id);
        offload(&cards_dir(d.path(), &b.id, &l.id).join(format!("{}.json", c.id)));
        age_all(&att_dir);

        assert!(plan(d.path()).unwrap().is_empty());
        assert_eq!(reconcile(d.path()).unwrap(), 0);
        assert!(att_dir.exists());
    }

    #[test]
    fn icloud_offloaded_half_keeps_the_other_half() {
        for offloaded_sidecar in [false, true] {
            let d = tmp();
            let b = create_board(d.path(), &valid("B")).unwrap();
            let l = create_list(d.path(), &b.id, &valid("L")).unwrap();
            let c = create_card(d.path(), &l.id, &valid("C")).unwrap();
            let att = create_attachment(d.path(), &c.id, "f.txt", "text/plain", b"x").unwrap();
            let att_dir = attachment_dir(d.path(), &b.id, &c.id);
            age_all(&att_dir);
            let (gone, kept) = (
                att_dir.join(&att.id),
                att_dir.join(format!("{}.json", att.id)),
            );
            let (gone, kept) = if offloaded_sidecar {
                (kept, gone)
            } else {
                (gone, kept)
            };
            offload(&gone);

            assert!(
                plan(d.path()).unwrap().is_empty(),
                "sidecar offloaded: {offloaded_sidecar}"
            );
            reconcile(d.path()).unwrap();
            assert!(kept.exists(), "sidecar offloaded: {offloaded_sidecar}");
        }
    }

    #[test]
    fn reconcile_removes_binary_without_sidecar() {
        let d = tmp();
        let b = create_board(d.path(), &valid("B")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("L")).unwrap();
        let c = create_card(d.path(), &l.id, &valid("C")).unwrap();
        let att_dir = attachment_dir(d.path(), &b.id, &c.id);
        fs::create_dir_all(&att_dir).unwrap();
        // Partial write: binary only, no sidecar.
        let orphan = att_dir.join("11111111-1111-1111-1111-111111111111");
        fs::write(&orphan, b"leftover").unwrap();
        age(&orphan);

        let n = reconcile(d.path()).unwrap();
        assert!(n >= 1);
        assert!(!orphan.exists());
    }

    #[test]
    fn reconcile_skips_recent_partial_files() {
        let d = tmp();
        let b = create_board(d.path(), &valid("B")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("L")).unwrap();
        let c = create_card(d.path(), &l.id, &valid("C")).unwrap();
        let att_dir = attachment_dir(d.path(), &b.id, &c.id);
        fs::create_dir_all(&att_dir).unwrap();
        // Fresh binary without sidecar — looks mid-sync, must be left alone.
        let recent = att_dir.join("22222222-2222-2222-2222-222222222222");
        fs::write(&recent, b"in-flight").unwrap();

        reconcile(d.path()).unwrap();
        assert!(recent.exists());
    }

    #[test]
    fn reconcile_skips_corrupt_card_without_aborting_sweep() {
        let d = tmp();
        let b = create_board(d.path(), &valid("B")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("L")).unwrap();
        let c = create_card(d.path(), &l.id, &valid("C")).unwrap();
        // A corrupt card sitting next to a real orphaned attachment dir.
        fs::write(
            cards_dir(d.path(), &b.id, &l.id).join("broken.json"),
            b"{ nope",
        )
        .unwrap();
        let att_dir = attachment_dir(d.path(), &b.id, &c.id);
        fs::create_dir_all(&att_dir).unwrap();
        let orphan = att_dir.join("44444444-4444-4444-4444-444444444444");
        fs::write(&orphan, b"leftover").unwrap();
        age(&orphan);

        // Must not error despite the corrupt card, and still sweep the orphan.
        let n = reconcile(d.path()).unwrap();
        assert!(n >= 1);
        assert!(!orphan.exists());
    }

    #[test]
    fn reconcile_migrates_legacy_card_attachments() {
        let d = tmp();
        let b = create_board(d.path(), &valid("B")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("L")).unwrap();
        let c = create_card(d.path(), &l.id, &valid("C")).unwrap();

        // Hand-craft a pre-sidecar card: attachment metadata embedded in JSON,
        // binary present, but no sidecar file.
        let card_path = cards_dir(d.path(), &b.id, &l.id).join(format!("{}.json", c.id));
        let mut card: Card = read_json(&card_path).unwrap();
        let legacy = Attachment {
            id: "33333333-3333-3333-3333-333333333333".into(),
            filename: "legacy.txt".into(),
            size: 3,
            content_type: "text/plain".into(),
            created_at: "2024-01-01 00:00:00".into(),
        };
        card.attachments.push(legacy.clone());
        raw_write_json(&card_path, &card).unwrap();
        let att_dir = attachment_dir(d.path(), &b.id, &c.id);
        fs::create_dir_all(&att_dir).unwrap();
        fs::write(att_dir.join(&legacy.id), b"abc").unwrap();

        let n = reconcile(d.path()).unwrap();
        assert!(n >= 1);

        // Sidecar now exists and the card JSON no longer carries attachments.
        let loaded = load_attachments(d.path(), &b.id, &c.id);
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].filename, "legacy.txt");
        let reread: Card = read_json(&card_path).unwrap();
        assert!(reread.attachments.is_empty());
    }

    const ATT: &str = "0b7e6c5a-1d2f-4a3b-9c8d-7e6f5a4b3c2d";

    /// A board with a list and a card: `(dir, board id, list id, card id)`.
    fn seeded() -> (TempDir, String, String, String) {
        let d = tmp();
        let b = create_board(d.path(), &valid("B")).unwrap();
        let l = create_list(d.path(), &b.id, &valid("L")).unwrap();
        let c = create_card(d.path(), &l.id, &valid("C")).unwrap();
        (d, b.id, l.id, c.id)
    }

    fn plant(path: &Path, aged: bool) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, b"x").unwrap();
        if aged {
            age(path);
        }
    }

    fn planned(data: &Path) -> Vec<(String, Reason)> {
        let mut out: Vec<_> = plan(data)
            .unwrap()
            .into_iter()
            .map(|g| (crate::store::io::rel_path(data, &g.path), g.reason))
            .collect();
        out.sort_by(|a, b| a.0.cmp(&b.0));
        out
    }

    #[test]
    fn plan_lists_each_kind_of_leftover() {
        let (d, b, l, c) = seeded();
        let data = d.path();
        let att = attachment_dir(data, &b, &c);
        let gone = attachment_dir(data, &b, "deleted-card");
        let tmp_name = |target: &str| format!(".{target}.{ATT}.tmp");
        plant(&att.join("bin-only"), true);
        plant(&att.join("meta-only.json"), true);
        plant(&att.join("thumb-only_thumb"), true);
        plant(&gone.join(ATT), true);
        plant(&gone.join(format!("{ATT}.json")), true);
        plant(&board_dir(data, &b).join(tmp_name("board.json")), true);
        plant(
            &cards_dir(data, &b, &l).join(tmp_name(&format!("{c}.json"))),
            true,
        );
        plant(&att.join(tmp_name("x")), true);

        let rel = |p: &Path| crate::store::io::rel_path(data, p);
        let mut expected = vec![
            (rel(&att.join("bin-only")), Reason::MissingSidecar),
            (rel(&att.join("meta-only.json")), Reason::MissingBinary),
            (rel(&att.join("thumb-only_thumb")), Reason::OrphanThumbnail),
            (rel(&gone), Reason::DeletedCardAttachments),
            (
                rel(&board_dir(data, &b).join(tmp_name("board.json"))),
                Reason::InterruptedWrite,
            ),
            (
                rel(&cards_dir(data, &b, &l).join(tmp_name(&format!("{c}.json")))),
                Reason::InterruptedWrite,
            ),
            (rel(&att.join(tmp_name("x"))), Reason::InterruptedWrite),
        ];
        expected.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(planned(data), expected);
        assert!(rel(&gone).starts_with("boards/"), "forward slashes");

        assert_eq!(cleanup(data).unwrap(), expected.len());
        assert!(planned(data).is_empty());
        assert!(!gone.exists());
        assert!(!att.exists(), "emptied attachment dir removed");
    }

    #[test]
    fn plan_respects_the_grace_boundary() {
        let (d, b, _, c) = seeded();
        let att = attachment_dir(d.path(), &b, &c);
        let young = att.join("young");
        let old = att.join("old");
        plant(&young, false);
        plant(&old, false);
        age_by(&young, GRACE - Duration::from_secs(5));
        age_by(&old, GRACE + Duration::from_secs(5));
        let tmp_young = board_dir(d.path(), &b).join(format!(".board.json.{ATT}.tmp"));
        plant(&tmp_young, false);
        let names: Vec<_> = planned(d.path()).into_iter().map(|(p, _)| p).collect();
        assert_eq!(names.len(), 1);
        assert!(names[0].ends_with("/old"));
        cleanup(d.path()).unwrap();
        assert!(young.exists() && tmp_young.exists() && !old.exists());
    }

    /// A deleted card's dir with one fresh file looks mid-sync: kept whole.
    #[test]
    fn deleted_card_dir_waits_for_its_newest_file() {
        let (d, b, _, _) = seeded();
        let gone = attachment_dir(d.path(), &b, "gone");
        plant(&gone.join("a"), true);
        plant(&gone.join("a.json"), false);
        assert!(planned(d.path()).is_empty());
        age(&gone.join("a.json"));
        assert_eq!(planned(d.path()).len(), 1);
    }

    #[test]
    fn plan_never_includes_conflicts_strays_or_noise() {
        let (d, b, l, c) = seeded();
        let data = d.path();
        let att = attachment_dir(data, &b, &c);
        let gone = attachment_dir(data, &b, "gone-card");
        let keep = [
            att.join(format!("{ATT} (conflicted copy 2026-01-01).json")),
            att.join(format!("{ATT}.sync-conflict-20260101-120000-ABCDEFG")),
            att.join("notes.txt"),
            att.join(".DS_Store"),
            att.join("._x"),
            gone.join(format!("{ATT} (1).json")),
            gone.join("stray file"),
            board_dir(data, &b).join("attachments/not an id/x"),
            board_dir(data, &b).join("attachments/loose-file"),
            cards_dir(data, &b, &l).join(format!("{c}.sync-conflict-20260101-120000-ABCDEFG.json")),
            board_dir(data, &b).join(".git/objects/.x.0b7e6c5a-1d2f-4a3b-9c8d-7e6f5a4b3c2d.tmp"),
            board_dir(data, &b).join("lists/no-marker/cards/c.json"),
        ];
        for p in &keep {
            plant(p, true);
        }
        // The deleted card's own files still go; the dir stays for the rest.
        plant(&gone.join(ATT), true);
        let p = planned(data);
        assert_eq!(p.len(), 1, "{p:?}");
        assert!(p[0].0.ends_with(&format!("gone-card/{ATT}")));
        assert_eq!(p[0].1, Reason::DeletedCardAttachments);
        cleanup(data).unwrap();
        for k in &keep {
            assert!(k.exists(), "{}", k.display());
        }
    }

    /// Hidden or conflicting cards still own their attachments.
    #[test]
    fn attachments_of_hidden_and_conflicting_cards_are_kept() {
        let (d, b, _, _) = seeded();
        let data = d.path();
        // A list missing list.json (partial sync) …
        plant(
            &lists_dir(data, &b).join("no-marker/cards/hidden-card.json"),
            true,
        );
        // … and a card only present as a conflict copy.
        plant(
            &archived_cards_dir(data, &b).join("copied-card (conflicted copy 2026-01-01).json"),
            true,
        );
        for card in ["hidden-card", "copied-card"] {
            let dir = attachment_dir(data, &b, card);
            plant(&dir.join(ATT), true);
            plant(&dir.join(format!("{ATT}.json")), true);
        }
        assert!(planned(data).is_empty());
    }

    #[test]
    fn execute_rechecks_grace() {
        let (d, b, _, c) = seeded();
        let f = attachment_dir(d.path(), &b, &c).join("bin");
        plant(&f, true);
        let p = plan(d.path()).unwrap();
        assert_eq!(p.len(), 1);
        fs::write(&f, b"touched since").unwrap();
        assert_eq!(execute(&p), 0);
        assert!(f.exists());
    }

    #[test]
    fn reconcile_deletes_old_temp_files_but_keeps_young_ones() {
        let (d, b, l, _) = seeded();
        let old = lists_dir(d.path(), &b)
            .join(&l)
            .join(format!(".list.json.{ATT}.tmp"));
        let young = boards_dir(d.path()).join(format!(".x.{ATT}.tmp"));
        plant(&old, true);
        plant(&young, false);
        assert!(reconcile(d.path()).unwrap() >= 1);
        assert!(!old.exists() && young.exists());
    }
}
