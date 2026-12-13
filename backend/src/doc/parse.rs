//! Lenient ProseMirror JSON → typed model. The only place that reads
//! description JSON for rendering; every fallback the renderers rely on lives
//! here.

use serde_json::Value;

use super::*;

fn kind(v: &Value) -> Option<&str> {
    v.get("type").and_then(Value::as_str)
}

/// A node's children; none when absent or not an array.
fn children(v: &Value) -> &[Value] {
    v.get("content")
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

fn attr<'a>(v: &'a Value, name: &str) -> Option<&'a Value> {
    v.get("attrs")?.get(name)
}

fn attr_str<'a>(v: &'a Value, name: &str) -> Option<&'a str> {
    attr(v, name).and_then(Value::as_str)
}

fn attr_string(v: &Value, name: &str) -> Option<String> {
    attr_str(v, name).map(str::to_string)
}

fn attr_u64(v: &Value, name: &str) -> Option<u64> {
    attr(v, name).and_then(Value::as_u64)
}

pub(super) fn doc(v: &Value) -> Doc {
    let nodes = children(v);
    // Like the editor, definitions come from the trailing list only.
    let (body, list) = match nodes.split_last() {
        Some((last, rest)) if kind(last) == Some("footnote_list") => (rest, Some(last)),
        _ => (nodes, None),
    };
    let blocks = blocks(body);
    let footnotes = numbered(&blocks, list.map(definitions).unwrap_or_default());
    Doc { blocks, footnotes }
}

fn blocks(nodes: &[Value]) -> Vec<Block> {
    nodes.iter().map(block).collect()
}

fn block(v: &Value) -> Block {
    let kids = children(v);
    match kind(v).unwrap_or("") {
        "paragraph" => Block::Paragraph(inlines(kids)),
        "heading" => Block::Heading {
            level: attr_u64(v, "level").unwrap_or(1),
            content: inlines(kids),
        },
        "code_block" => Block::CodeBlock(text_of(kids)),
        "lua_block" => Block::Lua(lua(v)),
        "bullet_list" => Block::BulletList(items(kids)),
        "ordered_list" => Block::OrderedList {
            start: attr_u64(v, "order").unwrap_or(1),
            items: items(kids),
        },
        "blockquote" => Block::Blockquote(blocks(kids)),
        "alert" => Block::Alert {
            kind: AlertKind::parse(attr_str(v, "kind")),
            content: blocks(kids),
        },
        "table" => Block::Table(Table {
            matrix: attr(v, "matrix").and_then(Value::as_bool).unwrap_or(false),
            rows: kids
                .iter()
                .map(|r| children(r).iter().map(cell).collect())
                .collect(),
        }),
        "footnote_list" => Block::FootnoteList,
        _ if !kids.is_empty() => Block::Unknown(blocks(kids)),
        _ if v.get("text").is_some() => Block::Loose(inline(v)),
        _ => Block::Unknown(Vec::new()),
    }
}

/// Any child counts as a list item.
fn items(nodes: &[Value]) -> Vec<Vec<Block>> {
    nodes.iter().map(|item| blocks(children(item))).collect()
}

/// Any child of a row counts as a cell.
fn cell(v: &Value) -> Cell {
    let span = |name| attr_u64(v, name).unwrap_or(1);
    Cell {
        header: kind(v) == Some("table_header"),
        colspan: span("colspan"),
        rowspan: span("rowspan"),
        align: attr_str(v, "align").and_then(CellAlign::parse),
        blocks: blocks(children(v)),
        paragraphs: paragraphs(v),
    }
}

/// Each child's inline content, whatever the child's type.
fn paragraphs(v: &Value) -> Vec<Vec<Inline>> {
    children(v).iter().map(|p| inlines(children(p))).collect()
}

/// The concatenated text of the nodes (code), ignoring everything else.
fn text_of(nodes: &[Value]) -> String {
    nodes
        .iter()
        .filter_map(|n| n.get("text").and_then(Value::as_str))
        .collect()
}

fn lua(v: &Value) -> LuaBlock {
    let code = text_of(children(v));
    let output = attr_string(v, "output");
    let error = attr_string(v, "error");
    let values = lua_values(attr(v, "values"), code.split('\n').count());
    let has_result = output.is_some() || error.is_some() || !values.is_empty();
    let stale = has_result && attr_str(v, "ran_hash") != Some(fnv1a_32_hex(&code).as_str());
    LuaBlock {
        code,
        output,
        error,
        values,
        stale,
    }
}

/// Entries without an integer `line` in `1..=lines` or a string `value` are
/// dropped (other keys ignored), the first per line wins, line breaks in a
/// value become spaces.
fn lua_values(v: Option<&Value>, lines: usize) -> Vec<LuaValue> {
    let mut by_line = std::collections::BTreeMap::new();
    for e in v.and_then(Value::as_array).into_iter().flatten() {
        let line = e
            .get("line")
            .and_then(Value::as_f64)
            .filter(|n| n.fract() == 0.0 && (1.0..=lines as f64).contains(n));
        if let (Some(line), Some(value)) = (line, e.get("value").and_then(Value::as_str)) {
            by_line
                .entry(line as usize)
                .or_insert_with(|| value.replace(['\r', '\n'], " "));
        }
    }
    by_line
        .into_iter()
        .map(|(line, value)| LuaValue { line, value })
        .collect()
}

/// Inline nodes that aren't valid (non-string text, no text at all) are
/// dropped.
fn inlines(nodes: &[Value]) -> Vec<Inline> {
    nodes.iter().filter_map(inline).collect()
}

fn inline(v: &Value) -> Option<Inline> {
    Some(match kind(v) {
        Some("hard_break") => Inline::HardBreak,
        Some("footnote_ref") => Inline::FootnoteRef(attr_string(v, "id")),
        Some("image") => Inline::Image {
            att: attr_string(v, "att"),
            alt: attr_string(v, "alt"),
        },
        _ => Inline::Text {
            text: v.get("text")?.as_str()?.to_string(),
            marks: marks(v.get("marks")),
        },
    })
}

fn marks(v: Option<&Value>) -> Marks {
    let mut m = Marks::default();
    for mark in v.and_then(Value::as_array).into_iter().flatten() {
        match kind(mark) {
            Some("strong") => m.bold = true,
            Some("em") => m.italic = true,
            Some("code") => m.code = true,
            Some("highlight") => {
                m.highlight = attr_str(mark, "color").and_then(HighlightColor::from_name)
            }
            Some("link") => {
                m.link = attr_str(mark, "href")
                    .filter(|h| is_safe_href(h))
                    .map(|href| Link {
                        href: href.to_string(),
                        title: attr_string(mark, "title"),
                    })
            }
            _ => {}
        }
    }
    m
}

/// `footnote_def`s with an id, first one per id.
fn definitions(list: &Value) -> Vec<Footnote> {
    let mut defs: Vec<Footnote> = Vec::new();
    for def in children(list) {
        if kind(def) != Some("footnote_def") {
            continue;
        }
        if let Some(id) = attr_str(def, "id").filter(|id| !defs.iter().any(|d| d.id == *id)) {
            defs.push(Footnote {
                id: id.to_string(),
                paragraphs: paragraphs(def),
            });
        }
    }
    defs
}

/// The definitions `blocks` reference, in order of first reference.
fn numbered(blocks: &[Block], mut defs: Vec<Footnote>) -> Vec<Footnote> {
    let mut ids = Vec::new();
    refs(blocks, &mut ids);
    let mut out = Vec::new();
    for id in ids {
        if let Some(i) = defs.iter().position(|d| d.id == id) {
            out.push(defs.remove(i));
        }
    }
    out
}

/// Footnote references in document order, where renderers show them: not in
/// code, nor in a matrix's (never shown) corner.
fn refs<'a>(blocks: &'a [Block], out: &mut Vec<&'a str>) {
    for b in blocks {
        match b {
            Block::Paragraph(content) | Block::Heading { content, .. } => inline_refs(content, out),
            Block::Loose(Some(n)) => inline_refs(std::slice::from_ref(n), out),
            Block::BulletList(items) | Block::OrderedList { items, .. } => {
                items.iter().for_each(|item| refs(item, out))
            }
            Block::Blockquote(content) | Block::Alert { content, .. } | Block::Unknown(content) => {
                refs(content, out)
            }
            Block::Table(t) => {
                for (ri, row) in t.rows.iter().enumerate() {
                    for (ci, cell) in row.iter().enumerate() {
                        if !(t.matrix && ri == 0 && ci == 0) {
                            refs(&cell.blocks, out);
                        }
                    }
                }
            }
            Block::CodeBlock(_) | Block::Lua(_) | Block::FootnoteList | Block::Loose(None) => {}
        }
    }
}

fn inline_refs<'a>(nodes: &'a [Inline], out: &mut Vec<&'a str>) {
    for n in nodes {
        if let Inline::FootnoteRef(Some(id)) = n {
            out.push(id);
        }
    }
}
