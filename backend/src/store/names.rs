//! Pure classification of directory-entry names in the data tree (no I/O).
//! Shared by the walkers (what counts as a card/board/list/sidecar), the
//! garbage plan (`gc.rs`) and the health scan (`health.rs`), ADR-0040.
//! Matching is ASCII case-insensitive where file systems or tools vary
//! (macOS/Windows are case-insensitive); our own names are matched exactly.

use crate::store::paths::check_id;

/// `{id}.json` with a valid, non-conflict id: a card file, or an attachment
/// sidecar. The single definition used by `walk::card_paths` and
/// `attachments::load_attachments`.
pub(crate) fn json_file_id(name: &str) -> Option<&str> {
    let stem = name.strip_suffix(".json")?;
    is_entity_id(stem).then_some(stem)
}

/// A valid id that isn't a sync-conflict name (ownCloud's
/// `{id}_conflict-YYYYMMDD-HHMMSS` would pass `check_id`).
pub(crate) fn is_entity_id(name: &str) -> bool {
    check_id(name).is_ok() && conflict_original(name).is_none()
}

/// Our own interrupted-write temp file: `.{name}.{uuid}.tmp` (`io::tmp_sibling`).
pub(crate) fn is_own_temp(name: &str) -> bool {
    let Some(rest) = name.strip_prefix('.') else {
        return false;
    };
    let Some(rest) = strip_suffix_ci(rest, ".tmp") else {
        return false;
    };
    let Some((target, uuid)) = rest.rsplit_once('.') else {
        return false;
    };
    !target.is_empty() && is_uuid(uuid)
}

fn is_uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

/// The original name of an iCloud placeholder (`.X.json.icloud`): iCloud
/// offloaded `X.json` to save space, so its data isn't on this device.
pub(crate) fn icloud_placeholder(name: &str) -> Option<&str> {
    name.strip_prefix('.')?
        .strip_suffix(".icloud")
        .filter(|original| !original.is_empty())
}

/// OS, sync-tool and VCS metadata: never data, never warned about, not
/// descended into. Every dotfile is, since no Synkban id starts with a dot —
/// except our own temp files (leftovers) and iCloud placeholders (offloaded
/// data). The rest are the dotless names OSes and sync tools leave behind.
pub(crate) fn is_noise(name: &str) -> bool {
    if name.starts_with('.') {
        return !is_own_temp(name) && icloud_placeholder(name).is_none();
    }
    const EXACT: &[&str] = &[
        "icon\r",
        "thumbs.db",
        "ehthumbs.db",
        "ehthumbs_vista.db",
        "desktop.ini",
        "$recycle.bin",
    ];
    let lower = name.to_ascii_lowercase();
    EXACT.contains(&lower.as_str())
        || lower.starts_with("~syncthing~") // Syncthing temp (Windows)
        || lower.ends_with(".!sync") // Resilio partial download
}

/// The original name when `name` is a sync-conflict or duplicate copy:
/// Syncthing `x.sync-conflict-20260101-120000-ABCDEFG.json`, Dropbox /
/// Nextcloud / Seafile / Box `x (… conflicted copy …).json`, ownCloud
/// `x_conflict-20260101-120000.json`, Google Drive / Windows `x (1).json`,
/// iCloud `x 2.json`, Finder `x copy.json`, Explorer `x - Copy.json`.
/// OneDrive's `x-HOSTNAME.json` is only recognisable next to the original
/// (`health.rs`).
pub(crate) fn conflict_original(name: &str) -> Option<String> {
    let lower = name.to_ascii_lowercase();
    // Syncthing: the marker runs up to the extension.
    if let Some(i) = lower.find(".sync-conflict-") {
        let rest = &name[i + 1..];
        let ext = rest.find('.').map_or("", |j| &rest[j..]);
        return non_empty(format!("{}{ext}", &name[..i]));
    }
    // Parenthesised "conflict" anywhere (Dropbox, Nextcloud, Seafile, Box).
    let mut from = 0;
    while let Some(open) = lower[from..].find(" (").map(|i| i + from) {
        let Some(close) = lower[open..].find(')').map(|i| i + open) else {
            break;
        };
        let inner = &lower[open + 2..close];
        if inner.contains("conflict") || inner.contains("konflikt") {
            return non_empty(format!("{}{}", &name[..open], &name[close + 1..]));
        }
        from = close;
    }
    let (stem, ext) = split_ext(name);
    let stem_lower = stem.to_ascii_lowercase();
    // ownCloud: `_conflict-YYYYMMDD-HHMMSS`.
    if let Some(i) = stem_lower.rfind("_conflict-") {
        let tail = &stem_lower.as_bytes()[i + "_conflict-".len()..];
        let stamp = tail.len() >= 15
            && tail[..8].iter().all(u8::is_ascii_digit)
            && tail[8] == b'-'
            && tail[9..15].iter().all(u8::is_ascii_digit);
        if stamp {
            return non_empty(format!("{}{}{ext}", &stem[..i], &stem[i + 25..]));
        }
    }
    numbered_copy(stem).and_then(|base| non_empty(format!("{base}{ext}")))
}

/// `x (1)`, `x 2`, `x copy`, `x copy 2`, `x - Copy`, `x - Copy (2)` → `x`.
fn numbered_copy(stem: &str) -> Option<&str> {
    let lower = stem.to_ascii_lowercase();
    let strip_number = |s: &str| -> Option<usize> {
        // ` (N)` or ` N` at the end, N = 1..=3 digits.
        let b = s.as_bytes();
        let paren = b.last() == Some(&b')');
        let end = if paren { b.len() - 1 } else { b.len() };
        let digits = b[..end]
            .iter()
            .rev()
            .take_while(|c| c.is_ascii_digit())
            .count();
        if !(1..=3).contains(&digits) {
            return None;
        }
        let start = end - digits;
        let prefix = if paren { " (" } else { " " };
        s[..start].ends_with(prefix).then(|| start - prefix.len())
    };
    let base_len = strip_number(&lower).unwrap_or(lower.len());
    let base = &lower[..base_len];
    let len = [" - copy", " copy"]
        .iter()
        .find_map(|m| base.strip_suffix(m).map(str::len))
        .or_else(|| (base_len < lower.len()).then_some(base_len))?;
    (len > 0).then(|| &stem[..len])
}

/// `("x", ".json")` for `x.json`; no extension when the part after the last
/// dot contains a space (a numbered copy of an extension-less name) or the
/// name is a dotfile.
fn split_ext(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(i) if i > 0 && !name[i..].contains(' ') => (&name[..i], &name[i..]),
        _ => (name, ""),
    }
}

fn strip_suffix_ci<'a>(s: &'a str, suffix: &str) -> Option<&'a str> {
    let cut = s.len().checked_sub(suffix.len())?;
    (s.is_char_boundary(cut) && s[cut..].eq_ignore_ascii_case(suffix)).then(|| &s[..cut])
}

fn non_empty(s: String) -> Option<String> {
    (!s.is_empty() && !s.starts_with('.')).then_some(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0b7e6c5a-1d2f-4a3b-9c8d-7e6f5a4b3c2d";

    #[test]
    fn json_file_id_accepts_only_valid_lowercase_json_stems() {
        assert_eq!(json_file_id(&format!("{ID}.json")), Some(ID));
        assert_eq!(json_file_id("card_1-x.json"), Some("card_1-x"));
        for bad in [
            format!("{ID}.JSON"),
            format!("{ID}.Json"),
            format!("{ID}.json.bak"),
            format!("{ID}.txt"),
            ID.to_string(),
            ".json".into(),
            "a b.json".into(),
            "a.b.json".into(),
            "ünï.json".into(),
            format!("{}.json", "x".repeat(65)),
            format!("{ID}.sync-conflict-20260101-120000-ABCDEFG.json"),
            format!("{ID} (conflicted copy 2026-01-01).json"),
            format!("{ID}_conflict-20260101-120000.json"),
            format!("{ID} (1).json"),
            format!(".{ID}.json.{ID}.tmp"),
        ] {
            assert_eq!(json_file_id(&bad), None, "{bad}");
        }
        assert!(json_file_id(&format!("{}.json", "x".repeat(64))).is_some());
    }

    #[test]
    fn own_temp_files_match_tmp_sibling_names() {
        use crate::store::io::tmp_sibling;
        for target in ["board.json", "list.json", &format!("{ID}.json"), ID] {
            let tmp = tmp_sibling(std::path::Path::new(target));
            let name = tmp.file_name().unwrap().to_str().unwrap();
            assert!(is_own_temp(name), "{name}");
        }
        assert!(is_own_temp(&format!(
            ".board.json.{}.TMP",
            ID.to_uppercase()
        )));
        for bad in [
            format!("board.json.{ID}.tmp"),           // not hidden
            format!("..{ID}.tmp"),                    // no target name
            ".board.json.1234.tmp".into(),            // not a uuid
            format!(".board.json.{ID}.temp"),         // wrong suffix
            format!(".board.json.{ID}"),              // no suffix
            format!(".board.json.{}x.tmp", &ID[1..]), // non-hex
            ".syncthing.board.json.tmp".into(),
            "~syncthing~board.json.tmp".into(),
        ] {
            assert!(!is_own_temp(&bad), "{bad}");
        }
    }

    #[test]
    fn noise_covers_os_sync_and_vcs_metadata_in_any_case() {
        for name in [
            ".DS_Store",
            ".ds_store",
            "._board.json",
            "._",
            "Thumbs.db",
            "THUMBS.DB",
            "desktop.ini",
            "Desktop.ini",
            "Icon\r",
            ".Spotlight-V100",
            ".stfolder",
            ".stignore",
            ".stversions",
            ".syncthing.board.json.tmp",
            "~syncthing~board.json.tmp",
            ".dropbox",
            ".dropbox.attr",
            ".dropbox.cache",
            ".sync",
            "abc.json.!sync",
            ".git",
            ".gitignore",
            ".gitattributes",
            ".nextcloudsync.log",
            ".owncloudsync.log",
            ".sync_1a2b3c.db",
            ".sync_1a2b3c.db-wal",
            "._sync_1a2b3c.db",
            ".csync_journal.db",
            ".~lock.board.json#",
            ".tmp.drivedownload",
            ".Trash-1000",
            "$RECYCLE.BIN",
            // Any other dotfile too: no Synkban name starts with a dot.
            ".stash",
            ".synkban",
            ".vscode",
            ".board.json.swp",
            ".",
        ] {
            assert!(is_noise(name), "{name:?}");
        }
        for name in [
            "board.json",
            "lists",
            ID,
            &format!("{ID}.json"),
            &format!(".board.json.{ID}.tmp"),
            "Icon",
            "notes.txt",
            "git",
            "sync",
            "Thumbs.db.bak",
            // Ours to report: a leftover and offloaded data.
            &format!(".{ID}.json.{ID}.tmp"),
            &format!(".{ID}.json.icloud"),
            ".board.json.icloud",
        ] {
            assert!(!is_noise(name), "{name:?}");
        }
    }

    #[test]
    fn icloud_placeholders_name_their_original() {
        assert_eq!(
            icloud_placeholder(&format!(".{ID}.json.icloud")),
            Some(&*format!("{ID}.json"))
        );
        assert_eq!(icloud_placeholder(".board.json.icloud"), Some("board.json"));
        assert_eq!(icloud_placeholder(&format!(".{ID}.icloud")), Some(ID));
        for name in [
            ".icloud",
            "board.json.icloud",
            ".board.json",
            ".board.json.iCloud.bak",
        ] {
            assert_eq!(icloud_placeholder(name), None, "{name:?}");
        }
    }

    #[test]
    fn conflict_styles_name_their_original() {
        let cases = [
            // Syncthing
            (
                format!("{ID}.sync-conflict-20260101-120000-ABCDEFG.json"),
                format!("{ID}.json"),
            ),
            (
                "board.sync-conflict-20260101-120000-ABCDEFG.json".into(),
                "board.json".into(),
            ),
            (
                "lists.sync-conflict-20260101-120000-ABCDEFG".into(),
                "lists".into(),
            ),
            (
                "board.SYNC-CONFLICT-20260101-120000-ABCDEFG.json".into(),
                "board.json".into(),
            ),
            // Dropbox / Nextcloud / Seafile / Box
            (
                format!("{ID} (conflicted copy 2026-01-01).json"),
                format!("{ID}.json"),
            ),
            (
                "board (Daniel's conflicted copy 2026-01-01).json".into(),
                "board.json".into(),
            ),
            (
                "board (conflicted copy 2026-01-01 120000).json".into(),
                "board.json".into(),
            ),
            ("board (Case Conflict).json".into(), "board.json".into()),
            (
                "board (Selective Sync Conflict).json".into(),
                "board.json".into(),
            ),
            (
                "board (SFConflict me@x.org 2026-01-01-12-00-00).json".into(),
                "board.json".into(),
            ),
            (
                "board (Konfliktkopie 2026-01-01).json".into(),
                "board.json".into(),
            ),
            (
                "attachments (conflicted copy 2026-01-01)".into(),
                "attachments".into(),
            ),
            // ownCloud
            (
                "board_conflict-20260101-120000.json".into(),
                "board.json".into(),
            ),
            (
                format!("{ID}_conflict-20260101-120000.json"),
                format!("{ID}.json"),
            ),
            (format!("{ID}_conflict-20260101-120000"), ID.to_string()),
            // Google Drive / Windows / iCloud / Finder / Explorer
            (format!("{ID} (1).json"), format!("{ID}.json")),
            ("board (12).json".into(), "board.json".into()),
            ("board 2.json".into(), "board.json".into()),
            (format!("{ID} 2"), ID.to_string()),
            ("lists (1)".into(), "lists".into()),
            ("board copy.json".into(), "board.json".into()),
            ("board copy 3.json".into(), "board.json".into()),
            ("board - Copy.json".into(), "board.json".into()),
            ("board - Copy (2).json".into(), "board.json".into()),
            (format!("{ID}_thumb (1)"), format!("{ID}_thumb")),
        ];
        for (name, original) in cases {
            assert_eq!(conflict_original(&name), Some(original), "{name}");
        }
    }

    #[test]
    fn plain_names_are_not_conflicts() {
        for name in [
            "board.json",
            "list.json",
            "lists",
            "cards",
            "archived_cards",
            "attachments",
            ID,
            &format!("{ID}.json"),
            &format!("{ID}_thumb"),
            &format!(".board.json.{ID}.tmp"),
            "board (draft).json",
            "board_conflict.json",
            "board_conflict-2026-0101.json",
            "board (1234).json",
            "board2.json",
            "(1).json",
            " (1)",
            "copy.json",
            ".sync-conflict-20260101-120000-ABCDEFG.json",
            "notes (unclosed.json",
        ] {
            assert_eq!(conflict_original(name), None, "{name}");
        }
    }

    #[test]
    fn entity_ids_exclude_conflict_names() {
        assert!(is_entity_id(ID));
        assert!(!is_entity_id(&format!("{ID}_conflict-20260101-120000")));
        assert!(!is_entity_id("a b"));
        assert!(!is_entity_id(""));
    }
}
