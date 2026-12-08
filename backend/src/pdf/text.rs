//! Styled inline text: spans from title markdown and ProseMirror inline nodes.

use std::collections::HashMap;

use super::fonts::Face;
use super::style::{highlight_rgb, Rgb};
use crate::doc::{Inline, Marks};

/// Decoration a span passes on to its laid-out segments.
#[derive(Clone, Default, PartialEq)]
pub(super) struct Decoration {
    pub code: bool,
    pub highlight: Option<Rgb>,
    pub sup: bool,
    /// 1-based footnote number of a footnote reference.
    pub fn_num: Option<usize>,
    pub link: Option<String>,
}

impl Decoration {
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
    pub marks: Decoration,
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

/// Inline content as spans; `fn_map` numbers footnote references.
pub(super) fn inline(
    nodes: &[Inline],
    out: &mut Vec<Span>,
    bold: bool,
    fn_map: &HashMap<String, usize>,
) {
    for n in nodes {
        match n {
            Inline::HardBreak => out.push(Span::plain("\n")),
            Inline::FootnoteRef(id) => out.extend(footnote_ref(id.as_deref(), fn_map)),
            // Where a picture can't be embedded (table cells, dangling or
            // undecodable references) its name stands in (ADR-0020).
            Inline::Image { alt, .. } => out.push(Span::styled(
                format!("[image: {}]", alt.as_deref().unwrap_or("")),
                bold,
                true,
            )),
            Inline::Text { text, marks } => out.push(text_span(text, marks, bold)),
        }
    }
}

/// References to footnotes that have no definition are dropped.
fn footnote_ref(id: Option<&str>, fn_map: &HashMap<String, usize>) -> Option<Span> {
    let num = *fn_map.get(id?)?;
    Some(Span {
        text: footnote_label(num),
        marks: Decoration {
            sup: true,
            fn_num: Some(num),
            ..Decoration::default()
        },
        ..Span::default()
    })
}

fn text_span(text: &str, marks: &Marks, bold: bool) -> Span {
    Span {
        marks: Decoration {
            code: marks.code,
            highlight: marks.highlight.map(highlight_rgb),
            link: marks.link.as_ref().map(|l| l.href.clone()),
            ..Decoration::default()
        },
        ..Span::styled(text, bold || marks.bold, marks.italic)
    }
}
