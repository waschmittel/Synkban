//! Golden Readable Mirror trees (ADR-0018, ADR-0035): a fixed-id corpus is
//! written straight into a data dir, exported, and every output file compared
//! with `tests/golden/mirror/<scenario>/`. Regenerate after an intended output
//! change with `UPDATE_GOLDEN=1 cargo test --lib mirror`; review the diff.

use std::fs;
use std::path::Path;

use serde_json::{json, Value};
use tempfile::TempDir;

use super::export_to_dir;
use crate::doc::fnv1a_32_hex;
use crate::golden;

fn write_json(data: &Path, rel: &str, v: &Value) {
    let path = data.join(rel);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, serde_json::to_vec_pretty(v).unwrap()).unwrap();
}

/// `base` with the keys of `extra` set.
fn with(mut base: Value, extra: Value) -> Value {
    for (k, v) in extra.as_object().unwrap() {
        base[k] = v.clone();
    }
    base
}

fn board(data: &Path, id: &str, title: &str, position: f64, created: &str, extra: Value) {
    let v = json!({"id": id, "title": title, "created_at": created, "position": position, "labels": []});
    write_json(data, &format!("boards/{id}/board.json"), &with(v, extra));
}

fn list(
    data: &Path,
    b: &str,
    id: &str,
    title: &str,
    position: f64,
    created: &str,
    collapsed: bool,
) {
    let v = json!({"id": id, "board_id": b, "title": title, "position": position,
        "created_at": created, "collapsed": collapsed});
    write_json(data, &format!("boards/{b}/lists/{id}/list.json"), &v);
}

/// A card in `list`, or an orphan in `archived_cards/` when `list` is `None`.
fn card(data: &Path, b: &str, list: Option<&str>, id: &str, title: &str, desc: &str, extra: Value) {
    let v = json!({"id": id, "list_id": list.unwrap_or("list-gone"), "title": title,
        "description": desc, "position": 1.0, "created_at": "2026-01-02 10:00:00"});
    let rel = match list {
        Some(l) => format!("boards/{b}/lists/{l}/cards/{id}.json"),
        None => format!("boards/{b}/archived_cards/{id}.json"),
    };
    write_json(data, &rel, &with(v, extra));
}

fn attachment(data: &Path, b: &str, c: &str, id: &str, filename: &str, ctype: &str, created: &str) {
    let blob = format!("blob {id}\n");
    let dir = format!("boards/{b}/attachments/{c}");
    let meta = json!({"id": id, "filename": filename, "size": blob.len(),
        "content_type": ctype, "created_at": created});
    write_json(data, &format!("{dir}/{id}.json"), &meta);
    fs::write(data.join(format!("{dir}/{id}")), blob).unwrap();
}

// ProseMirror builders.

fn t(s: &str) -> Value {
    json!({"type": "text", "text": s})
}

fn tm(s: &str, marks: Value) -> Value {
    json!({"type": "text", "text": s, "marks": marks})
}

fn p(content: Vec<Value>) -> Value {
    json!({"type": "paragraph", "content": content})
}

fn pt(s: &str) -> Value {
    p(vec![t(s)])
}

fn node(ty: &str, attrs: Value, content: Vec<Value>) -> Value {
    json!({"type": ty, "attrs": attrs, "content": content})
}

fn li(content: Vec<Value>) -> Value {
    json!({"type": "list_item", "content": content})
}

fn link(href: &str, title: Value) -> Value {
    json!({"type": "link", "attrs": {"href": href, "title": title}})
}

fn hl(color: &str) -> Value {
    json!({"type": "highlight", "attrs": {"color": color}})
}

fn cell(ty: &str, attrs: Value, content: Vec<Value>) -> Value {
    node(ty, attrs, content)
}

fn td(s: &str) -> Value {
    cell("table_cell", json!({}), vec![pt(s)])
}

fn th(s: &str) -> Value {
    cell("table_header", json!({}), vec![pt(s)])
}

fn tr(cells: Vec<Value>) -> Value {
    json!({"type": "table_row", "content": cells})
}

fn fn_ref(id: &str) -> Value {
    json!({"type": "footnote_ref", "attrs": {"id": id}})
}

fn fn_def(id: &str, paras: Vec<Value>) -> Value {
    node("footnote_def", json!({"id": id}), paras)
}

fn fn_p(content: Vec<Value>) -> Value {
    json!({"type": "footnote_paragraph", "content": content})
}

fn img(att: &str, alt: &str) -> Value {
    json!({"type": "image", "attrs": {"att": att, "alt": alt}})
}

fn lua(code: &str, output: Option<&str>, error: Option<&str>, ran_hash: Option<&str>) -> Value {
    let content: Vec<Value> = if code.is_empty() {
        vec![]
    } else {
        vec![t(code)]
    };
    node(
        "lua_block",
        json!({"output": output, "error": error, "ran_hash": ran_hash}),
        content,
    )
}

/// A fresh calculator-mode run (ADR-0028).
fn lua_calc(code: &str, output: &str, error: Option<&str>, values: Value) -> Value {
    node(
        "lua_block",
        json!({"output": output, "error": error, "ran_hash": fnv1a_32_hex(code), "values": values}),
        vec![t(code)],
    )
}

fn doc(blocks: Vec<Value>) -> String {
    json!({"type": "doc", "content": blocks}).to_string()
}

const MAIN: &str = "b-main";

fn marks_doc() -> String {
    let colors = [
        "yellow", "orange", "red", "pink", "purple", "blue", "green", "gray",
    ];
    let mut highlights: Vec<Value> = colors
        .iter()
        .flat_map(|c| [tm(c, json!([hl(c)])), t(" ")])
        .collect();
    highlights.push(tm("teal (unknown colour)", json!([hl("teal")])));
    highlights.push(t(" "));
    highlights.push(tm("no colour", json!([{"type": "highlight"}])));
    doc(vec![
        p(vec![
            tm("bold", json!([{"type": "strong"}])),
            t(" "),
            tm("italic", json!([{"type": "em"}])),
            t(" "),
            tm("code <b>", json!([{"type": "code"}])),
            t(" "),
            tm("strike (unknown mark)", json!([{"type": "strike"}])),
            t(" "),
            tm("bold italic", json!([{"type": "strong"}, {"type": "em"}])),
            t(" "),
            tm(
                "everything",
                json!([{"type": "code"}, {"type": "em"}, {"type": "strong"}, hl("green"),
                    link("https://example.com/all", json!("All \"marks\""))]),
            ),
            tm("adjacent", json!([{"type": "strong"}])),
            tm("runs", json!([{"type": "em"}])),
        ]),
        p(highlights),
        p(vec![
            tm(
                "titled",
                json!([link(
                    "https://example.com/?a=1&b=2",
                    json!("Title <&> \"q\"")
                )]),
            ),
            t(" · "),
            tm("untitled", json!([link("http://example.com", Value::Null)])),
            t(" · "),
            tm(
                "empty title",
                json!([link("https://example.com/e", json!(""))]),
            ),
            t(" · "),
            tm("mail", json!([link("mailto:a@example.com", Value::Null)])),
            t(" · "),
            tm(
                "upper scheme",
                json!([link("HTTPS://EXAMPLE.COM", Value::Null)]),
            ),
        ]),
        p(vec![
            tm("js", json!([link("javascript:alert(1)", Value::Null)])),
            t(" · "),
            tm(
                "data",
                json!([link("data:text/html,<script>x</script>", Value::Null)]),
            ),
            t(" · "),
            tm("relative", json!([link("/boards/x", Value::Null)])),
            t(" · "),
            tm("bare scheme", json!([link("http://", Value::Null)])),
            t(" · "),
            tm("no href", json!([{"type": "link", "attrs": {}}])),
        ]),
        p(vec![
            t("Escaping: <script>alert('x')</script> & \"quotes\" 'apos' &amp;"),
            json!({"type": "hard_break"}),
            t("after break"),
        ]),
    ])
}

fn blocks_doc() -> String {
    let heading =
        |attrs: Value, s: &str| json!({"type": "heading", "attrs": attrs, "content": [t(s)]});
    let alert = |kind: Value, body: Vec<Value>| node("alert", json!({"kind": kind}), body);
    doc(vec![
        heading(json!({"level": 1}), "Heading 1"),
        heading(json!({"level": 2}), "Heading 2"),
        heading(json!({"level": 3}), "Heading 3"),
        heading(json!({"level": 6}), "Heading 6 (clamped)"),
        heading(json!({"level": 0}), "Heading 0 (clamped)"),
        json!({"type": "heading", "content": [t("Heading without attrs")]}),
        json!({"type": "heading", "attrs": {"level": 2}}),
        json!({"type": "bullet_list", "content": [
            li(vec![pt("one"), pt("one, second paragraph")]),
            li(vec![pt("two"), json!({"type": "bullet_list", "content": [
                li(vec![pt("two.a"), json!({"type": "bullet_list", "content": [li(vec![pt("two.a.i")])]})]),
                li(vec![pt("two.b"), node("ordered_list", json!({"order": 1}), vec![li(vec![pt("nested ordered")])])]),
            ]})]),
            json!({"type": "list_item"}),
        ]}),
        node(
            "ordered_list",
            json!({"order": 1}),
            vec![li(vec![pt("starts at 1")])],
        ),
        node(
            "ordered_list",
            json!({"order": 3}),
            vec![li(vec![pt("three")]), li(vec![pt("four")])],
        ),
        node(
            "ordered_list",
            json!({"order": 0}),
            vec![li(vec![pt("zero")])],
        ),
        json!({"type": "ordered_list", "content": [li(vec![pt("no attrs")])]}),
        json!({"type": "blockquote", "content": [
            pt("Quoted"),
            json!({"type": "blockquote", "content": [pt("Nested quote")]}),
            json!({"type": "bullet_list", "content": [li(vec![pt("quoted item")])]}),
            alert(json!("tip"), vec![pt("Alert in a quote")]),
        ]}),
        alert(json!("note"), vec![pt("Note body")]),
        alert(json!("tip"), vec![pt("Tip body")]),
        alert(json!("important"), vec![pt("Important body")]),
        alert(
            json!("warning"),
            vec![
                pt("Warning body"),
                json!({"type": "bullet_list", "content": [li(vec![pt("in alert")])]}),
            ],
        ),
        alert(
            json!("caution"),
            vec![
                p(vec![t("Caution "), tm("code", json!([{"type": "code"}]))]),
                json!({"type": "code_block", "content": [t("in alert")]}),
            ],
        ),
        alert(json!("bogus"), vec![pt("Unknown kind → note")]),
        json!({"type": "alert", "content": [pt("No attrs → note")]}),
        json!({"type": "code_block", "content": [
            t("fn main() {\n\tprintln!(\"<script>alert('x')</script> & done\");\n}"),
        ]}),
        json!({"type": "code_block", "content": [t("split "), t("across nodes")]}),
        json!({"type": "code_block"}),
        json!({"type": "mystery_block", "content": [pt("Unknown block keeps its children")]}),
        t("Bare text at block level"),
        json!({"content": [pt("Node without a type")]}),
        json!({"type": "horizontal_rule"}),
    ])
}

fn tables_doc() -> String {
    let table = |matrix: bool, rows: Vec<Value>| node("table", json!({"matrix": matrix}), rows);
    doc(vec![
        pt("Plain table:"),
        table(
            false,
            vec![
                tr(vec![
                    th("Name"),
                    th("Qty"),
                    cell("table_header", json!({"align": "right"}), vec![pt("Price")]),
                ]),
                tr(vec![
                    td("Apple <&>"),
                    cell("table_cell", json!({"align": "center"}), vec![pt("3")]),
                    cell(
                        "table_cell",
                        json!({"align": "right"}),
                        vec![p(vec![tm("1.50", json!([{"type": "strong"}]))])],
                    ),
                ]),
                tr(vec![
                    cell("table_cell", json!({}), vec![json!({"type": "paragraph"})]),
                    cell(
                        "table_cell",
                        json!({"align": "bogus"}),
                        vec![pt("two"), pt("paragraphs")],
                    ),
                    cell("table_cell", json!({}), vec![]),
                ]),
            ],
        ),
        pt("Header column, spans, ragged rows:"),
        table(
            false,
            vec![
                tr(vec![
                    th("A"),
                    cell("table_header", json!({"colspan": 2}), vec![pt("B+C")]),
                ]),
                tr(vec![
                    th("row 1"),
                    cell("table_cell", json!({"rowspan": 2}), vec![pt("tall")]),
                    td("x"),
                ]),
                tr(vec![th("row 2"), td("y")]),
                tr(vec![td("short row")]),
                tr(vec![]),
                tr(vec![
                    td("link"),
                    cell(
                        "table_cell",
                        json!({}),
                        vec![p(vec![
                            tm("site", json!([link("https://example.com", Value::Null)])),
                            img("att-gone", "cell image"),
                        ])],
                    ),
                ]),
            ],
        ),
        table(false, vec![]),
        pt("Matrix:"),
        table(
            true,
            vec![
                tr(vec![td(""), th("Mon"), th("Tue")]),
                tr(vec![
                    th("Ann"),
                    cell("table_cell", json!({"align": "center"}), vec![pt("x")]),
                    td(""),
                ]),
                tr(vec![
                    td("Bob (td in header column)"),
                    td("y"),
                    cell("table_cell", json!({"align": "right"}), vec![pt("z")]),
                ]),
            ],
        ),
        pt("Matrix with corner content and spans:"),
        table(
            true,
            vec![
                tr(vec![
                    td("hidden corner"),
                    cell("table_header", json!({"colspan": 2}), vec![pt("Both")]),
                ]),
                tr(vec![
                    th("r"),
                    cell(
                        "table_cell",
                        json!({"colspan": 2, "rowspan": 1}),
                        vec![pt("wide")],
                    ),
                ]),
            ],
        ),
        json!({"type": "table", "content": [tr(vec![td("no attrs"), td("→ plain table")]), tr(vec![td("1"), td("2")])]}),
    ])
}

fn footnotes_doc() -> String {
    doc(vec![
        p(vec![
            t("First ref to A"),
            fn_ref("f-a"),
            t(", then B"),
            fn_ref("f-b"),
            t(", A again"),
            fn_ref("f-a"),
        ]),
        p(vec![
            t("Missing def"),
            fn_ref("f-missing"),
            t(" and ref without id"),
            json!({"type": "footnote_ref", "attrs": {}}),
        ]),
        json!({"type": "bullet_list", "content": [li(vec![p(vec![t("In a list"), fn_ref("f-multi")])])]}),
        node(
            "table",
            json!({"matrix": false}),
            vec![
                tr(vec![th("Head"), th("Note")]),
                tr(vec![
                    td("cell"),
                    cell(
                        "table_cell",
                        json!({}),
                        vec![p(vec![t("B again"), fn_ref("f-b")])],
                    ),
                ]),
            ],
        ),
        json!({"type": "footnote_list", "content": [
            fn_def("f-b", vec![fn_p(vec![t("Definition B <&>")])]),
            fn_def("f-unused", vec![fn_p(vec![t("Never referenced")])]),
            fn_def("f-a", vec![fn_p(vec![tm("Definition A", json!([{"type": "strong"}]))])]),
            fn_def("f-multi", vec![
                fn_p(vec![t("Line one"), json!({"type": "hard_break"}), t("line two")]),
                fn_p(vec![t("Second paragraph")]),
            ]),
        ]}),
    ])
}

/// Footnote rules shared with the PDF and the editor (ADR-0036): only the
/// trailing list defines, the first definition of an id wins, references in
/// code or a matrix's hidden corner don't count.
fn footnote_edges_doc() -> String {
    let def = |id: &str, s: &str| fn_def(id, vec![fn_p(vec![t(s)])]);
    doc(vec![
        p(vec![t("Duplicate ids, first wins"), fn_ref("dup")]),
        p(vec![t("Defined only in an earlier list"), fn_ref("early")]),
        json!({"type": "footnote_list", "content": [def("early", "Never shown")]}),
        json!({"type": "code_block", "content": [t("let x = 1;"), fn_ref("code")]}),
        node(
            "table",
            json!({"matrix": true}),
            vec![
                tr(vec![
                    cell(
                        "table_cell",
                        json!({}),
                        vec![p(vec![t("corner"), fn_ref("corner")])],
                    ),
                    th("Col"),
                ]),
                tr(vec![th("Row"), td("v")]),
            ],
        ),
        p(vec![t("After the matrix"), fn_ref("after")]),
        json!({"type": "footnote_list", "content": [
            def("dup", "First definition"),
            def("dup", "Second definition"),
            def("code", "In code"),
            def("corner", "In the corner"),
            def("after", "After"),
        ]}),
    ])
}

fn lua_doc() -> String {
    let code = "local x = 1\nreturn x + 1";
    let h = fnv1a_32_hex(code);
    let html_code = "return \"<b>\" .. '&'";
    doc(vec![
        lua(code, None, None, None),
        lua(code, Some("2"), None, Some(&h)),
        lua(code, Some("old result"), None, Some("deadbeef")),
        lua(code, None, Some("boom\nstack traceback"), Some(&h)),
        lua(code, Some("partial\nlines"), Some("failed"), Some(&h)),
        lua(code, Some(""), None, Some(&h)),
        lua(code, Some(""), Some("only the error shows"), Some(&h)),
        lua(
            html_code,
            Some("<b>&"),
            None,
            Some(&fnv1a_32_hex(html_code)),
        ),
        lua("", Some("empty code"), None, Some(&fnv1a_32_hex(""))),
        lua_calc(
            "price = 19.99\nqty = 3\n\nprice * qty\n\t\"<tab & quote>\"",
            "",
            None,
            json!([
                {"line": 1, "value": "19.99"},
                {"line": 2, "value": "3"},
                {"line": 4, "value": "59.97"},
                {"line": 5, "value": "<tab & \"quote\">"},
                {"line": 9, "value": "beyond the code"},
            ]),
        ),
        lua_calc("1 + 2 * 3", "", None, json!([{"line": 1, "value": "7"}])),
        lua_calc(
            &format!("local s = \"{}\"\n#s", "x".repeat(70)),
            "",
            None,
            json!([{"line": 1, "value": "long line"}, {"line": 2, "value": "70"}]),
        ),
        lua_calc(
            "rate = 0.19\nprint(100 * (1 + rate))\nerror(\"no currency\")",
            "119.0",
            Some("Line 3: no currency"),
            json!([{"line": 1, "value": "0.19"}]),
        ),
        lua_calc(
            "x = 1",
            "",
            Some("Line 1: boom"),
            json!([{"line": 1, "value": "1"}]),
        ),
    ])
}

fn kitchen_doc() -> String {
    doc(vec![
        json!({"type": "heading", "attrs": {"level": 1}, "content": [t("Overview")]}),
        p(vec![
            t("Images: "),
            img("att-shot", "Screenshot \"one\""),
            t(" "),
            img("att-unicode", ""),
            t(" "),
            img("att-deleted", "Deleted <img>"),
            t(" "),
            img("att-deleted", ""),
            t(" "),
            json!({"type": "image", "attrs": {}}),
        ]),
        p(vec![
            tm("Mixed", json!([{"type": "strong"}, hl("yellow")])),
            t(" with a note"),
            fn_ref("n1"),
        ]),
        lua(
            "return 6 * 7",
            Some("42"),
            None,
            Some(&fnv1a_32_hex("return 6 * 7")),
        ),
        json!({"type": "footnote_list", "content": [fn_def("n1", vec![fn_p(vec![t("The note.")])])]}),
    ])
}

fn unicode_doc() -> String {
    doc(vec![
        pt("שלום עולם — mixed with English and 123"),
        pt("مرحبا بالعالم"),
        pt("😀 👩‍💻 🇩🇪 中文 日本語 한국어 Ünïcödé \u{200b}zero-width"),
        pt("Control: \u{7}bell\u{1b}esc\ttab"),
    ])
}

fn garbage_doc() -> String {
    json!({"type": "doc", "content": [
        {"type": "heading", "attrs": {"level": "two"}, "content": [t("Level as string")]},
        {"type": "ordered_list", "attrs": {"order": -3}, "content": [li(vec![pt("negative start")])]},
        {"type": "ordered_list", "attrs": {"order": "5"}, "content": [li(vec![pt("string start")])]},
        {"type": "table", "attrs": {"matrix": "yes"}, "content": [
            tr(vec![cell("table_header", json!({"colspan": "2", "rowspan": 1.5}), vec![pt("string spans")])]),
        ]},
        {"type": "paragraph", "content": [
            {"type": "text", "text": "marks not an array", "marks": {"type": "strong"}},
            {"type": "text", "text": 42},
            {"type": "text"},
            {"type": "image", "attrs": {"att": 7, "alt": false}},
        ]},
        {"type": "paragraph", "content": "not an array"},
        {"type": "bullet_list", "content": [{"type": "list_item", "content": "nope"}]},
        {"type": "lua_block", "attrs": {"output": 5}, "content": [t("x")]},
        {"type": "footnote_list", "content": [{"type": "footnote_def", "content": [fn_p(vec![t("def without id")])]}]},
    ]})
    .to_string()
}

/// The main corpus: every block, mark and attribute the renderer knows, the
/// malformed inputs it must survive, and every ordering/archival rule.
fn write_main(data: &Path) {
    board(
        data,
        MAIN,
        "Product <Roadmap> & \"Q3\" 'plan'",
        1.0,
        "2026-01-01 08:00:00",
        json!({"color": "#1f2937", "mode": "kanban", "labels": [
            {"id": "l-urgent", "name": "**Urgent**", "color": "#d73a4a"},
            {"id": "l-pale", "name": "*pale* label", "color": "#fef3c7"},
            {"id": "l-esc", "name": "<b>tag</b> & \"q\"", "color": "#0e8a16"},
            {"id": "l-rtl", "name": "עברית", "color": "#5319e7"},
            {"id": "l-badcolor", "name": "Bad colour", "color": "red\";x"},
            {"id": "l-unused", "name": "Unused", "color": "#cccccc"},
        ]}),
    );
    list(
        data,
        MAIN,
        "list-todo",
        "Todo",
        1.0,
        "2026-01-01 09:00:00",
        false,
    );
    // Same position as Doing: the older list comes first.
    list(
        data,
        MAIN,
        "list-done",
        "Done",
        2.0,
        "2026-01-01 09:01:00",
        false,
    );
    list(
        data,
        MAIN,
        "list-doing",
        "Doing <&>",
        2.0,
        "2026-01-01 09:02:00",
        true,
    );
    list(
        data,
        MAIN,
        "list-empty",
        "Empty",
        3.0,
        "2026-01-01 09:03:00",
        false,
    );

    let todo = Some("list-todo");
    card(
        data,
        MAIN,
        todo,
        "c-kitchen",
        "Kitchen **sink** *all* the things",
        &kitchen_doc(),
        json!({
            "position": 1.0,
            "label_ids": ["l-rtl", "l-urgent", "l-pale", "l-esc", "l-badcolor", "l-missing"],
            "due_date": "2026-03-15",
            "checklist": [
                {"id": "ck1", "text": "Write <spec> & \"tests\"", "done": true},
                {"id": "ck2", "text": "**Ship** it", "done": false},
                {"id": "ck3", "text": "✓ Ünïcode", "done": true},
            ],
        }),
    );
    for (id, name, ctype, created) in [
        ("att-shot", "shot.png", "image/png", "2026-01-02 10:01:00"),
        (
            "att-report",
            "Report (1).pdf",
            "application/pdf",
            "2026-01-02 10:02:00",
        ),
        (
            "att-notes",
            "notes.txt",
            "text/plain",
            "2026-01-02 10:03:00",
        ),
        ("att-data1", "Data.csv", "text/csv", "2026-01-02 10:04:00"),
        ("att-data2", "data.csv", "text/csv", "2026-01-02 10:04:00"),
        ("att-con", "CON.txt", "text/plain", "2026-01-02 10:05:00"),
        (
            "att-tgz",
            "Backup 2026.tar.gz",
            "application/gzip",
            "2026-01-02 10:06:00",
        ),
        (
            "att-noext",
            "my notes",
            "text/markdown",
            "2026-01-02 10:07:00",
        ),
        (
            "att-unicode",
            "Über<script>.png",
            "image/png",
            "2026-01-02 10:08:00",
        ),
        (
            "att-dots",
            "..hidden..",
            "application/octet-stream",
            "2026-01-02 10:09:00",
        ),
    ] {
        attachment(data, MAIN, "c-kitchen", id, name, ctype, created);
    }
    let cards = [
        ("c-marks", "Marks", marks_doc()),
        ("c-blocks", "Blocks", blocks_doc()),
        ("c-tables", "Tables & matrices", tables_doc()),
        ("c-footnotes", "Footnotes", footnotes_doc()),
    ];
    for (i, (id, title, desc)) in cards.iter().enumerate() {
        card(
            data,
            MAIN,
            todo,
            id,
            title,
            desc,
            json!({"position": 2.0 + i as f64}),
        );
    }
    card(
        data,
        MAIN,
        Some("list-doing"),
        "c-lua",
        "Lua blocks",
        &lua_doc(),
        json!({}),
    );

    let done = Some("list-done");
    card(
        data,
        MAIN,
        done,
        "c-unicode",
        "مرحبا *بالعالم* — <script>alert(\"x\")</script> & 'q' 😀 中文 **unclosed",
        &unicode_doc(),
        json!({"position": 1.0, "label_ids": ["l-rtl"]}),
    );
    // Equal position and creation time: ordered by id.
    card(
        data,
        MAIN,
        done,
        "c-malformed-json",
        "Malformed JSON",
        "{not json",
        json!({"position": 2.0}),
    );
    card(
        data,
        MAIN,
        done,
        "c-empty",
        "",
        "",
        json!({"position": 2.0}),
    );
    card(
        data,
        MAIN,
        done,
        "c-whitespace",
        "Whitespace description",
        " \n\t",
        json!({"position": 3.0}),
    );
    card(
        data,
        MAIN,
        done,
        "c-doc-no-content",
        "Doc without content",
        "{\"type\":\"doc\"}",
        json!({"position": 4.0}),
    );
    card(
        data,
        MAIN,
        done,
        "c-doc-array",
        "Description is an array",
        "[1,2]",
        json!({"position": 5.0}),
    );
    card(
        data,
        MAIN,
        done,
        "c-blank-paras",
        "Only empty paragraphs",
        &doc(vec![
            json!({"type": "paragraph"}),
            json!({"type": "paragraph", "content": []}),
        ]),
        json!({"position": 6.0}),
    );
    card(
        data,
        MAIN,
        done,
        "c-garbage",
        "Wrongly typed attributes",
        &garbage_doc(),
        json!({"position": 7.0}),
    );
    card(
        data,
        MAIN,
        done,
        "c-footnote-edges",
        "Footnote edge cases",
        &footnote_edges_doc(),
        json!({"position": 9.0}),
    );
    card(
        data,
        MAIN,
        done,
        "c-due-only",
        "Due date and checklist only",
        "",
        json!({"position": 8.0, "due_date": "2026-02-29",
            "checklist": [{"id": "x", "text": "", "done": false}]}),
    );

    // Archived: newest first; legacy (no archived_at) sorts by created_at.
    card(
        data,
        MAIN,
        done,
        "c-archived-old",
        "Archived from Done",
        &doc(vec![pt("archived body")]),
        json!({"archived": true, "archived_at": "2026-02-02 08:00:00", "label_ids": ["l-urgent"]}),
    );
    card(
        data,
        MAIN,
        todo,
        "c-archived-new",
        "Archived *newer*",
        "",
        json!({"archived": true, "archived_at": "2026-02-03 08:00:00", "due_date": "2026-04-01"}),
    );
    card(
        data,
        MAIN,
        todo,
        "c-archived-legacy",
        "Archived without timestamp",
        "",
        json!({"archived": true, "created_at": "2026-01-05 00:00:00"}),
    );
    card(
        data,
        MAIN,
        None,
        "c-orphan",
        "Orphan of a deleted list",
        &doc(vec![pt("orphaned")]),
        json!({"archived": true, "archived_at": "2026-02-01 08:00:00"}),
    );

    // Same position as b-notes but newer: comes first. No lists at all.
    board(
        data,
        "b-tie",
        "Newer tie (no lists)",
        2.0,
        "2026-01-03 08:00:00",
        json!({}),
    );
    board(
        data,
        "b-notes",
        "Notes board",
        2.0,
        "2026-01-01 08:00:00",
        json!({"mode": "notes"}),
    );
    list(
        data,
        "b-notes",
        "list-inbox",
        "Inbox",
        1.0,
        "2026-01-01 09:00:00",
        false,
    );
    card(
        data,
        "b-notes",
        Some("list-inbox"),
        "c-note",
        "Note with a foreign label",
        &doc(vec![pt("plain")]),
        json!({"label_ids": ["l-urgent"], "due_date": "2026-01-31"}),
    );

    // Archived boards: newest archival first.
    for (id, title, at, color) in [
        ("b-older", "Older archive", "2026-01-15 08:00:00", "#000000"),
        ("b-old", "Old archive", "2026-02-10 08:00:00", "#ffffff"),
    ] {
        board(
            data,
            id,
            title,
            9.0,
            "2025-12-01 08:00:00",
            json!({"archived": true, "archived_at": at, "color": color}),
        );
        let l = format!("{id}-list");
        list(data, id, &l, "Old list", 1.0, "2025-12-01 09:00:00", false);
        card(
            data,
            id,
            Some(&l),
            &format!("{id}-card"),
            &format!("Card of {title}"),
            "",
            json!({}),
        );
    }
}

/// Exports `data` into a fresh mirror inside `root`, returning its path.
fn export(root: &TempDir, data: &Path) -> std::path::PathBuf {
    let mirror = root.path().join("mirror");
    export_to_dir(data, &mirror).unwrap();
    mirror
}

fn golden_dir(scenario: &str) -> std::path::PathBuf {
    golden::dir().join("mirror").join(scenario)
}

#[test]
fn golden_mirror_corpus() {
    let root = TempDir::new().unwrap();
    let data = root.path().join("data");
    write_main(&data);
    let mirror = export(&root, &data);
    // Incremental re-export rewrites nothing and changes nothing.
    let again = export_to_dir(&data, &mirror).unwrap();
    assert_eq!((again.cards_written, again.attachments_copied), (0, 0));
    assert_eq!((again.boards, again.cards), (5, 23));
    golden::assert_tree(&golden_dir("corpus"), &mirror);
}

/// Shared assets are pinned by the corpus; the smaller scenarios only pin
/// what differs.
fn without_assets(mirror: &Path) -> &Path {
    fs::remove_file(mirror.join("README.md")).unwrap();
    fs::remove_file(mirror.join("style.css")).unwrap();
    mirror
}

#[test]
fn golden_mirror_without_boards() {
    let root = TempDir::new().unwrap();
    let data = root.path().join("data");
    fs::create_dir_all(&data).unwrap();
    let mirror = export(&root, &data);
    golden::assert_tree(&golden_dir("empty"), without_assets(&mirror));
}

/// No active card anywhere: the first archived card is shown, and an active
/// board with only an empty list is skipped.
#[test]
fn golden_mirror_archived_only() {
    let root = TempDir::new().unwrap();
    let data = root.path().join("data");
    board(
        &data,
        "b-blank",
        "Blank board",
        1.0,
        "2026-01-01 08:00:00",
        json!({}),
    );
    list(
        &data,
        "b-blank",
        "list-blank",
        "Nothing here",
        1.0,
        "2026-01-01 09:00:00",
        false,
    );
    board(
        &data,
        "b-gone",
        "Archived board",
        2.0,
        "2026-01-01 08:00:00",
        json!({"archived": true, "archived_at": "2026-02-01 08:00:00"}),
    );
    list(
        &data,
        "b-gone",
        "list-left",
        "Left empty",
        1.0,
        "2026-01-01 09:00:00",
        false,
    );
    card(
        &data,
        "b-gone",
        None,
        "c-last",
        "Last *orphan*",
        &doc(vec![pt("still readable")]),
        json!({"archived": true, "archived_at": "2026-01-20 08:00:00"}),
    );
    let mirror = export(&root, &data);
    golden::assert_tree(&golden_dir("archived_only"), without_assets(&mirror));
}
