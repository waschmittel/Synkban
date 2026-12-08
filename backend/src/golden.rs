//! Golden-file assertions for the PDF layout, Readable Mirror and generated
//! TypeScript tests (ADR-0018). `UPDATE_GOLDEN=1 cargo test --lib` rewrites
//! the files under `tests/golden/` and `frontend/src/shared/generated/`;
//! review the diff before committing.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

pub(crate) fn dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden")
}

fn updating() -> bool {
    std::env::var_os("UPDATE_GOLDEN").is_some()
}

/// Compares `actual` with the golden file at `path`, or rewrites it.
pub(crate) fn assert_file(path: &Path, actual: &str) {
    if updating() {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, actual).unwrap();
        return;
    }
    let expected = fs::read_to_string(path)
        .unwrap_or_else(|_| panic!("missing golden {path:?}; run with UPDATE_GOLDEN=1"));
    if let Some(diff) = first_difference(&expected, actual) {
        panic!("{path:?} differs {diff}\n(UPDATE_GOLDEN=1 to accept, then review the diff)");
    }
}

/// Compares every file below `actual_root` with the golden tree `golden_root`
/// (same relative paths, no extra or missing files), or rewrites the tree.
pub(crate) fn assert_tree(golden_root: &Path, actual_root: &Path) {
    let actual = read_tree(actual_root);
    if updating() {
        let _ = fs::remove_dir_all(golden_root);
    } else {
        let expected = read_tree(golden_root);
        let missing: Vec<_> = expected
            .keys()
            .filter(|k| !actual.contains_key(*k))
            .collect();
        let extra: Vec<_> = actual
            .keys()
            .filter(|k| !expected.contains_key(*k))
            .collect();
        assert!(
            missing.is_empty() && extra.is_empty(),
            "{golden_root:?}: file set differs\n  missing: {missing:?}\n  extra:   {extra:?}\n(UPDATE_GOLDEN=1 to accept)"
        );
    }
    for (rel, content) in &actual {
        assert_file(&golden_root.join(rel), content);
    }
}

/// Text files below `root` by `/`-separated relative path.
fn read_tree(root: &Path) -> BTreeMap<String, String> {
    fn walk(root: &Path, dir: &Path, out: &mut BTreeMap<String, String>) {
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(root, &path, out);
            } else {
                let rel = path.strip_prefix(root).unwrap();
                let key = rel
                    .components()
                    .map(|c| c.as_os_str().to_string_lossy())
                    .collect::<Vec<_>>()
                    .join("/");
                out.insert(key, fs::read_to_string(&path).unwrap());
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(root, root, &mut out);
    out
}

/// Where `actual` first departs from `expected`: line, column and both lines
/// around that point (long lines are clipped to a window).
fn first_difference(expected: &str, actual: &str) -> Option<String> {
    if expected == actual {
        return None;
    }
    let (e, a): (Vec<&str>, Vec<&str>) =
        (expected.split('\n').collect(), actual.split('\n').collect());
    let i = e
        .iter()
        .zip(&a)
        .position(|(x, y)| x != y)
        .unwrap_or(e.len().min(a.len()));
    let (el, al) = (e.get(i).copied(), a.get(i).copied());
    let col = match (el, al) {
        (Some(x), Some(y)) => x
            .chars()
            .zip(y.chars())
            .position(|(p, q)| p != q)
            .unwrap_or(x.chars().count().min(y.chars().count())),
        _ => 0,
    };
    let clip = |l: Option<&str>| {
        l.map_or("<eof>".to_string(), |l| {
            let start = col.saturating_sub(40);
            let s: String = l.chars().skip(start).take(100).collect();
            format!("{}{s:?}", if start > 0 { "…" } else { "" })
        })
    };
    Some(format!(
        "at line {}, column {} ({} vs {} lines):\n  expected: {}\n  actual:   {}",
        i + 1,
        col + 1,
        e.len(),
        a.len(),
        clip(el),
        clip(al)
    ))
}

mod tests {
    use super::first_difference;

    #[test]
    fn reports_first_differing_line_and_column() {
        assert_eq!(first_difference("a\nb\n", "a\nb\n"), None);
        let d = first_difference("a\nbcd\n", "a\nbxd\n").unwrap();
        assert!(d.starts_with("at line 2, column 2 (3 vs 3 lines)"), "{d}");
        assert!(d.contains("expected: \"bcd\"") && d.contains("actual:   \"bxd\""));
        let eof = first_difference("a\n", "a").unwrap();
        assert!(eof.contains("line 2") && eof.contains("<eof>"), "{eof}");
    }
}
