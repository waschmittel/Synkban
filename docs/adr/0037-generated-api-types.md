# API types are generated from the Rust DTOs

The TypeScript for every API request and response type is generated from `backend/src/models.rs` with [`ts-rs`](https://crates.io/crates/ts-rs) into the committed `frontend/src/shared/generated/api.ts`. `frontend/src/shared/types.ts` re-exports it (aliases `Settings` = `SettingsResponse`, `UpdateSettingsPayload` = `UpdateSettings`) and keeps only shapes the backend doesn't define (`Draft`, `DraftContent`: stored as opaque JSON, ADR-0024). `shared/api.ts` types its bodies with the generated request DTOs.

## Why

`types.ts` was a hand-kept mirror of `models.rs` and had drifted: `createList`/`updateList` claimed to return `ListWithCards` (the server sends `List`, without `cards`), `MirrorStatus` fields were typed `null`able though the server omits them, and the settings unions (`theme`, `startup_view`, `mirror_schedule`) existed only in TypeScript while Rust took any string and checked it by hand. The serde types are what goes over the wire, so they are the source; drift is now a failing test.

## Rules

- **Generation is test-only.** `ts-rs` is a dev-dependency; DTOs carry `#[cfg_attr(test, derive(ts_rs::TS))]`, so release binaries don't include it. `src/ts_bindings.rs` lists the exported types and renders them into one file (no imports between generated files); `generated_typescript_is_up_to_date` compares it byte for byte through `golden::assert_file` (ADR-0018). After an intended change: `cd backend && UPDATE_GOLDEN=1 cargo test --lib ts_bindings`, review the diff, then `npx tsc --noEmit`. `every_ts_type_in_models_is_exported` fails if a type derives `TS` but isn't listed.
- **The serde attributes drive the shape.** `u64`/`usize` → `number` (`with_large_int("number")`: `serde_json` writes plain numbers, mtimes fit in 2^53); `Option` fields skipped when `None` → `field?: T` via `ts(optional_fields)`; always-present `Option`s → `T | null`; double-Option patch fields (`deserialize_with = "deserialize_double_option"`) → `field?: T | null`; `#[serde(default)]` non-`Option` request fields → `ts(as = "Option<_>")`; `history` → `ts(skip)` (never in responses). `deserialize_with` is the only attribute ts-rs can't read, hence the `no-serde-warnings` feature: a new unsupported attribute needs a `ts(...)` override checked against the JSON (integration test).
- **Closed string sets are Rust enums** (`BoardMode`, `StartupView`, `Theme`, `MirrorSchedule`, `rename_all = "lowercase"`), so serde rejects unknown values (400) and TypeScript gets the union. `synkban.toml` reads an unknown value as unset (`config::lenient`), keeping the rest of a hand-edited file.
- **Validated field types** (`fields.rs`, ADR-0038) implement `TS` as their inner type, so a `CardTitle` field is plain `string`; no per-field override.
- Frontend-only types stay in `types.ts`, never in `generated/`. Don't edit the generated file; `.gitattributes` keeps it `-text`.

## Considered and rejected

- **`typeshare`:** a separate CLI to install and pin outside Cargo, and a freshness check would have to run it in CI; ts-rs runs inside `cargo test`.
- **OpenAPI (`utoipa`) + a TS generator:** describes routes too, but needs a Node generator step and a second schema to keep stable, and the handlers aren't annotated; too much machinery for one first-party client.
- **`specta`:** similar to ts-rs, but its current major (2.0) is still a release candidate.
- **`#[ts(export)]` per-type files:** one file per DTO plus generated imports, written whenever any test run happens; one golden-checked file keeps `types.ts` a one-line re-export and fits the single `UPDATE_GOLDEN` mechanism.
- **Keeping the settings strings with `ts(type = "…")` overrides:** the allowed values would live in three places again (handler check, annotation, frontend).
