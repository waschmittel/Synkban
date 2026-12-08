//! Styled inline text: spans from title markdown and ProseMirror inline nodes.

use std::collections::HashMap;

use serde_json::Value;

use super::fonts::Face;
use super::node::{attr_str, content, node_type};
use super::style::{highlight_rgb, Rgb};

/// Decoration a span passes on to its laid-out segments.
#[derive(Clone, Default, PartialEq)]
pub(super) struct Marks {
    pub code: bool,
    pub highlight: Option<Rgb>,
    pub sup: bool,
    /// 1-based footnote number of a footnote reference.
    pub fn_num: Option<usize>,
    pub link: Option<String>,
}

impl Marks {
    /// Superscripts and footnote references never share a segment.
    pub fn is_raised(&self) -> bool {
        self.sup || self.fn_num.is_some()
    }
}

#[derive(Clone, Default)]
pub(super) struct Span {
    pub text: String,
    pub bold: bool,
    pub italic: bool,
    pub marks: Marks,
}

impl Span {
    pub fn plain(text: impl Into<String>) -> Self {
        Span::styled(text, false, false)
    }

    pub fn bold(text: impl Into<String>) -> Self {
        Span::styled(text, true, false)
    }

    pub fn styled(text: impl Into<String>, bold: bool, italic: bool) -> Self {
        Span {
            text: text.into(),
            bold,
            italic,
            ..Span::default()
        }
    }

    pub fn face(&self) -> Face {
        match (self.marks.code, self.bold, self.italic) {
            (true, _, _) => Face::Mono,
            (_, true, true) => Face::BoldItalic,
            (_, true, false) => Face::Bold,
            (_, false, true) => Face::Italic,
            _ => Face::Regular,
        }
    }
}

/// How footnote `n` is referenced in the text and listed at the page bottom.
pub(super) fn footnote_label(n: usize) -> String {
    format!("[{n}]")
}

/// `**bold**` / `*italic*` markdown as used by card titles and labels. An
/// unmatched marker stays literal.
pub(super) fn parse_md(s: &str, bold: bool, italic: bool, out: &mut Vec<Span>) {
    let mut plain = String::new();
    let mut rest = s;
    'scan: while let Some(c) = rest.chars().next() {
        for (marker, b, i) in [("***", true, true), ("**", true, false), ("*", false, true)] {
            let Some(after) = rest.strip_prefix(marker) else {
                continue;
            };
            let Some(end) = after.find(marker).filter(|&e| e > 0) else {
                continue;
            };
            push_plain(&mut plain, bold, italic, out);
            parse_md(&after[..end], bold || b, italic || i, out);
            rest = &after[end + marker.len()..];
            continue 'scan;
        }
        plain.push(c);
        rest = &rest[c.len_utf8()..];
    }
    push_plain(&mut plain, bold, italic, out);
}

fn push_plain(plain: &mut String, bold: bool, italic: bool, out: &mut Vec<Span>) {
    if !plain.is_empty() {
        out.push(Span::styled(std::mem::take(plain), bold, italic));
    }
}

/// Title markdown without its markers.
pub(super) fn plain_md(s: &str) -> String {
    let mut spans = Vec::new();
    parse_md(s, false, false, &mut spans);
    spans.into_iter().map(|s| s.text).collect()
}

/// ProseMirror inline nodes as spans; `fn_map` numbers footnote references.
pub(super) fn inline(
    nodes: &[Value],
    out: &mut Vec<Span>,
    bold: bool,
    fn_map: &HashMap<String, usize>,
) {
    for n in nodes {
        match node_type(n) {
            Some("hard_break") => out.push(Span::plain("\n")),
            Some("footnote_ref") => out.extend(footnote_ref(n, fn_map)),
            // Where a picture can't be embedded (table cells, dangling or
            // undecodable references) its name stands in (ADR-0020).
            Some("image") => out.push(Span::styled(
                format!("[image: {}]", attr_str(n, "alt").unwrap_or("")),
                bold,
                true,
            )),
            _ => out.extend(text_span(n, bold)),
        }
    }
}

/// Inline content of each paragraph of a block (footnote, table cell).
pub(super) fn paragraphs(block: &Value) -> impl Iterator<Item = &[Value]> {
    content(block).iter().map(content)
}

/// References to footnotes that have no definition are dropped.
fn footnote_ref(node: &Value, fn_map: &HashMap<String, usize>) -> Option<Span> {
    let num = *fn_map.get(attr_str(node, "id")?)?;
    Some(Span {
        text: footnote_label(num),
        marks: Marks {
            sup: true,
            fn_num: Some(num),
            ..Marks::default()
        },
        ..Span::default()
    })
}

fn text_span(node: &Value, bold: bool) -> Option<Span> {
    let mut span = Span::styled(node.get("text").and_then(Value::as_str)?, bold, false);
    for mark in node
        .get("marks")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        apply_mark(&mut span, mark);
    }
    Some(span)
}

fn apply_mark(span: &mut Span, mark: &Value) {
    match node_type(mark) {
        Some("strong") => span.bold = true,
        Some("em") => span.italic = true,
        Some("code") => span.marks.code = true,
        Some("highlight") => span.marks.highlight = attr_str(mark, "color").and_then(highlight_rgb),
        Some("link") => {
            span.marks.link = attr_str(mark, "href")
                .filter(|u| is_safe_url(u))
                .map(str::to_string)
        }
        _ => {}
    }
}

/// Only links a PDF viewer may open without surprises stay links; the rest
/// (`javascript:`, `file:`, relative paths…) print as plain text.
fn is_safe_url(u: &str) -> bool {
    ["http://", "https://", "mailto:"]
        .iter()
        .any(|p| u.len() > p.len() && u[..p.len()].eq_ignore_ascii_case(p))
}
