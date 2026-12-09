//! Readable Mirror exporter (ADR-0035): produces a one-way, incremental,
//! read-only HTML + attachment mirror of saved boards, lists, and cards.

pub mod assets;
#[cfg(test)]
mod golden;
pub mod html;
pub mod paths;
pub mod state;

use std::collections::{BTreeMap, BTreeSet, BinaryHeap};
use std::fs::{self, OpenOptions};
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};

use crate::config;
use crate::errors::AppError;
use crate::models::{Card, Label};
use crate::store::io::write_atomic;
use crate::store::{self, MirrorBoard, MirrorSnapshot};

pub use paths::validate_mirror_dir;
pub use state::{is_schedule_due, load_status, reset as reset_status, run_configured_mirror};

pub const MIRROR_FORMAT_VERSION: u32 = 2;
const MANIFEST_FILE: &str = ".synkban-mirror.json";
const LOCK_FILE: &str = ".synkban-mirror.lock";
const LOCK_STALE_AGE: Duration = Duration::from_secs(3600);

static EXPORT_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MirrorStats {
    pub boards: usize,
    pub cards: usize,
    pub cards_written: usize,
    pub cards_pruned: usize,
    pub attachments_copied: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Manifest {
    version: u32,
    #[serde(default)]
    index_hash: String,
    #[serde(default)]
    cards: BTreeMap<String, ManifestCard>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct ManifestCard {
    board_id: String,
    card_id: String,
    card_file: String,
    html_hash: String,
    #[serde(default)]
    attachments: BTreeMap<String, ManifestAttachment>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct ManifestAttachment {
    rel_path: String,
    size: u64,
    content_type: String,
    created_at: String,
    filename: String,
}

struct LockFileGuard {
    path: PathBuf,
}

impl Drop for LockFileGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

fn export_running() -> AppError {
    AppError::Conflict("Another mirror export is currently running in this folder".into())
}

fn is_stale_lock(lock_path: &Path) -> bool {
    fs::metadata(lock_path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|mtime| SystemTime::now().duration_since(mtime).ok())
        .is_some_and(|age| age > LOCK_STALE_AGE)
}

/// Cross-process lock on `mirror_dir`; a lock left by a crashed export is
/// reclaimed once it is stale.
fn acquire_lockfile(mirror_dir: &Path) -> Result<LockFileGuard, AppError> {
    let lock_path = mirror_dir.join(LOCK_FILE);
    for attempt in 0..2 {
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&lock_path)
        {
            Ok(_) => return Ok(LockFileGuard { path: lock_path }),
            Err(e)
                if e.kind() == io::ErrorKind::AlreadyExists
                    && attempt == 0
                    && is_stale_lock(&lock_path) =>
            {
                let _ = fs::remove_file(&lock_path);
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => return Err(export_running()),
            Err(e) => return Err(e.into()),
        }
    }
    Err(export_running())
}

/// Deterministic 128-bit FNV-1a hasher with length-prefixed framing so changes
/// in any board/label/card/attachment input force an exact re-render.
struct Hasher128(u128);

impl Hasher128 {
    fn new() -> Self {
        Self(0x6c62_272e_07bb_0142_62b8_2175_6295_c58d)
    }

    fn feed_bytes(&mut self, bytes: &[u8]) {
        const PRIME: u128 = 0x0000_0000_0100_0000_0000_0000_0000_013b;
        for &b in &(bytes.len() as u64).to_le_bytes() {
            self.0 ^= u128::from(b);
            self.0 = self.0.wrapping_mul(PRIME);
        }
        for &b in bytes {
            self.0 ^= u128::from(b);
            self.0 = self.0.wrapping_mul(PRIME);
        }
    }

    fn feed_str(&mut self, s: &str) {
        self.feed_bytes(s.as_bytes());
    }

    fn feed_opt_str(&mut self, s: Option<&str>) {
        match s {
            Some(v) => {
                self.feed_bytes(&[1]);
                self.feed_str(v);
            }
            None => self.feed_bytes(&[0]),
        }
    }

    fn feed_u64(&mut self, n: u64) {
        self.feed_bytes(&n.to_le_bytes());
    }

    fn finish_hex(self) -> String {
        format!("{:032x}", self.0)
    }
}

fn hash_card(
    board: &MirrorBoard,
    list_label: &str,
    card: &Card,
    is_archived: bool,
    att_filenames: &BTreeMap<String, String>,
) -> String {
    let mut h = Hasher128::new();
    h.feed_u64(u64::from(MIRROR_FORMAT_VERSION));
    h.feed_str(&board.id);
    h.feed_str(&board.title);
    h.feed_opt_str(board.color.as_deref());
    h.feed_u64(u64::from(board.archived));
    h.feed_str(list_label);
    h.feed_u64(u64::from(is_archived));

    for lbl in &board.labels {
        if card.label_ids.contains(&lbl.id) {
            h.feed_str(&lbl.id);
            h.feed_str(&lbl.name);
            h.feed_str(&lbl.color);
        }
    }

    h.feed_str(&card.id);
    h.feed_str(&card.title);
    h.feed_str(&card.description);
    h.feed_str(&card.created_at);
    h.feed_u64(u64::from(card.archived));
    h.feed_opt_str(card.archived_at.as_deref());
    h.feed_opt_str(card.due_date.as_deref());

    h.feed_u64(card.checklist.len() as u64);
    for item in &card.checklist {
        h.feed_str(&item.id);
        h.feed_str(&item.text);
        h.feed_u64(u64::from(item.done));
    }

    h.feed_u64(att_filenames.len() as u64);
    for (att_id, disk_name) in att_filenames {
        h.feed_str(att_id);
        h.feed_str(disk_name);
        if let Some(att) = card.attachments.iter().find(|a| &a.id == att_id) {
            h.feed_str(&att.filename);
            h.feed_str(&att.content_type);
            h.feed_u64(att.size);
        }
    }
    h.finish_hex()
}

fn hash_index(snapshot: &MirrorSnapshot) -> String {
    let mut h = Hasher128::new();
    h.feed_u64(u64::from(MIRROR_FORMAT_VERSION));
    for (group_idx, boards) in [
        (0u64, &snapshot.active_boards),
        (1u64, &snapshot.archived_boards),
    ] {
        h.feed_u64(group_idx);
        h.feed_u64(boards.len() as u64);
        for b in boards {
            h.feed_str(&b.id);
            h.feed_str(&b.title);
            h.feed_opt_str(b.color.as_deref());
            h.feed_u64(u64::from(b.archived));
            let label_map: BTreeMap<&str, &Label> =
                b.labels.iter().map(|l| (l.id.as_str(), l)).collect();
            h.feed_u64(b.lists.len() as u64);
            for l in &b.lists {
                h.feed_str(&l.id);
                h.feed_str(&l.title);
                h.feed_u64(l.cards.len() as u64);
                for c in &l.cards {
                    h.feed_str(&c.id);
                    h.feed_str(&c.title);
                    h.feed_str(&c.description_text);
                    h.feed_opt_str(c.due_date.as_deref());
                    h.feed_u64(c.label_ids.len() as u64);
                    feed_label_names(&mut h, &c.label_ids, &label_map);
                }
            }
            h.feed_u64(b.archived_cards.len() as u64);
            for ac in &b.archived_cards {
                h.feed_str(&ac.card.id);
                h.feed_str(&ac.card.title);
                h.feed_str(&ac.card.description_text);
                h.feed_opt_str(ac.origin_list_title.as_deref());
                feed_label_names(&mut h, &ac.card.label_ids, &label_map);
            }
        }
    }
    h.finish_hex()
}

fn feed_label_names(h: &mut Hasher128, label_ids: &[String], labels: &BTreeMap<&str, &Label>) {
    for lid in label_ids {
        h.feed_str(lid);
        if let Some(lbl) = labels.get(lid.as_str()) {
            h.feed_str(&lbl.name);
        }
    }
}

fn write_atomic_bytes(path: &Path, bytes: &[u8]) -> Result<(), AppError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    Ok(write_atomic(path, bytes)?)
}

fn write_if_changed(path: &Path, bytes: &[u8]) -> Result<bool, AppError> {
    if let Ok(existing) = fs::read(path) {
        if existing == bytes {
            return Ok(false);
        }
    }
    write_atomic_bytes(path, bytes)?;
    Ok(true)
}

fn is_safe_rel_path(rel: &str) -> bool {
    let p = Path::new(rel);
    !rel.is_empty() && !p.is_absolute() && p.components().all(|c| matches!(c, Component::Normal(_)))
}

fn remove_owned_file(mirror_dir: &Path, rel: &str, dirs_to_check: &mut BTreeSet<PathBuf>) {
    if !is_safe_rel_path(rel) {
        return;
    }
    let full = mirror_dir.join(rel);
    if fs::remove_file(&full).is_ok() {
        if let Some(parent) = full.parent() {
            dirs_to_check.insert(parent.to_path_buf());
        }
    }
}

/// Removes empty directories bottom-up strictly using `fs::remove_dir`
/// (never `remove_dir_all`) up to, but never including, `mirror_dir`.
fn cleanup_empty_dirs(mirror_dir: &Path, initial: BTreeSet<PathBuf>) {
    let mut heap: BinaryHeap<(usize, PathBuf)> = initial
        .into_iter()
        .map(|p| (p.components().count(), p))
        .collect();
    let mut seen = BTreeSet::new();
    while let Some((_, dir)) = heap.pop() {
        if dir == mirror_dir || !dir.starts_with(mirror_dir) || !seen.insert(dir.clone()) {
            continue;
        }
        if fs::remove_dir(&dir).is_ok() {
            if let Some(parent) = dir.parent() {
                if parent != mirror_dir {
                    let p = parent.to_path_buf();
                    heap.push((p.components().count(), p));
                }
            }
        }
    }
}

/// One card to mirror, with the list label its page shows.
struct CardWork<'a> {
    board: &'a MirrorBoard,
    list_label: String,
    card: &'a Card,
    is_archived: bool,
}

impl CardWork<'_> {
    fn key(&self) -> String {
        format!("{}/{}", self.board.id, self.card.id)
    }

    fn rel_dir(&self) -> String {
        format!("boards/{}/cards/{}", self.board.id, self.card.id)
    }
}

/// Every active and archived card of every board, in snapshot order.
fn card_work(snapshot: &MirrorSnapshot) -> Vec<CardWork<'_>> {
    let mut work = Vec::new();
    for board in snapshot
        .active_boards
        .iter()
        .chain(snapshot.archived_boards.iter())
    {
        for list in &board.lists {
            work.extend(list.cards.iter().map(|card| CardWork {
                board,
                list_label: list.title.clone(),
                card,
                is_archived: false,
            }));
        }
        work.extend(board.archived_cards.iter().map(|ac| CardWork {
            board,
            list_label: html::archived_list_label(ac.origin_list_title.as_deref()),
            card: &ac.card,
            is_archived: true,
        }));
    }
    work
}

/// Exports or incrementally updates the Readable Mirror in `mirror_dir`.
/// Aborts before touching `mirror_dir` if `data_dir` contains unreadable JSON
/// files or if `mirror_dir` overlaps `data_dir` / `config_dir`.
pub fn export_to_dir(data_dir: &Path, mirror_dir: &Path) -> Result<MirrorStats, AppError> {
    let _process_guard = EXPORT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mirror_canon = validate_mirror_dir(mirror_dir, data_dir, &config::config_dir())?;

    let snapshot = store::snapshot_for_mirror(data_dir)?;
    if let Some(w) = snapshot.warnings.first() {
        return Err(AppError::invalid_data(format!(
            "Mirror aborted because the data folder has unreadable files: {}: {}",
            w.path, w.message
        )));
    }

    fs::create_dir_all(&mirror_canon)?;
    let _lock_guard = acquire_lockfile(&mirror_canon)?;

    let manifest_path = mirror_canon.join(MANIFEST_FILE);
    let prev_manifest = read_manifest(&manifest_path)?;

    write_if_changed(
        &mirror_canon.join("README.md"),
        assets::README_MD.as_bytes(),
    )?;
    write_if_changed(
        &mirror_canon.join("style.css"),
        assets::STYLE_CSS.as_bytes(),
    )?;

    let work = card_work(&snapshot);
    let mut sync = CardSync {
        data_dir,
        mirror_dir: &mirror_canon,
        prev: &prev_manifest,
        stats: MirrorStats {
            boards: snapshot.active_boards.len() + snapshot.archived_boards.len(),
            cards: work.len(),
            ..Default::default()
        },
        dirs_to_check: BTreeSet::new(),
    };
    let mut next_cards = BTreeMap::new();
    for item in &work {
        next_cards.insert(item.key(), sync.card(item)?);
    }
    sync.prune_cards_except(&next_cards);
    cleanup_empty_dirs(&mirror_canon, sync.dirs_to_check);

    let index_hash = hash_index(&snapshot);
    let index_path = mirror_canon.join("index.html");
    if prev_manifest.index_hash != index_hash || !index_path.exists() {
        let index_html = html::render_index_html(&snapshot);
        write_atomic_bytes(&index_path, index_html.as_bytes())?;
    }

    let next_manifest = Manifest {
        version: MIRROR_FORMAT_VERSION,
        index_hash,
        cards: next_cards,
    };
    if prev_manifest != next_manifest || !manifest_path.exists() {
        let manifest_bytes =
            serde_json::to_vec_pretty(&next_manifest).map_err(AppError::invalid_data)?;
        write_atomic_bytes(&manifest_path, &manifest_bytes)?;
    }

    Ok(sync.stats)
}

/// The previous export's manifest; none yet is an empty one. An unreadable
/// one aborts: without it we can't tell which files we own and may prune.
fn read_manifest(path: &Path) -> Result<Manifest, AppError> {
    if !path.exists() {
        return Ok(Manifest::default());
    }
    serde_json::from_slice(&fs::read(path)?).map_err(|e| {
        AppError::invalid_data(format!(
            "Existing {MANIFEST_FILE} is unreadable ({e}); refusing to prune"
        ))
    })
}

/// Writes changed cards and attachments relative to the previous manifest,
/// collecting the directories that may have become empty.
struct CardSync<'a> {
    data_dir: &'a Path,
    mirror_dir: &'a Path,
    prev: &'a Manifest,
    stats: MirrorStats,
    dirs_to_check: BTreeSet<PathBuf>,
}

impl CardSync<'_> {
    fn card(&mut self, item: &CardWork<'_>) -> Result<ManifestCard, AppError> {
        let rel_dir = item.rel_dir();
        let card_file = format!("{rel_dir}/card.html");
        let att_filenames = paths::assign_attachment_filenames(&item.card.attachments);
        let prev_card = self.prev.cards.get(&item.key());

        let attachments = self.attachments(item, &rel_dir, &att_filenames, prev_card)?;
        if let Some(prev_card) = prev_card {
            self.remove_stale_attachments(prev_card, &attachments);
        }
        if attachments.is_empty() {
            self.dirs_to_check
                .insert(self.mirror_dir.join(format!("{rel_dir}/attachments")));
        }

        let html_hash = hash_card(
            item.board,
            &item.list_label,
            item.card,
            item.is_archived,
            &att_filenames,
        );
        let card_path = self.mirror_dir.join(&card_file);
        if prev_card.is_none_or(|pc| pc.html_hash != html_hash) || !card_path.exists() {
            let rendered = html::render_card_html(
                item.board,
                &item.list_label,
                item.card,
                item.is_archived,
                &att_filenames,
            );
            write_atomic_bytes(&card_path, rendered.as_bytes())?;
            self.stats.cards_written += 1;
        }

        Ok(ManifestCard {
            board_id: item.board.id.clone(),
            card_id: item.card.id.clone(),
            card_file,
            html_hash,
            attachments,
        })
    }

    /// Copies attachments that are new, changed or missing from the mirror.
    fn attachments(
        &mut self,
        item: &CardWork<'_>,
        rel_dir: &str,
        att_filenames: &BTreeMap<String, String>,
        prev_card: Option<&ManifestCard>,
    ) -> Result<BTreeMap<String, ManifestAttachment>, AppError> {
        let mut out = BTreeMap::new();
        for att in &item.card.attachments {
            let entry = ManifestAttachment {
                rel_path: format!("{rel_dir}/attachments/{}", att_filenames[&att.id]),
                size: att.size,
                content_type: att.content_type.clone(),
                created_at: att.created_at.clone(),
                filename: att.filename.clone(),
            };
            let dest = self.mirror_dir.join(&entry.rel_path);
            let unchanged = prev_card
                .and_then(|pc| pc.attachments.get(&att.id))
                .is_some_and(|pa| pa == &entry)
                && dest.exists();
            if !unchanged {
                store::copy_attachment_blob(
                    self.data_dir,
                    &item.board.id,
                    &item.card.id,
                    &att.id,
                    &dest,
                )?;
                self.stats.attachments_copied += 1;
            }
            out.insert(att.id.clone(), entry);
        }
        Ok(out)
    }

    /// Removes attachments deleted since, or renamed by a collision change.
    fn remove_stale_attachments(
        &mut self,
        prev_card: &ManifestCard,
        next: &BTreeMap<String, ManifestAttachment>,
    ) {
        for (att_id, prev_att) in &prev_card.attachments {
            let kept_same_path = next
                .get(att_id)
                .is_some_and(|na| na.rel_path == prev_att.rel_path);
            if !kept_same_path {
                remove_owned_file(self.mirror_dir, &prev_att.rel_path, &mut self.dirs_to_check);
            }
        }
    }

    /// Removes the files of cards no longer in the snapshot.
    fn prune_cards_except(&mut self, keep: &BTreeMap<String, ManifestCard>) {
        for (key, prev_card) in &self.prev.cards {
            if keep.contains_key(key) {
                continue;
            }
            for prev_att in prev_card.attachments.values() {
                remove_owned_file(self.mirror_dir, &prev_att.rel_path, &mut self.dirs_to_check);
            }
            remove_owned_file(
                self.mirror_dir,
                &prev_card.card_file,
                &mut self.dirs_to_check,
            );
            self.stats.cards_pruned += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fields::valid;
    use crate::models::CardPatch;
    use crate::store::{
        create_attachment, create_board, create_card, create_list, delete_board, delete_card,
        update_board, update_card,
    };
    use tempfile::TempDir;

    #[test]
    fn incremental_sync_move_archive_prune_and_preserve_untracked() {
        let root = TempDir::new().unwrap();
        let data = root.path().join("data");
        let mirror = root.path().join("mirror");
        fs::create_dir_all(&data).unwrap();

        let board = create_board(&data, &valid("Engineering")).unwrap();
        let l_todo = create_list(&data, &board.id, &valid("Todo")).unwrap();
        let l_done = create_list(&data, &board.id, &valid("Done")).unwrap();
        let c1 = create_card(&data, &l_todo.id, &valid("Task *One*")).unwrap();
        let c2 = create_card(&data, &l_todo.id, &valid("Task Two")).unwrap();
        let att1 = create_attachment(&data, &c1.id, "spec.txt", "text/plain", b"hello").unwrap();
        create_attachment(
            &data,
            &c1.id,
            "Release (1).tar.gz",
            "application/gzip",
            b"tarball",
        )
        .unwrap();

        // Unrelated user file in mirror must never be deleted.
        fs::create_dir_all(&mirror).unwrap();
        fs::write(mirror.join("personal-notes.txt"), b"keep").unwrap();

        // First export writes everything.
        let s1 = export_to_dir(&data, &mirror).unwrap();
        assert_eq!(s1.boards, 1);
        assert_eq!(s1.cards, 2);
        assert_eq!(s1.cards_written, 2);
        assert_eq!(s1.attachments_copied, 2);
        assert!(mirror.join("README.md").exists());
        assert!(mirror.join("style.css").exists());
        assert!(mirror.join("index.html").exists());
        assert!(mirror
            .join(format!("boards/{}/cards/{}/card.html", board.id, c1.id))
            .exists());
        assert!(mirror
            .join(format!(
                "boards/{}/cards/{}/attachments/spec.txt",
                board.id, c1.id
            ))
            .exists());

        // Second export with zero changes does zero card/attachment writes.
        let s2 = export_to_dir(&data, &mirror).unwrap();
        assert_eq!(s2.cards_written, 0);
        assert_eq!(s2.attachments_copied, 0);
        assert_eq!(s2.cards_pruned, 0);

        // Moving c1 to Done updates c1's card.html (list name) without re-copying attachments.
        update_card(
            &data,
            &c1.id,
            CardPatch {
                list_id: Some(&l_done.id),
                ..Default::default()
            },
        )
        .unwrap();
        let s3 = export_to_dir(&data, &mirror).unwrap();
        assert_eq!(s3.cards_written, 1);
        assert_eq!(s3.attachments_copied, 0);
        let c1_html = fs::read_to_string(
            mirror.join(format!("boards/{}/cards/{}/card.html", board.id, c1.id)),
        )
        .unwrap();
        assert!(c1_html.contains("Done"));
        let _ = att1;

        // Archiving c2 keeps it in the mirror; permanently deleting it prunes it.
        update_card(
            &data,
            &c2.id,
            CardPatch {
                archived: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
        let s4 = export_to_dir(&data, &mirror).unwrap();
        assert_eq!(s4.cards, 2);
        assert_eq!(s4.cards_pruned, 0);

        delete_card(&data, &c2.id).unwrap();
        let s5 = export_to_dir(&data, &mirror).unwrap();
        assert_eq!(s5.cards, 1);
        assert_eq!(s5.cards_pruned, 1);
        assert!(!mirror
            .join(format!("boards/{}/cards/{}", board.id, c2.id))
            .exists());

        // Corrupt JSON in data_dir aborts BEFORE pruning c1!
        let corrupt = data
            .join("boards")
            .join(&board.id)
            .join("lists")
            .join(&l_done.id)
            .join("cards")
            .join("broken.json");
        fs::write(&corrupt, b"{ bad json").unwrap();
        assert!(export_to_dir(&data, &mirror).is_err());
        assert!(mirror
            .join(format!("boards/{}/cards/{}/card.html", board.id, c1.id))
            .exists());
        fs::remove_file(&corrupt).unwrap();

        // Archiving and permanently deleting the board prunes all owned dirs but keeps personal-notes.txt.
        update_board(&data, &board.id, None, None, Some(true), None).unwrap();
        delete_board(&data, &board.id).unwrap();
        let s6 = export_to_dir(&data, &mirror).unwrap();
        assert_eq!(s6.boards, 0);
        assert_eq!(s6.cards_pruned, 1);
        assert!(!mirror.join("boards").exists());
        assert_eq!(
            fs::read_to_string(mirror.join("personal-notes.txt")).unwrap(),
            "keep"
        );
    }
}
