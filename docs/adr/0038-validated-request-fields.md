# Request fields are parsed into validated types

Every request field with a rule is a newtype in `backend/src/fields.rs`, built only through `TryFrom` and deserialized through it: `BoardTitle`, `ListTitle`, `CardTitle`, `LabelName` (more than whitespace, kept as typed), `HexColor` (`#RRGGBB`, either case, kept as typed), `DueDate` and `Today` (`YYYY-MM-DD`, a real calendar day, digits only), `Position` (finite `f64`), `Checklist` (unique non-blank item ids, non-blank text), `DataDir` and `MirrorDir` (more than whitespace, trimmed). The request DTOs in `models.rs` and `BoardsQuery` use them, and the store functions take them, so a value that reaches the store is valid by construction.

## Why

The rules lived in `store/paths.rs` (`check_non_empty`, `check_hex_color`, `check_due_date`, `check_position`) and were called by the store, with copies in handlers (`due_date` in `handlers/cards.rs`, `data_dir`/`mirror_dir` in `handlers/settings.rs`) that existed only to decide which 400 won when several fields were wrong, or to answer before a lookup. Parsing at extraction makes that ordering a property of the parser, removes both layers, and lets the types document the rules.

## Rules

- **One rule, one place.** A field's rule and its user-facing message (`"card title must not be empty"`, `"color must be in #RRGGBB format"`, …) are the type's `TryFrom`. Titles get one type per entity so the message names it. Don't re-check a field type in a handler or store function; take the type instead.
- **Requests only.** Persisted and response models (`Board`, `List`, `Card`, `Label`, `ChecklistItem`, `CardContent`, `BoardFile`, `synkban.toml`) keep plain `String`/`f64`/`Vec`. Old or hand-edited files with odd values must keep loading (ADR-0001); the types only gate what new requests can write.
- **Errors are the rule's words.** `AppError::from_json_payload` (the `JsonConfig` handler) answers a data error (a broken rule, unknown variant, wrong type, missing field) with serde's bare message, without actix's `Json deserialize error: ` and serde's ` at line … column …`; malformed JSON keeps both. `QueryConfig` does the same for query strings (`?today=`, `?filename=`), which also makes them `{"error": …}` instead of actix's plain-text 400.
- **Precedence is body order, rules before lookups.** serde stops at the first broken field in the JSON as sent; any broken field is a 400 even when the target id doesn't exist (404 only for valid bodies). Checks needing data stay in the store and run after parsing: `check_id` (path safety, ADR-0001), the description schema (ADR-0015), "label name or color must be provided", restore-needs-`list_id`.
- **TypeScript is unchanged.** Each type implements `ts_rs::TS` as its inner type (`string`, `number`, `Array<ChecklistItem>`), so `shared/generated/api.ts` stays plain (ADR-0037).
- Tests build values with `fields::valid("…")` (unit) or `TryFrom` (integration); per-type edge cases are unit tests in `fields.rs`, messages per endpoint in `tests/integration.rs`.

## Considered and rejected

- **Keep validators, call them once in handlers:** still two places to forget, and the store would trust any `&str` from internal callers.
- **One `Title` type with a generic message ("title must not be empty"):** loses the entity in the message that users and tests see; a marker-generic `Title<Board>` would read worse than four small named types.
- **`serde_path_to_error` for field-prefixed generic messages:** a new dependency and new wording for every existing error.
- **Validated types in persisted models:** one bad value would make a whole board or card unreadable.
- **A `Description` type running the schema at parse time:** the schema check is a single store call already, and its messages and cost belong with the image-reference pruning that needs the card (ADR-0020).
- **Per-field `#[ts(as = "…")]` overrides:** one per DTO field instead of one impl per type.
