//! File-op tracking, JSON read/write, timestamp, mtime walk, empty-dir cleanup.

use std::cell::RefCell;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use crate::errors::AppError;
use crate::models::{Warning, WarningKind};
use crate::store::paths::boards_dir;

thread_local! {
    static FILE_OPS: RefCell<Vec<(&'static str, PathBuf)>> = const { RefCell::new(Vec::new()) };
    static WARNINGS: RefCell<Vec<Warning>> = const { RefCell::new(Vec::new()) };
}

pub(crate) fn track(op: &'static str, path: &Path) {
    FILE_OPS.with(|ops| ops.borrow_mut().push((op, path.to_path_buf())));
}

/// Drain the unreadable-file warnings walkers recorded on this thread
/// (`warn_skip`). The Readable Mirror aborts on them; `GET /api/warnings`
/// runs its own scan (`health.rs`).
pub(crate) fn drain_warnings() -> Vec<Warning> {
    WARNINGS.with(|w| w.borrow_mut().drain(..).collect())
}

/// `path` relative to the data dir, `/`-separated on every OS.
pub(crate) fn rel_path(data_dir: &Path, path: &Path) -> String {
    let rel = path.strip_prefix(data_dir).unwrap_or(path);
    rel.components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

/// The warning for a JSON file that doesn't parse. Skipped entities stay on
/// disk; only the UI hides them until the file is repaired.
pub(crate) fn unreadable(data_dir: &Path, path: &Path, what: &str, err: &AppError) -> Warning {
    let err = match err {
        AppError::Io(e) => e.to_string(),
        other => other.to_string(),
    };
    Warning {
        kind: WarningKind::Unreadable,
        path: rel_path(data_dir, path),
        message: format!(
            "Could not read this {what} file ({err}), so the {what} is not shown. \
             Restore it from a backup or your sync source, or delete it to discard the {what}."
        ),
    }
}

/// Record that a walker skipped an unreadable file (`unreadable`). Shared by
/// every walker/scan that tolerates a single unreadable file instead of
/// failing the whole operation. Deduplicated: the list lives per worker
/// thread and is only drained by the mirror.
pub(crate) fn warn_skip(data_dir: &Path, path: &Path, what: &str, err: &AppError) {
    let w = unreadable(data_dir, path, what, err);
    WARNINGS.with(|ws| {
        let mut ws = ws.borrow_mut();
        if !ws.contains(&w) {
            ws.push(w);
        }
    });
}

pub fn drain_file_ops(data_dir: &Path) -> Vec<String> {
    FILE_OPS.with(|ops| {
        ops.borrow_mut()
            .drain(..)
            .map(|(op, path)| {
                let rel = path.strip_prefix(data_dir).unwrap_or(&path);
                format!("  {} {}", op, rel.display())
            })
            .collect()
    })
}

/// Runs a mutating store op, drains the file-op log, and prints a single
/// `[HH:MM:SS] <label>` line followed by indented file operations. The audit
/// trail format lives here, not in handlers.
pub fn audit_op<T>(
    data_dir: &Path,
    op: impl FnOnce(&Path) -> Result<T, AppError>,
    describe: impl FnOnce(&T) -> String,
) -> Result<T, AppError> {
    let result = op(data_dir)?;
    let ops = drain_file_ops(data_dir);
    let label = describe(&result);
    if ops.is_empty() {
        println!("[{}] {}", crate::log_timestamp(), label);
    } else {
        println!("[{}] {}\n{}", crate::log_timestamp(), label, ops.join("\n"));
    }
    Ok(result)
}

pub(crate) fn remove_dir_if_empty(dir: &Path) {
    if let Ok(mut entries) = fs::read_dir(dir) {
        if entries.next().is_none() {
            track("deleted empty dir", dir);
            let _ = fs::remove_dir(dir);
        }
    }
}

/// A file or directory deleted by a concurrent request while we walked to it.
pub(crate) fn is_gone(err: &AppError) -> bool {
    matches!(err, AppError::Io(e) if e.kind() == std::io::ErrorKind::NotFound)
}

/// `fs::read_dir` for readers racing concurrent deletes: a missing `dir` is
/// empty and entries removed mid-listing are skipped, so a scan never fails
/// (500) just because another request deleted something it was about to visit.
pub(crate) fn read_dir_live(dir: &Path) -> Result<Vec<fs::DirEntry>, AppError> {
    let gone = |e: &std::io::Error| e.kind() == std::io::ErrorKind::NotFound;
    let iter = match fs::read_dir(dir) {
        Ok(iter) => iter,
        Err(e) if gone(&e) => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
    };
    let mut out = Vec::new();
    for entry in iter {
        match entry {
            Ok(entry) => out.push(entry),
            Err(e) if gone(&e) => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(out)
}

/// `entry.file_type()?.is_dir()`, with a vanished entry counting as "not a dir".
pub(crate) fn is_dir_live(entry: &fs::DirEntry) -> Result<bool, AppError> {
    match entry.file_type() {
        Ok(t) => Ok(t.is_dir()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}

pub(crate) fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T, AppError> {
    let data = fs::read_to_string(path)?;
    serde_json::from_str(&data).map_err(AppError::invalid_data)
}

/// Unique hidden sibling of `path` to write into before renaming over it.
pub(crate) fn tmp_sibling(path: &Path) -> PathBuf {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("file");
    path.with_file_name(format!(".{name}.{}.tmp", uuid::Uuid::new_v4()))
}

/// Writes via a temp file and rename: readers and concurrent writers never
/// see a torn file (two interleaved `fs::write`s left trailing garbage).
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = tmp_sibling(path);
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, path).inspect_err(|_| {
        let _ = fs::remove_file(&tmp);
    })
}

pub(crate) fn write_json<T: serde::Serialize>(path: &Path, value: &T) -> Result<(), AppError> {
    let data = serde_json::to_string_pretty(value).map_err(AppError::invalid_data)?;
    track("wrote", path);
    Ok(write_atomic(path, data.as_bytes())?)
}

static CARD_WRITES: Mutex<()> = Mutex::new(());

/// Serialises read-modify-write of cards (updates, attachment changes with
/// their history entry): parallel uploads to one card must not drop each
/// other's changes.
pub(crate) fn card_write_lock() -> MutexGuard<'static, ()> {
    CARD_WRITES.lock().unwrap_or_else(|e| e.into_inner())
}

pub(crate) fn now_timestamp() -> String {
    let d = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap();
    let secs = d.as_secs();
    let days = secs / 86400;
    let time_secs = secs % 86400;
    let hours = time_secs / 3600;
    let minutes = (time_secs % 3600) / 60;
    let seconds = time_secs % 60;

    let mut y = 1970i64;
    let mut remaining = days as i64;
    loop {
        let days_in_year = if is_leap(y) { 366 } else { 365 };
        if remaining < days_in_year {
            break;
        }
        remaining -= days_in_year;
        y += 1;
    }
    let month_days = if is_leap(y) {
        [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    } else {
        [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    };
    let mut m = 0;
    for md in &month_days {
        if remaining < *md {
            break;
        }
        remaining -= md;
        m += 1;
    }
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}",
        y,
        m + 1,
        remaining + 1,
        hours,
        minutes,
        seconds
    )
}

/// Archives (stamping the time unless already archived) or restores.
pub(crate) fn set_archived(archived: &mut bool, archived_at: &mut Option<String>, value: bool) {
    if !value {
        *archived_at = None;
    } else if !*archived {
        *archived_at = Some(now_timestamp());
    }
    *archived = value;
}

pub(crate) fn is_leap(y: i64) -> bool {
    (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
}

pub fn get_latest_mtime(data_dir: &Path) -> Result<u64, AppError> {
    let dir = boards_dir(data_dir);
    let mut latest = 0u64;
    walk_mtime(&dir, &mut latest)?;
    Ok(latest)
}

/// Per-board mtime map: `board_id → max(mtime of any file under that board's dir)`.
/// Lets clients refetch only the board they're looking at when other boards change.
/// Total work is the same as `get_latest_mtime` — just bucketed by board.
pub fn get_per_board_mtimes(
    data_dir: &Path,
) -> Result<std::collections::HashMap<String, u64>, AppError> {
    let mut out = std::collections::HashMap::new();
    for entry in read_dir_live(&boards_dir(data_dir))? {
        if !is_dir_live(&entry)? {
            continue;
        }
        let board_id = entry.file_name().to_string_lossy().to_string();
        // The board dir's own mtime counts too.
        let mut latest = mtime_millis(&entry).unwrap_or(0);
        walk_mtime(&entry.path(), &mut latest)?;
        out.insert(board_id, latest);
    }
    Ok(out)
}

fn mtime_millis(entry: &fs::DirEntry) -> Option<u64> {
    let modified = entry.metadata().and_then(|m| m.modified()).ok()?;
    Some(
        modified
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64,
    )
}

fn walk_mtime(dir: &Path, latest: &mut u64) -> Result<(), AppError> {
    for entry in read_dir_live(dir)? {
        if let Some(millis) = mtime_millis(&entry) {
            *latest = (*latest).max(millis);
        }
        if is_dir_live(&entry)? {
            walk_mtime(&entry.path(), latest)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fields::valid;
    use crate::store::boards::create_board;
    use tempfile::TempDir;

    fn tmp() -> TempDir {
        let d = TempDir::new().unwrap();
        drain_file_ops(d.path());
        d
    }

    #[test]
    fn get_latest_mtime_empty() {
        let d = tmp();
        assert_eq!(get_latest_mtime(d.path()).unwrap(), 0);
    }

    #[test]
    fn get_latest_mtime_after_writes() {
        let d = tmp();
        assert_eq!(get_latest_mtime(d.path()).unwrap(), 0);
        create_board(d.path(), &valid("Board")).unwrap();
        assert!(get_latest_mtime(d.path()).unwrap() > 0);
    }

    #[test]
    fn drain_file_ops_basic() {
        let d = tmp();
        create_board(d.path(), &valid("Board")).unwrap();
        let ops = drain_file_ops(d.path());
        assert!(!ops.is_empty());
        assert!(ops.iter().any(|o| o.contains("wrote")));
        // second drain should be empty
        assert!(drain_file_ops(d.path()).is_empty());
    }

    #[test]
    fn now_timestamp_format() {
        let ts = now_timestamp();
        assert_eq!(ts.len(), 19);
        assert_eq!(&ts[4..5], "-");
        assert_eq!(&ts[7..8], "-");
        assert_eq!(&ts[10..11], " ");
        assert_eq!(&ts[13..14], ":");
        assert_eq!(&ts[16..17], ":");
    }

    #[test]
    fn set_archived_stamps_once_and_clears_on_restore() {
        let (mut archived, mut at) = (false, None);
        set_archived(&mut archived, &mut at, true);
        assert!(archived && at.is_some());
        at = Some("2000-01-01 00:00:00".into());
        set_archived(&mut archived, &mut at, true);
        assert_eq!(
            at.as_deref(),
            Some("2000-01-01 00:00:00"),
            "re-archiving keeps the stamp"
        );
        set_archived(&mut archived, &mut at, false);
        assert!(!archived && at.is_none());
    }

    #[test]
    fn write_atomic_replaces_without_leaving_temp_files() {
        let d = tmp();
        let path = d.path().join("f.json");
        write_atomic(&path, b"one").unwrap();
        write_atomic(&path, b"two").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"two");
        assert_eq!(fs::read_dir(d.path()).unwrap().count(), 1);
        assert!(tmp_sibling(&path)
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with(".f.json."));
    }

    #[test]
    fn is_leap_year_cases() {
        assert!(is_leap(2000));
        assert!(!is_leap(1900));
        assert!(is_leap(2024));
        assert!(!is_leap(2023));
    }
}
