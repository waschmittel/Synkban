use serde_json::{json, Value};

use super::*;

fn doc(content: Value) -> Doc {
    Doc::from_value(&json!({"type": "doc", "content": content}))
}

fn t(s: &str) -> Value {
    json!({"type": "text", "text": s})
}

fn p(content: Value) -> Value {
    json!({"type": "paragraph", "content": content})
}

fn fn_ref(id: &str) -> Value {
    json!({"type": "footnote_ref", "attrs": {"id": id}})
}

fn fn_def(id: &str, text: &str) -> Value {
    json!({"type": "footnote_def", "attrs": {"id": id},
        "content": [{"type": "footnote_paragraph", "content": [t(text)]}]})
}

/// The marks of the only text node of a one-paragraph document.
fn marks_of(marks: Value) -> Marks {
    let d = doc(json!([p(
        json!([{"type": "text", "text": "x", "marks": marks}])
    )]));
    match d.blocks.as_slice() {
        [Block::Paragraph(inl)] => match inl.as_slice() {
            [Inline::Text { marks, .. }] => marks.clone(),
            _ => panic!("one text node"),
        },
        _ => panic!("one paragraph"),
    }
}

fn ids(d: &Doc) -> Vec<&str> {
    d.footnotes.iter().map(|f| f.id.as_str()).collect()
}

#[test]
fn description_is_empty_plain_or_rich() {
    assert!(matches!(Description::parse(""), Description::Empty));
    assert!(matches!(Description::parse(" \n"), Description::Empty));
    assert!(matches!(Description::parse("not {json"), Description::Plain(s) if s == "not {json"));
    let Description::Rich(d) = Description::parse(r#" {"type":"doc","content":[]} "#) else {
        panic!("rich");
    };
    assert!(d.blocks.is_empty());
    // JSON that isn't a document is an empty one.
    for s in ["42", "\"text\"", "null", "[1]", r#"{"content": 5}"#] {
        let Description::Rich(d) = Description::parse(s) else {
            panic!("{s} is JSON");
        };
        assert!(d.blocks.is_empty() && d.footnotes.is_empty(), "{s}");
    }
}

#[test]
fn wrongly_typed_attrs_fall_back_to_defaults() {
    let d = doc(json!([
        {"type": "heading", "attrs": {"level": "two"}, "content": [t("h")]},
        {"type": "heading", "attrs": {"level": 0}},
        {"type": "ordered_list", "attrs": {"order": -3}, "content": [{"type": "list_item"}]},
        {"type": "ordered_list", "attrs": {"order": 4}, "content": "nope"},
        {"type": "alert", "attrs": {"kind": 5}},
        {"type": "alert", "attrs": {"kind": "caution"}},
        {"type": "table", "attrs": {"matrix": "yes"}, "content": [{"type": "table_row", "content": [
            {"type": "table_header", "attrs": {"colspan": "2", "rowspan": 3, "align": "bogus"}},
            {"type": "table_cell", "attrs": {"align": "right"}},
        ]}]},
        {"type": "lua_block", "attrs": {"output": 5, "error": "e"}, "content": [t("x")]},
    ]));
    let b = &d.blocks;
    assert!(matches!(&b[0], Block::Heading { level: 1, content } if content.len() == 1));
    // Kept as stored; renderers clamp.
    assert!(matches!(&b[1], Block::Heading { level: 0, content } if content.is_empty()));
    assert!(matches!(&b[2], Block::OrderedList { start: 1, items } if items.len() == 1));
    assert!(matches!(&b[3], Block::OrderedList { start: 4, items } if items.is_empty()));
    assert!(matches!(
        &b[4],
        Block::Alert {
            kind: AlertKind::Note,
            ..
        }
    ));
    assert!(matches!(
        &b[5],
        Block::Alert {
            kind: AlertKind::Caution,
            ..
        }
    ));
    let Block::Table(table) = &b[6] else {
        panic!("table");
    };
    assert!(!table.matrix);
    let [h, c] = table.rows[0].as_slice() else {
        panic!("two cells");
    };
    assert!(h.header && h.colspan == 1 && h.rowspan == 3 && h.align.is_none());
    assert!(!c.header && c.colspan == 1 && c.align == Some(CellAlign::Right));
    let Block::Lua(lua) = &b[7] else {
        panic!("lua");
    };
    assert_eq!(
        (lua.output.as_deref(), lua.error.as_deref()),
        (None, Some("e"))
    );
}

#[test]
fn unknown_and_misplaced_nodes_keep_children_or_text() {
    let d = doc(json!([
        {"type": "mystery", "content": [p(json!([t("kept")]))]},
        {"content": [p(json!([]))]},
        t("bare"),
        {"type": "mystery", "text": 42},
        {"type": "horizontal_rule"},
        {"type": "list_item", "content": [p(json!([]))]},
        5,
        {"type": "footnote_list", "content": [fn_def("a", "not trailing")]},
        p(json!([])),
    ]));
    let b = &d.blocks;
    assert!(
        matches!(&b[0], Block::Unknown(kids) if matches!(kids.as_slice(), [Block::Paragraph(_)]))
    );
    assert!(matches!(&b[1], Block::Unknown(kids) if kids.len() == 1));
    assert!(matches!(&b[2], Block::Loose(Some(Inline::Text { text, .. })) if text == "bare"));
    assert!(matches!(&b[3], Block::Loose(None)));
    assert!(matches!(&b[4], Block::Unknown(kids) if kids.is_empty()));
    assert!(matches!(&b[5], Block::Unknown(kids) if kids.len() == 1));
    assert!(matches!(&b[6], Block::Unknown(kids) if kids.is_empty()));
    // Only the trailing list defines footnotes.
    assert!(matches!(&b[7], Block::FootnoteList));
    assert_eq!(b.len(), 9);
}

#[test]
fn invalid_inline_nodes_are_dropped() {
    let d = doc(json!([p(json!([
        {"type": "text", "text": 42},
        {"type": "text"},
        {"type": "paragraph", "content": [t("nested")]},
        5,
        {"type": "mystery", "text": "m"},
        {"type": "hard_break"},
        {"type": "footnote_ref", "attrs": {}},
        {"type": "image", "attrs": {"att": 7, "alt": "a"}},
    ]))]));
    let [Block::Paragraph(inl)] = d.blocks.as_slice() else {
        panic!("one paragraph");
    };
    assert_eq!(inl.len(), 4);
    assert!(matches!(&inl[0], Inline::Text { text, .. } if text == "m"));
    assert!(matches!(inl[1], Inline::HardBreak));
    assert!(matches!(inl[2], Inline::FootnoteRef(None)));
    assert!(matches!(&inl[3], Inline::Image { att: None, alt: Some(a) } if a == "a"));
}

#[test]
fn marks_keep_known_ones_and_the_last_highlight_or_link() {
    let m =
        marks_of(json!([{"type": "strong"}, {"type": "em"}, {"type": "code"}, {"type": "strike"}]));
    assert_eq!(
        m,
        Marks {
            bold: true,
            italic: true,
            code: true,
            ..Marks::default()
        }
    );
    assert_eq!(marks_of(json!({"type": "strong"})), Marks::default());
    let hl = |c: Value| json!({"type": "highlight", "attrs": {"color": c}});
    assert_eq!(
        marks_of(json!([hl(json!("green"))])).highlight,
        Some(HighlightColor::Green)
    );
    assert_eq!(marks_of(json!([hl(json!("teal"))])).highlight, None);
    assert_eq!(marks_of(json!([{"type": "highlight"}])).highlight, None);
    // A later invalid mark clears an earlier valid one.
    assert_eq!(
        marks_of(json!([hl(json!("red")), hl(json!(5))])).highlight,
        None
    );

    let link =
        |href: &str, title: Value| json!({"type": "link", "attrs": {"href": href, "title": title}});
    assert_eq!(
        marks_of(json!([link("https://e.com", json!("T"))])).link,
        Some(Link {
            href: "https://e.com".into(),
            title: Some("T".into())
        })
    );
    assert_eq!(
        marks_of(json!([link("mailto:a@b.c", json!(3))])).link,
        Some(Link {
            href: "mailto:a@b.c".into(),
            title: None
        })
    );
    assert_eq!(
        marks_of(json!([link("javascript:x", json!("T"))])).link,
        None
    );
    assert_eq!(
        marks_of(json!([
            link("https://ok", Value::Null),
            link("/rel", Value::Null)
        ]))
        .link,
        None
    );
    assert_eq!(marks_of(json!([{"type": "link"}])).link, None);
}

#[test]
fn only_absolute_web_and_mail_links_are_safe() {
    for ok in [
        "http://x",
        "https://x.org/a?b",
        "HTTPS://X",
        "mailto:a@b.c",
        "MailTo:x",
    ] {
        assert!(is_safe_href(ok), "{ok}");
    }
    for bad in [
        "",
        "http://",
        "https://",
        "mailto:",
        "javascript:alert(1)",
        "data:text/html,x",
        "/boards/x",
        "www.example.com",
        " https://x",
        "file:///etc/passwd",
        "ftp://x",
    ] {
        assert!(!is_safe_href(bad), "{bad}");
    }
}

#[test]
fn footnotes_are_numbered_by_first_reference() {
    let d = doc(json!([
        p(json!([fn_ref("b"), fn_ref("missing"), fn_ref("a"), fn_ref("b")])),
        {"type": "bullet_list", "content": [{"type": "list_item", "content": [p(json!([fn_ref("c")]))]}]},
        {"type": "footnote_list", "content": [
            fn_def("a", "A"), fn_def("unused", "U"), fn_def("c", "C"), fn_def("b", "B"),
            fn_def("a", "second A"),
            {"type": "footnote_def", "content": []},
            p(json!([t("not a def")])),
        ]},
    ]));
    assert_eq!(ids(&d), ["b", "a", "c"]);
    assert_eq!(d.footnote_number("b"), Some(1));
    assert_eq!(d.footnote_number("c"), Some(3));
    assert_eq!(d.footnote_number("unused"), None);
    assert_eq!(d.footnote_number("missing"), None);
    // The first definition of an id wins.
    let [Inline::Text { text, .. }] = d.footnotes[1].paragraphs[0].as_slice() else {
        panic!("one text node");
    };
    assert_eq!(text, "A");
    // The trailing list isn't a block.
    assert_eq!(d.blocks.len(), 2);
}

#[test]
fn footnote_references_count_where_they_are_shown() {
    let defs: Vec<Value> = [
        "corner", "head", "nested", "code", "unknown", "alert", "loose",
    ]
    .map(|id| fn_def(id, id))
    .into();
    let cell = |content: Value| json!({"type": "table_cell", "content": content});
    let d = doc(json!([
        {"type": "table", "attrs": {"matrix": true}, "content": [
            {"type": "table_row", "content": [cell(json!([p(json!([fn_ref("corner")]))])), cell(json!([p(json!([fn_ref("head")]))]))]},
            {"type": "table_row", "content": [cell(json!([{"type": "blockquote", "content": [p(json!([fn_ref("nested")]))]}]))]},
        ]},
        {"type": "code_block", "content": [fn_ref("code")]},
        {"type": "mystery", "content": [{"type": "heading", "content": [fn_ref("unknown")]}]},
        {"type": "alert", "content": [p(json!([fn_ref("alert")]))]},
        {"type": "footnote_ref", "attrs": {"id": "loose"}, "text": ""},
        {"type": "footnote_list", "content": defs},
    ]));
    assert_eq!(ids(&d), ["head", "nested", "unknown", "alert", "loose"]);

    // A plain table's first cell is shown; footnotes don't reference footnotes.
    let d = doc(json!([
        {"type": "table", "content": [{"type": "table_row", "content": [cell(json!([p(json!([fn_ref("a")]))]))]}]},
        {"type": "footnote_list", "content": [
            {"type": "footnote_def", "attrs": {"id": "a"}, "content": [{"type": "footnote_paragraph", "content": [fn_ref("inner")]}]},
            fn_def("inner", "x"),
        ]},
    ]));
    assert_eq!(ids(&d), ["a"]);
}

#[test]
fn cells_and_footnotes_read_each_child_as_inline_text() {
    let d = doc(json!([
        {"type": "table", "content": [{"type": "table_row", "content": [{"type": "table_cell", "content": [
            p(json!([t("one")])),
            {"type": "code_block", "content": [t("code")]},
            {"type": "bullet_list", "content": [{"type": "list_item", "content": [p(json!([t("deep")]))]}]},
        ]}]}]},
        p(json!([fn_ref("a")])),
        {"type": "footnote_list", "content": [{"type": "footnote_def", "attrs": {"id": "a"}, "content": [
            {"type": "footnote_paragraph", "content": [t("x"), {"type": "hard_break"}]},
            {"type": "paragraph", "content": [t("y")]},
        ]}]},
    ]));
    let Block::Table(table) = &d.blocks[0] else {
        panic!("table");
    };
    let cell = &table.rows[0][0];
    assert_eq!(cell.blocks.len(), 3);
    let flat: Vec<usize> = cell.paragraphs.iter().map(Vec::len).collect();
    assert_eq!(flat, [1, 1, 0]);
    let flat: Vec<usize> = d.footnotes[0].paragraphs.iter().map(Vec::len).collect();
    assert_eq!(flat, [2, 1]);
}

#[test]
fn lua_results_are_stale_when_the_code_changed() {
    let lua = |attrs: Value, code: &str| {
        let d = doc(json!([{"type": "lua_block", "attrs": attrs, "content": [t(code)]}]));
        match d.blocks.into_iter().next() {
            Some(Block::Lua(l)) => l,
            _ => panic!("lua"),
        }
    };
    let h = fnv1a_32_hex("x = 1");
    let fresh = lua(json!({"output": "1\n2", "ran_hash": h}), "x = 1");
    assert!(fresh.has_result() && !fresh.stale);
    assert_eq!(fresh.code, "x = 1");
    assert_eq!(fresh.shown_output().as_deref(), Some("→ 1\n→ 2"));
    assert_eq!(fresh.shown_error(), None);
    assert!(lua(json!({"output": "1", "ran_hash": h}), "x = 2").stale);
    assert!(lua(json!({"error": "e"}), "x = 1").stale);
    // Without a result there is nothing to be outdated.
    let none = lua(json!({"ran_hash": "deadbeef"}), "x");
    assert!(!none.has_result() && !none.stale);

    let silent = lua(json!({"output": "", "ran_hash": h}), "x = 1");
    assert_eq!(silent.shown_output().as_deref(), Some("→ (no output)"));
    let failed = lua(
        json!({"output": "", "error": "a\nb", "ran_hash": h}),
        "x = 1",
    );
    assert_eq!(
        failed.shown_output(),
        None,
        "an empty output hides behind the error"
    );
    assert_eq!(failed.shown_error().as_deref(), Some("! a\n! b"));
}

fn lua_of(attrs: Value, code: &str) -> LuaBlock {
    let d = doc(json!([{"type": "lua_block", "attrs": attrs, "content": [t(code)]}]));
    match d.blocks.into_iter().next() {
        Some(Block::Lua(l)) => l,
        _ => panic!("lua"),
    }
}

#[test]
fn lua_values_are_parsed_leniently() {
    let code = "a = 1\nb = 2\n\nb * 3";
    let lua = |values: Value| lua_of(json!({"values": values}), code).values;
    let v = |line, value: &str| LuaValue {
        line,
        value: value.into(),
    };
    assert_eq!(
        lua(json!([{"line": 1, "value": "1"}, {"line": 4, "value": "6"}])),
        [v(1, "1"), v(4, "6")]
    );
    for none in [
        json!(null),
        json!("[]"),
        json!({"line": 1, "value": "1"}),
        json!([]),
    ] {
        assert_eq!(lua(none.clone()), [], "{none}");
    }
    assert_eq!(
        lua(json!([
            {"line": 4, "value": "last"},
            {"line": 2, "value": "first\nwins\r\n"},
            {"line": 2, "value": "dropped duplicate"},
            {"line": 5, "value": "beyond the code"},
            {"line": 0, "value": "zero"},
            {"line": 1.5, "value": "fraction"},
            {"line": "1", "value": "string line"},
            {"line": 1, "value": 7},
            {"value": "no line"},
            null,
            [1, "x"],
            {"line": 3.0, "value": "", "extra": "kept"},
        ])),
        [v(2, "first wins  "), v(3, ""), v(4, "last")]
    );
    // An empty block has one (empty) line.
    let empty = doc(json!([{"type": "lua_block", "attrs": {"values": [
        {"line": 1, "value": "nil"}, {"line": 2, "value": "x"}
    ]}}]));
    let Some(Block::Lua(empty)) = empty.blocks.first() else {
        panic!("lua");
    };
    assert_eq!(empty.values, [v(1, "nil")]);
}

#[test]
fn lua_lines_pair_code_with_values() {
    let lua = lua_of(
        json!({"values": [{"line": 3, "value": "6"}, {"line": 1, "value": "1"}]}),
        "a = 1\n\na * 6\n",
    );
    let lines: Vec<_> = lua.lines().collect();
    assert_eq!(
        lines,
        [
            ("a = 1", Some("1")),
            ("", None),
            ("a * 6", Some("6")),
            ("", None)
        ]
    );
}

#[test]
fn lua_values_alone_are_a_result_and_silence_the_empty_output() {
    let h = fnv1a_32_hex("1 + 2");
    let calc = lua_of(
        json!({"output": "", "values": [{"line": 1, "value": "3"}], "ran_hash": h}),
        "1 + 2",
    );
    assert!(calc.has_result() && !calc.stale);
    assert_eq!(calc.shown_output(), None, "nothing printed, values shown");
    let printed = lua_of(
        json!({"output": "hi", "values": [{"line": 1, "value": "3"}], "ran_hash": h}),
        "1 + 2",
    );
    assert_eq!(printed.shown_output().as_deref(), Some("→ hi"));
    // Values without output count as a result, so they can be outdated.
    let edited = lua_of(
        json!({"values": [{"line": 1, "value": "3"}], "ran_hash": h}),
        "1 + 3",
    );
    assert!(edited.has_result() && edited.stale);
    // Invalid values are no result.
    let bogus = lua_of(json!({"values": [{"line": 0, "value": "3"}]}), "1 + 3");
    assert!(!bogus.has_result() && !bogus.stale);
}

#[test]
fn fnv1a_hashes_utf16_code_units_like_the_editor() {
    assert_eq!(fnv1a_32_hex(""), "811c9dc5");
    assert_eq!(fnv1a_32_hex("a"), "e40c292c");
    // One astral character is two UTF-16 units.
    assert_ne!(fnv1a_32_hex("😀"), fnv1a_32_hex("\u{f600}"));
}

#[test]
fn names_round_trip() {
    for c in HighlightColor::ALL {
        assert_eq!(HighlightColor::from_name(c.name()), Some(c));
    }
    assert_eq!(HighlightColor::from_name("teal"), None);
    for k in AlertKind::ALL {
        assert_eq!(AlertKind::parse(Some(k.name())), k);
    }
    assert_eq!(AlertKind::parse(None), AlertKind::Note);
    assert_eq!(AlertKind::parse(Some("bogus")), AlertKind::Note);
}
