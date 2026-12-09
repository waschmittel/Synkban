//! TypeScript types for the API DTOs in `models.rs`, generated with `ts-rs`
//! into `frontend/src/shared/generated/api.ts` (ADR-0037). The test fails
//! when the committed file is stale; `UPDATE_GOLDEN=1 cargo test --lib
//! ts_bindings` rewrites it.

use crate::models::*;
use std::path::Path;
use ts_rs::{Config, TS};

const HEADER: &str = "// Generated from backend/src/models.rs by ts-rs. Do not edit.
// Regenerate: cd backend && UPDATE_GOLDEN=1 cargo test --lib ts_bindings (ADR-0037).
";

/// The generated file and the names it declares: `docs` + `export type …;`
/// for each type, in the given order.
macro_rules! bindings {
    ($cfg:expr; $($t:ty),+ $(,)?) => {{
        let (mut out, mut names) = (String::from(HEADER), Vec::new());
        $(
            out.push('\n');
            out.push_str(&<$t as TS>::docs().unwrap_or_default());
            out.push_str("export ");
            out.push_str(&<$t as TS>::decl($cfg));
            out.push('\n');
            names.push(<$t as TS>::ident($cfg));
        )+
        // ts-rs leaves a space before inline field docs.
        let out = out.lines().map(|l| l.trim_end().to_owned() + "\n").collect();
        (out, names)
    }};
}

fn generate() -> (String, Vec<String>) {
    // JSON numbers, not `bigint`: `serde_json` writes u64 mtimes as plain numbers.
    let cfg = Config::new().with_large_int("number");
    bindings!(&cfg;
        Label, ChecklistItem, Attachment, BoardMode, Board, BoardStats, List,
        CardContent, HistoryEntry, CardHistory, Card, BoardDetail, ListWithCards,
        ChangeCheck, WarningKind, Warning, WarningList, CleanupResult, MirrorStatus, StartupView, Theme, MirrorSchedule,
        SettingsResponse,
        CreateBoard, UpdateBoard, ReorderBoards, CreateList, UpdateList, CreateCard,
        UpdateCard, CreateLabel, UpdateLabel, ReorderLabels, CopyAttachment,
        UpdateSettings,
    )
}

#[test]
fn generated_typescript_is_up_to_date() {
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../frontend/src/shared/generated/api.ts");
    crate::golden::assert_file(&path, &generate().0);
}

/// Deriving `TS` is the one switch: every such type in `models.rs` is
/// exported, so a new DTO can't be left out of `generate()`.
#[test]
fn every_ts_type_in_models_is_exported() {
    let src = include_str!("models.rs");
    let mut derived: Vec<String> = src
        .split("derive(ts_rs::TS)")
        .skip(1)
        .map(|rest| {
            let decl = rest
                .split_once("pub struct ")
                .into_iter()
                .chain(rest.split_once("pub enum "))
                .min_by_key(|(before, _)| before.len())
                .expect("TS derive without a type");
            decl.1
                .split(|c: char| !c.is_alphanumeric() && c != '_')
                .next()
                .unwrap()
                .to_owned()
        })
        .collect();
    let mut exported = generate().1;
    derived.sort();
    exported.sort();
    assert_eq!(derived, exported);
}
