//! Health check of the data tree behind `GET /api/warnings` (ADR-0040): one
//! walk over everything under the data dir that reports, per entry,
//! what the app can't use — unreadable JSON, data it doesn't show, sync
//! conflict copies, strays — plus the garbage plan (`gc::plan`) as
//! `leftover`. Noise (`names::is_noise`) is skipped silently. Young entries
//! may be mid-write or mid-sync, so `hidden`/`unexpected` (like leftovers)
//! wait out `gc::GRACE`; conflicts and unreadable files are reported at once.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use crate::models::{Warning, WarningKind};
use crate::store::boards::BoardFile;
use crate::store::cards::read_card;
use crate::store::gc::{self, older_than_grace, past_grace};
use crate::store::io::{is_dir_live, is_gone, read_dir_live, read_json, rel_path, unreadable};
use crate::store::names::{
    conflict_original, icloud_placeholder, is_entity_id, is_noise, is_own_temp, json_file_id,
};

const UNEXPECTED: &str = "Not part of Synkban's data layout, so it is ignored. \
                          Move it out of the data folder or delete it.";

/// Every warning for the data tree, sorted by kind, then path.
pub fn collect_warnings(data_dir: &Path) -> Vec<Warning> {
    let mut scan = Scan {
        data_dir,
        out: Vec::new(),
        cards: BTreeMap::new(),
    };
    scan.root();
    scan.duplicates();
    let mut out = scan.out;
    if let Ok(plan) = gc::plan(data_dir) {
        let leftovers: Vec<Warning> = plan
            .iter()
            .map(|g| Warning {
                kind: WarningKind::Leftover,
                path: display_path(data_dir, &g.path, g.is_dir),
                message: g.reason.message().into(),
            })
            .collect();
        // Whatever cleanup deletes is reported once, as the leftover.
        out.retain(|w| {
            !leftovers
                .iter()
                .any(|l| w.path == l.path || (l.path.ends_with('/') && w.path.starts_with(&l.path)))
        });
        out.extend(leftovers);
    }
    out.sort_by(|a, b| (a.kind, &a.path).cmp(&(b.kind, &b.path)));
    out.dedup();
    out
}

fn display_path(data_dir: &Path, path: &Path, is_dir: bool) -> String {
    let rel = rel_path(data_dir, path);
    if is_dir {
        format!("{rel}/")
    } else {
        rel
    }
}

fn conflict_message(original: &str) -> String {
    format!(
        "Sync conflict copy of {original}; it is not shown. \
         Compare the two, keep what you need in the original, then delete the copy."
    )
}

/// OneDrive's `{stem}-{HOSTNAME}{ext}` copy of one of `siblings`.
fn suffixed_copy_of<'a>(name: &str, siblings: &[&'a str]) -> Option<&'a str> {
    siblings.iter().copied().find(|s| {
        let (stem, ext) = s
            .rsplit_once('.')
            .map_or((*s, ""), |(st, _)| (st, &s[st.len()..]));
        name.strip_prefix(stem)
            .and_then(|rest| rest.strip_prefix('-'))
            .and_then(|rest| rest.strip_suffix(ext))
            .is_some_and(|host| !host.is_empty() && !host.contains('.'))
    })
}

/// Newest mtime of the non-noise files below `dir`; `None` without any.
fn newest_file_mtime(dir: &Path) -> Option<SystemTime> {
    let mut newest = None;
    for entry in read_dir_live(dir).unwrap_or_default() {
        if is_noise(&entry.file_name().to_string_lossy()) {
            continue;
        }
        let t = if is_dir_live(&entry).unwrap_or(false) {
            newest_file_mtime(&entry.path())
        } else {
            entry.metadata().and_then(|m| m.modified()).ok()
        };
        newest = newest.max(t);
    }
    newest
}

/// Old enough not to be an in-flight write or sync. A dir counts by its
/// files: one without any is harmless and never reported.
fn settled(path: &Path, is_dir: bool) -> bool {
    if is_dir {
        newest_file_mtime(path).is_some_and(past_grace)
    } else {
        older_than_grace(path)
    }
}

struct Entry {
    name: String,
    path: PathBuf,
    is_dir: bool,
}

struct Scan<'a> {
    data_dir: &'a Path,
    out: Vec<Warning>,
    /// Card id → settled card files holding it (paths for display).
    cards: BTreeMap<String, Vec<String>>,
}

impl Scan<'_> {
    fn push(&mut self, kind: WarningKind, path: &Path, is_dir: bool, message: String) {
        self.out.push(Warning {
            kind,
            path: display_path(self.data_dir, path, is_dir),
            message,
        });
    }

    /// Entries of `dir`; a missing dir is empty, an unlistable one reported.
    fn entries(&mut self, dir: &Path) -> Vec<Entry> {
        match read_dir_live(dir) {
            Ok(entries) => entries
                .into_iter()
                .map(|e| Entry {
                    name: e.file_name().to_string_lossy().into_owned(),
                    path: e.path(),
                    is_dir: is_dir_live(&e).unwrap_or(false),
                })
                .collect(),
            Err(e) => {
                self.push(
                    WarningKind::Unreadable,
                    dir,
                    true,
                    format!(
                        "Could not list this folder ({e}), so its contents are not shown. \
                         Check its permissions."
                    ),
                );
                Vec::new()
            }
        }
    }

    /// Anything not expected at its level: noise and our own temp files
    /// (the garbage plan's) are skipped, iCloud placeholders (hidden) and
    /// conflict copies reported at once,
    /// the rest once settled. `siblings` are the names expected beside it.
    fn other(&mut self, e: &Entry, siblings: &[&str]) {
        if is_noise(&e.name) || (!e.is_dir && is_own_temp(&e.name)) {
            return;
        }
        if let Some(original) = icloud_placeholder(&e.name).filter(|_| !e.is_dir) {
            let message = format!(
                "iCloud offloaded {original} to save space, so it is not shown. \
                 Download it (Finder: right-click → Download Now) or turn off \
                 Optimize Mac Storage."
            );
            self.push(WarningKind::Hidden, &e.path, false, message);
        } else if let Some(original) = conflict_original(&e.name) {
            self.push(
                WarningKind::Conflict,
                &e.path,
                e.is_dir,
                conflict_message(&original),
            );
        } else if settled(&e.path, e.is_dir) {
            match suffixed_copy_of(&e.name, siblings) {
                Some(original) => {
                    let message = conflict_message(original);
                    self.push(WarningKind::Conflict, &e.path, e.is_dir, message);
                }
                None => self.push(
                    WarningKind::Unexpected,
                    &e.path,
                    e.is_dir,
                    UNEXPECTED.into(),
                ),
            }
        }
    }

    fn root(&mut self) {
        for e in self.entries(self.data_dir) {
            if e.is_dir && e.name == "boards" {
                self.boards(&e.path);
            } else {
                self.other(&e, &["boards"]);
            }
        }
    }

    fn boards(&mut self, dir: &Path) {
        for e in self.entries(dir) {
            if e.is_dir && is_entity_id(&e.name) {
                self.board(&e.path, &e.name);
            } else {
                self.other(&e, &[]);
            }
        }
    }

    /// A board or list dir without its marker file: hidden once it holds
    /// settled files (an empty one is harmless; a fresh one may be mid-create).
    fn unmarked(&mut self, dir: &Path, message: &str) {
        if settled(dir, true) {
            self.push(WarningKind::Hidden, dir, true, message.into());
        }
    }

    /// A record whose `id` isn't the name it's stored under: a suffixed copy
    /// (OneDrive's `{id}-HOST`) is a conflict, anything else hidden.
    fn id_mismatch(&mut self, path: &Path, what: &str, held: &str, named: &str) {
        if named.len() > held.len() && named.starts_with(held) {
            self.push(
                WarningKind::Conflict,
                path,
                false,
                format!(
                    "Copy of {what} {held} (likely a sync conflict); it is not shown. \
                     Compare it with the original, keep what you need, then delete the copy."
                ),
            );
        } else if settled(path, false) {
            let fix = match what {
                "card" => format!("rename the file to {held}.json"),
                _ => format!("rename its folder to {held}"),
            };
            self.push(
                WarningKind::Hidden,
                path,
                false,
                format!(
                    "Holds {what} {held} but is stored as {named}, so it is not shown. \
                     If {what} {held} is missing, {fix}; otherwise delete it."
                ),
            );
        }
    }

    fn board(&mut self, dir: &Path, id: &str) {
        let marker = dir.join("board.json");
        if !marker.exists() {
            return self.unmarked(
                dir,
                "Board folder without board.json, so its lists and cards are not shown. \
                 Restore board.json from a backup or your sync source, or delete the folder.",
            );
        }
        match read_json::<BoardFile>(&marker) {
            Ok(bf) if bf.id != id => self.id_mismatch(&marker, "board", &bf.id, id),
            Ok(_) => {}
            Err(e) if is_gone(&e) => return,
            Err(e) => self
                .out
                .push(unreadable(self.data_dir, &marker, "board", &e)),
        }
        for e in self.entries(dir) {
            match (e.name.as_str(), e.is_dir) {
                ("board.json", false) => {}
                ("lists", true) => self.lists(&e.path),
                ("archived_cards", true) => self.card_dir(&e.path),
                ("attachments", true) => self.attachments(&e.path),
                _ => self.other(
                    &e,
                    &["board.json", "lists", "archived_cards", "attachments"],
                ),
            }
        }
    }

    fn lists(&mut self, dir: &Path) {
        for e in self.entries(dir) {
            if e.is_dir && is_entity_id(&e.name) {
                self.list(&e.path, &e.name);
            } else {
                self.other(&e, &[]);
            }
        }
    }

    fn list(&mut self, dir: &Path, id: &str) {
        let marker = dir.join("list.json");
        if !marker.exists() {
            return self.unmarked(
                dir,
                "List folder without list.json, so its cards are not shown. Restore list.json \
                 from a backup or your sync source, or move the cards into another list.",
            );
        }
        match read_json::<crate::models::List>(&marker) {
            Ok(list) if list.id != id => self.id_mismatch(&marker, "list", &list.id, id),
            Ok(_) => {}
            Err(e) if is_gone(&e) => return,
            Err(e) => self
                .out
                .push(unreadable(self.data_dir, &marker, "list", &e)),
        }
        for e in self.entries(dir) {
            match (e.name.as_str(), e.is_dir) {
                ("list.json", false) => {}
                ("cards", true) => self.card_dir(&e.path),
                _ => self.other(&e, &["list.json", "cards"]),
            }
        }
    }

    /// A list's `cards/` or a board's `archived_cards/`.
    fn card_dir(&mut self, dir: &Path) {
        for e in self.entries(dir) {
            let Some(id) = json_file_id(&e.name).filter(|_| !e.is_dir) else {
                self.not_a_card(&e);
                continue;
            };
            match read_card(&e.path) {
                Ok(card) if card.id == id => {
                    if older_than_grace(&e.path) {
                        let rel = rel_path(self.data_dir, &e.path);
                        self.cards.entry(card.id).or_default().push(rel);
                    }
                }
                Ok(card) => self.id_mismatch(&e.path, "card", &card.id, id),
                Err(err) if is_gone(&err) => {}
                Err(err) => self
                    .out
                    .push(unreadable(self.data_dir, &e.path, "card", &err)),
            }
        }
    }

    /// `X.JSON` reads as a card on case-insensitive file systems only:
    /// say how to fix it rather than just "unexpected".
    fn not_a_card(&mut self, e: &Entry) {
        let lower_ext = e.name.len() > 5
            && e.name.is_char_boundary(e.name.len() - 5)
            && e.name[e.name.len() - 5..].eq_ignore_ascii_case(".json");
        let fixed = format!("{}.json", &e.name[..e.name.len().saturating_sub(5)]);
        if !e.is_dir && lower_ext && json_file_id(&fixed).is_some() && settled(&e.path, false) {
            self.push(
                WarningKind::Unexpected,
                &e.path,
                false,
                format!(
                    "Card files must end in lowercase .json, so this one is not shown. \
                     Rename it to {fixed}."
                ),
            );
        } else {
            self.other(e, &[]);
        }
    }

    fn attachments(&mut self, dir: &Path) {
        for e in self.entries(dir) {
            if e.is_dir && is_entity_id(&e.name) {
                self.attachment_dir(&e.path);
            } else {
                self.other(&e, &[]);
            }
        }
    }

    /// `{att}` binaries, `{att}_thumb` thumbnails and `{att}.json` sidecars.
    /// Incomplete trios are the garbage plan's.
    fn attachment_dir(&mut self, dir: &Path) {
        for e in self.entries(dir) {
            if e.is_dir {
                self.other(&e, &[]);
            } else if json_file_id(&e.name).is_some() {
                match read_json::<crate::models::Attachment>(&e.path) {
                    Ok(_) => {}
                    Err(err) if is_gone(&err) => {}
                    Err(err) => {
                        let w = unreadable(self.data_dir, &e.path, "attachment", &err);
                        self.out.push(w);
                    }
                }
            } else if !(is_entity_id(&e.name)
                || e.name.strip_suffix("_thumb").is_some_and(is_entity_id))
            {
                self.other(&e, &[]);
            }
        }
    }

    /// The same card id stored in more than one place: edits go to whichever
    /// the card index finds first.
    fn duplicates(&mut self) {
        let dups: Vec<(String, Vec<String>)> = self
            .cards
            .iter()
            .filter(|(_, paths)| paths.len() > 1)
            .map(|(id, paths)| (id.clone(), paths.clone()))
            .collect();
        for (id, mut paths) in dups {
            paths.sort();
            let others = paths[1..].join(", ");
            self.out.push(Warning {
                kind: WarningKind::Hidden,
                path: paths[0].clone(),
                message: format!(
                    "Card {id} is also stored at {others}; only one copy is edited. \
                     Keep the right one and delete the others."
                ),
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fields::valid;
    use crate::store::attachments::create_attachment;
    use crate::store::boards::create_board;
    use crate::store::cards::create_card;
    use crate::store::io::drain_file_ops;
    use crate::store::lists::create_list;
    use crate::store::paths::*;
    use std::fs::{self, File};
    use std::time::Duration;
    use tempfile::TempDir;
    use WarningKind::*;

    const ID: &str = "0b7e6c5a-1d2f-4a3b-9c8d-7e6f5a4b3c2d";

    struct Tree {
        d: TempDir,
        b: String,
        l: String,
        c: String,
    }

    impl Tree {
        fn new() -> Self {
            let d = TempDir::new().unwrap();
            drain_file_ops(d.path());
            let b = create_board(d.path(), &valid("B")).unwrap().id;
            let l = create_list(d.path(), &b, &valid("L")).unwrap().id;
            let c = create_card(d.path(), &l, &valid("C")).unwrap().id;
            create_attachment(d.path(), &c, "a.txt", "text/plain", b"hi").unwrap();
            Self { d, b, l, c }
        }
        fn data(&self) -> &Path {
            self.d.path()
        }
        fn board(&self) -> PathBuf {
            board_dir(self.data(), &self.b)
        }
        fn cards(&self) -> PathBuf {
            cards_dir(self.data(), &self.b, &self.l)
        }
        fn card_json(&self) -> Vec<u8> {
            fs::read(self.cards().join(format!("{}.json", self.c))).unwrap()
        }
        /// Writes `bytes` at `path`, backdated past the grace unless `young`.
        fn plant(&self, path: &Path, bytes: &[u8], young: bool) {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, bytes).unwrap();
            if !young {
                age(path);
            }
        }
        fn warnings(&self) -> Vec<(WarningKind, String)> {
            collect_warnings(self.data())
                .into_iter()
                .map(|w| (w.kind, w.path))
                .collect()
        }
        fn rel(&self, path: &Path) -> String {
            rel_path(self.data(), path)
        }
    }

    fn age(path: &Path) {
        let old = SystemTime::now() - gc::GRACE - Duration::from_secs(60);
        File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(old)
            .unwrap();
    }

    /// Ages every file below `dir`.
    fn age_tree(dir: &Path) {
        for e in fs::read_dir(dir).unwrap().flatten() {
            if e.file_type().unwrap().is_dir() {
                age_tree(&e.path());
            } else {
                age(&e.path());
            }
        }
    }

    #[test]
    fn healthy_tree_with_noise_has_no_warnings() {
        let t = Tree::new();
        age_tree(t.data());
        assert_eq!(t.warnings(), []);
        for dir in [
            t.data().to_path_buf(),
            boards_dir(t.data()),
            t.board(),
            t.cards(),
            attachment_dir(t.data(), &t.b, &t.c),
        ] {
            for noise in [
                ".DS_Store",
                "._board.json",
                "Thumbs.db",
                "desktop.ini",
                "Icon\r",
            ] {
                t.plant(&dir.join(noise), b"x", false);
            }
        }
        t.plant(&t.data().join(".stfolder/marker"), b"", false);
        t.plant(&t.data().join(".stversions/boards/x.json"), b"", false);
        t.plant(&t.data().join(".git/HEAD"), b"", false);
        t.plant(&t.data().join(".gitignore"), b"", false);
        t.plant(&t.board().join(".syncthing.board.json.tmp"), b"", false);
        t.plant(&t.board().join("~syncthing~board.json.tmp"), b"", false);
        t.plant(&t.board().join(".dropbox.attr"), b"", false);
        t.plant(&t.board().join(".~lock.board.json#"), b"", false);
        t.plant(&t.board().join(".nextcloudsync.log"), b"", false);
        t.plant(&t.data().join(".sync_abc.db"), b"", false);
        // Empty dirs are harmless.
        fs::create_dir_all(boards_dir(t.data()).join("empty-board/lists")).unwrap();
        fs::create_dir_all(lists_dir(t.data(), &t.b).join("empty-list/cards")).unwrap();
        fs::create_dir_all(t.board().join("empty stray dir")).unwrap();
        assert_eq!(t.warnings(), []);
    }

    #[test]
    fn conflict_copies_are_reported_anywhere_with_their_original() {
        let t = Tree::new();
        let att = attachment_dir(t.data(), &t.b, &t.c);
        let copies = [
            t.cards().join(format!(
                "{}.sync-conflict-20260101-120000-ABCDEFG.json",
                t.c
            )),
            t.cards()
                .join(format!("{} (conflicted copy 2026-01-01).json", t.c)),
            t.cards()
                .join(format!("{}_conflict-20260101-120000.json", t.c)),
            t.cards().join(format!("{} (1).json", t.c)),
            t.board()
                .join("board (Daniel's conflicted copy 2026-01-01).json"),
            t.board().join("board-DESKTOP1.json"), // OneDrive, next to board.json
            lists_dir(t.data(), &t.b).join(&t.l).join("list 2.json"),
            archived_cards_dir(t.data(), &t.b).join(format!("{ID} copy.json")),
            att.join(format!("{ID} (Case Conflict).json")),
            t.data().join("boards (1)/x"),
        ];
        for p in &copies {
            t.plant(p, &t.card_json(), false);
        }
        // Young conflicts are reported at once (only the OneDrive one, which
        // is recognised by its sibling, waits like a stray).
        let young = t
            .cards()
            .join("x.sync-conflict-20260101-120000-ABCDEFG.json");
        t.plant(&young, b"{}", true);

        let warnings = collect_warnings(t.data());
        let mut expected: Vec<String> = copies.iter().map(|p| t.rel(p)).collect();
        expected[9] = "boards (1)/".into();
        expected.push(t.rel(&young));
        expected.sort();
        let got: Vec<_> = warnings.iter().map(|w| w.path.clone()).collect();
        assert_eq!(got, expected);
        assert!(warnings.iter().all(|w| w.kind == Conflict));
        let syncthing = &warnings
            .iter()
            .find(|w| w.path.contains(".sync-conflict-") && w.path.contains(&t.c))
            .unwrap()
            .message;
        assert!(syncthing.starts_with(&format!("Sync conflict copy of {}.json;", t.c)));
        let onedrive = warnings
            .iter()
            .find(|w| w.path.ends_with("board-DESKTOP1.json"));
        assert!(onedrive.unwrap().message.contains("copy of board.json"));
    }

    #[test]
    fn hidden_data_is_reported_once_settled() {
        let t = Tree::new();
        // A list folder without list.json that still has cards.
        let unmarked_list = lists_dir(t.data(), &t.b).join("lost-list");
        t.plant(
            &unmarked_list.join(format!("cards/{ID}.json")),
            &t.card_json(),
            true,
        );
        // A board folder without board.json that still has content.
        let unmarked_board = boards_dir(t.data()).join("lost-board");
        t.plant(&unmarked_board.join("lists/l/list.json"), b"{}", true);
        // A card file holding another card.
        let misnamed = t.cards().join("other-card.json");
        t.plant(&misnamed, &t.card_json(), true);
        assert_eq!(t.warnings(), [], "young: may be mid-sync");

        age_tree(t.data());
        let w = collect_warnings(t.data());
        let got: Vec<_> = w.iter().map(|w| (w.kind, w.path.clone())).collect();
        let mut expected = vec![
            (Hidden, format!("{}/", t.rel(&unmarked_list))),
            (Hidden, format!("{}/", t.rel(&unmarked_board))),
            (Hidden, t.rel(&misnamed)),
        ];
        expected.sort();
        assert_eq!(got, expected);
        let msg = |p: &str| w.iter().find(|w| w.path == p).unwrap().message.clone();
        assert!(msg(&expected
            .iter()
            .find(|e| e.1.contains("lost-list"))
            .unwrap()
            .1)
        .contains("without list.json"));
        assert!(msg(&t.rel(&misnamed)).contains(&format!("rename the file to {}.json", t.c)));
    }

    #[test]
    fn id_suffixed_card_copy_is_a_conflict() {
        let t = Tree::new();
        let copy = t.cards().join(format!("{}-DESKTOP1.json", t.c));
        t.plant(&copy, &t.card_json(), true);
        let w = collect_warnings(t.data());
        assert_eq!(w.len(), 1);
        assert_eq!((w[0].kind, w[0].path.clone()), (Conflict, t.rel(&copy)));
        assert!(w[0].message.contains(&format!("Copy of card {}", t.c)));
    }

    #[test]
    fn board_and_list_files_holding_another_id_are_hidden() {
        let t = Tree::new();
        let board_json = fs::read(t.board().join("board.json")).unwrap();
        let other_board = boards_dir(t.data()).join("other-board");
        t.plant(&other_board.join("board.json"), &board_json, false);
        let list_json = fs::read(list_json(t.data(), &t.b, &t.l)).unwrap();
        let other_list = lists_dir(t.data(), &t.b).join("other-list");
        t.plant(&other_list.join("list.json"), &list_json, false);
        let mut expected = vec![
            (Hidden, t.rel(&other_board.join("board.json"))),
            (Hidden, t.rel(&other_list.join("list.json"))),
        ];
        expected.sort();
        assert_eq!(t.warnings(), expected);
    }

    #[test]
    fn same_card_in_two_places_is_reported_once() {
        let t = Tree::new();
        let l2 = create_list(t.data(), &t.b, &valid("L2")).unwrap().id;
        let b2 = create_board(t.data(), &valid("B2")).unwrap().id;
        let dups = [
            cards_dir(t.data(), &t.b, &l2).join(format!("{}.json", t.c)),
            archived_cards_dir(t.data(), &t.b).join(format!("{}.json", t.c)),
            archived_cards_dir(t.data(), &b2).join(format!("{}.json", t.c)),
        ];
        // A fresh second copy is a move or list delete in progress.
        t.plant(&dups[0], &t.card_json(), true);
        age(&t.cards().join(format!("{}.json", t.c)));
        assert_eq!(t.warnings(), []);

        for p in &dups {
            t.plant(p, &t.card_json(), false);
        }
        let w = collect_warnings(t.data());
        assert_eq!(w.len(), 1, "{w:?}");
        assert_eq!(w[0].kind, Hidden);
        let mut all: Vec<String> = dups.iter().map(|p| t.rel(p)).collect();
        all.push(t.rel(&t.cards().join(format!("{}.json", t.c))));
        all.sort();
        assert_eq!(w[0].path, all[0]);
        for other in &all[1..] {
            assert!(w[0].message.contains(other.as_str()), "{}", w[0].message);
        }
    }

    #[test]
    fn strays_are_unexpected_once_settled() {
        let t = Tree::new();
        let strays = [
            t.data().join("notes.txt"),
            boards_dir(t.data()).join("loose.json"),
            t.board().join("readme.md"),
            t.cards().join("draft.txt"),
            t.cards().join("a b.json"),
            attachment_dir(t.data(), &t.b, &t.c).join("photo.jpg"),
            t.board().join("attachments/loose-file"),
        ];
        for p in &strays {
            t.plant(p, b"x", true);
        }
        let dir = attachment_dir(t.data(), &t.b, &t.c).join("nested");
        t.plant(&dir.join("x"), b"x", true);
        assert_eq!(t.warnings(), []);
        age_tree(t.data());
        let mut expected: Vec<_> = strays.iter().map(|p| (Unexpected, t.rel(p))).collect();
        expected.push((Unexpected, format!("{}/", t.rel(&dir))));
        expected.sort();
        assert_eq!(t.warnings(), expected);
    }

    #[test]
    fn dotfiles_are_noise_but_icloud_placeholders_are_hidden() {
        let t = Tree::new();
        for p in [
            t.board().join(".board.json.Ab12Cd"), // rsync partial transfer
            t.data().join(".vscode/settings.json"),
            t.cards().join(".card.swp"),
            t.data().join(".anything"),
        ] {
            t.plant(&p, b"x", true);
        }
        age_tree(t.data());
        assert_eq!(t.warnings(), []);

        let placeholder = t.cards().join(format!(".{}.json.icloud", t.c));
        fs::rename(t.cards().join(format!("{}.json", t.c)), &placeholder).unwrap();
        let got = collect_warnings(t.data());
        assert_eq!(got.len(), 1, "{got:?}");
        assert_eq!(
            (got[0].kind, got[0].path.as_str()),
            (Hidden, t.rel(&placeholder).as_str())
        );
        assert!(
            got[0]
                .message
                .starts_with(&format!("iCloud offloaded {}.json", t.c)),
            "{}",
            got[0].message
        );
    }

    #[test]
    fn uppercase_json_card_names_say_how_to_fix_them() {
        let t = Tree::new();
        let upper = t.cards().join(format!("{ID}.JSON"));
        t.plant(&upper, &t.card_json(), false);
        let w = collect_warnings(t.data());
        assert_eq!(w.len(), 1);
        assert_eq!(w[0].kind, Unexpected);
        assert!(w[0].message.contains(&format!("Rename it to {ID}.json")));
    }

    #[test]
    fn unreadable_files_are_reported_with_relative_paths() {
        let t = Tree::new();
        let card = t.cards().join(format!("{ID}.json"));
        t.plant(&card, b"{ nope", true);
        let sidecar = attachment_dir(t.data(), &t.b, &t.c).join(format!("{ID}.json"));
        t.plant(&sidecar, b"x", true);
        t.plant(&sidecar.with_extension(""), b"bin", true);
        fs::write(list_json(t.data(), &t.b, &t.l), b"[").unwrap();
        let w = collect_warnings(t.data());
        let got: Vec<_> = w.iter().map(|w| (w.kind, w.path.clone())).collect();
        let mut expected = vec![
            (Unreadable, t.rel(&card)),
            (Unreadable, t.rel(&sidecar)),
            (Unreadable, t.rel(&list_json(t.data(), &t.b, &t.l))),
        ];
        expected.sort();
        assert_eq!(got, expected);
        assert!(w.iter().all(|w| !w.path.contains('\\')));
        assert!(w[0].message.contains("Restore it from a backup"));
        // Re-running does not accumulate duplicates across calls.
        assert_eq!(collect_warnings(t.data()), w);
    }

    #[test]
    fn leftovers_come_from_the_garbage_plan_and_win_over_other_kinds() {
        let t = Tree::new();
        let gone = attachment_dir(t.data(), &t.b, "deleted-card");
        t.plant(&gone.join(format!("{ID}.json")), b"corrupt", false);
        t.plant(&gone.join("not ours.txt"), b"x", false);
        let tmp = t.board().join(format!(".board.json.{ID}.tmp"));
        t.plant(&tmp, b"x", false);
        let young_tmp = t.cards().join(format!(".x.json.{ID}.tmp"));
        t.plant(&young_tmp, b"x", true);
        // A sidecar without its binary that is also corrupt: reported once.
        let broken = attachment_dir(t.data(), &t.b, &t.c).join(format!("{ID}.json"));
        t.plant(&broken, b"{", false);

        let w = collect_warnings(t.data());
        let got: Vec<_> = w.iter().map(|w| (w.kind, w.path.clone())).collect();
        let mut expected = vec![
            (Leftover, t.rel(&gone.join(format!("{ID}.json")))),
            (Leftover, t.rel(&tmp)),
            (Leftover, t.rel(&broken)),
        ];
        expected.sort();
        expected.push((Unexpected, t.rel(&gone.join("not ours.txt"))));
        assert_eq!(got, expected);
        assert!(w
            .iter()
            .any(|w| w.message.contains("interrupted save. Clean up deletes it.")));

        assert_eq!(crate::store::gc::cleanup(t.data()).unwrap(), 3);
        assert_eq!(
            t.warnings(),
            [(Unexpected, t.rel(&gone.join("not ours.txt")))]
        );
        assert!(young_tmp.exists());
    }

    #[test]
    fn whole_deleted_card_dir_is_one_leftover() {
        let t = Tree::new();
        let gone = attachment_dir(t.data(), &t.b, "deleted-card");
        t.plant(&gone.join(ID), b"x", false);
        t.plant(&gone.join(format!("{ID}.json")), b"broken", false);
        t.plant(&gone.join(format!(".{ID}.{ID}.tmp")), b"x", false);
        let w = collect_warnings(t.data());
        assert_eq!(w.len(), 1, "{w:?}");
        assert_eq!(
            (w[0].kind, w[0].path.clone()),
            (Leftover, format!("{}/", t.rel(&gone)))
        );
        assert!(w[0]
            .message
            .starts_with("Attachments of a card that no longer exists."));
    }

    #[test]
    fn sorted_by_kind_then_path() {
        let t = Tree::new();
        t.plant(&t.data().join("zz.txt"), b"x", false);
        t.plant(&t.cards().join("b (1).json"), b"x", false);
        t.plant(&t.cards().join("a (1).json"), b"x", false);
        t.plant(&t.cards().join(format!("{ID}.json")), b"{", false);
        let kinds: Vec<_> = t.warnings().into_iter().map(|(k, _)| k).collect();
        assert_eq!(kinds, [Unreadable, Conflict, Conflict, Unexpected]);
    }

    #[cfg(unix)]
    #[test]
    fn unlistable_dir_is_reported() {
        use std::os::unix::fs::PermissionsExt;
        let t = Tree::new();
        let cards = t.cards();
        fs::set_permissions(&cards, fs::Permissions::from_mode(0o000)).unwrap();
        let listable = fs::read_dir(&cards).is_ok(); // root ignores permissions
        let w = collect_warnings(t.data());
        fs::set_permissions(&cards, fs::Permissions::from_mode(0o755)).unwrap();
        if !listable {
            assert!(w
                .iter()
                .any(|w| w.kind == Unreadable && w.path == format!("{}/", t.rel(&cards))));
        }
    }
}
