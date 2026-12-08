//! ProseMirror block nodes: paragraphs, headings, lists, quotes, and the
//! page-break planning between them.

use serde_json::Value;

use super::layout::{Align, Layout, Op};
use super::node::{attr_bool, attr_u64, content, node_type};
use super::style::*;
use super::text::{inline, Span};

/// Where blocks go: left edge, width, and body text style.
#[derive(Clone, Copy)]
pub(super) struct Frame {
    pub x: f32,
    pub w: f32,
    pub size: f32,
    pub color: Rgb,
}

impl Frame {
    /// The description's full text width.
    pub const BODY: Frame = Frame {
        x: MARGIN,
        w: CONTENT_W,
        size: BODY_SIZE,
        color: INK,
    };

    pub fn style(self) -> TextStyle {
        TextStyle::new(self.size, self.color)
    }

    pub fn indented(self, by: f32) -> Frame {
        Frame {
            x: self.x + by,
            w: self.w - by,
            ..self
        }
    }
}

/// Text never gets narrower than this through nesting.
const MIN_TEXT_W: f32 = 120.0;

/// Nesting indent that never squeezes the text below a readable width, so a
/// pathologically deep list or quote stops indenting instead of leaving the page.
pub(super) fn indent_for(width: f32, indent: f32) -> f32 {
    if width - indent >= MIN_TEXT_W {
        indent
    } else {
        0.0
    }
}

pub(super) fn heading_level(node: &Value) -> Option<u64> {
    (node_type(node) == Some("heading")).then(|| attr_u64(node, "level").unwrap_or(1))
}

/// End of the section starting at `nodes[i]`: a heading's section runs to the
/// next heading of the same or a higher level, other content to the next heading.
pub(super) fn section_end(nodes: &[Value], i: usize) -> usize {
    let level = heading_level(&nodes[i]);
    (i + 1..nodes.len())
        .find(|&j| heading_level(&nodes[j]).is_some_and(|l| level.is_none_or(|k| l <= k)))
        .unwrap_or(nodes.len())
}

fn heading_size(level: u64) -> f32 {
    match level {
        1 => 18.0,
        2 => 15.0,
        _ => 13.0,
    }
}

impl Layout {
    pub fn blocks(&mut self, nodes: &[Value], f: Frame) {
        self.blocks_inner(nodes, f, false);
    }

    /// Page breaks are planned hierarchically: a heading's whole section
    /// starts on a fresh page if it would otherwise be split and fits one
    /// page; longer sections flow, but their sub-sections get the same
    /// treatment. Every other block (paragraph, list, quote, code, table) is
    /// kept whole up to half a page. With `title_above` the first heading's
    /// section is already positioned by the caller.
    pub fn blocks_inner(&mut self, nodes: &[Value], f: Frame, title_above: bool) {
        let mut i = 0;
        while i < nodes.len() {
            if heading_level(&nodes[i]).is_some() {
                if title_above && i == 0 {
                    self.block(&nodes[i], f);
                    i += 1;
                } else {
                    let section = &nodes[i..section_end(nodes, i)];
                    self.keep_together_up_to(f32::MAX, &|l| l.blocks_inner(section, f, true));
                    i += section.len();
                }
            } else {
                let n = &nodes[i];
                self.keep_together_up_to(KEEP_MAX, &|l| l.block(n, f));
                i += 1;
            }
        }
    }

    fn block(&mut self, node: &Value, f: Frame) {
        let kids = content(node);
        match node_type(node).unwrap_or("") {
            "paragraph" => self.paragraph(kids, f),
            "heading" => self.heading(node, kids, f),
            "code_block" => self.code_block(kids, f),
            "lua_block" => self.lua_block(node, kids, f),
            "bullet_list" => self.list(node, kids, false, f),
            "ordered_list" => self.list(node, kids, true, f),
            "blockquote" => self.blockquote(kids, f),
            "alert" => self.alert(node, kids, f),
            // Its notes are drawn at the bottom of the pages referencing them.
            "footnote_list" => {}
            "table" => self.table(kids, f, attr_bool(node, "matrix").unwrap_or(false)),
            _ => self.unknown_block(node, kids, f),
        }
    }

    /// Images split the paragraph: text before, the image on its own
    /// line(s), text after.
    fn paragraph(&mut self, kids: &[Value], f: Frame) {
        let mut parts: Vec<(&[Value], Option<usize>)> = Vec::new();
        let mut start = 0;
        for (i, n) in kids.iter().enumerate() {
            if let Some(idx) = self.inline_image(n) {
                parts.push((&kids[start..i], Some(idx)));
                start = i + 1;
            }
        }
        parts.push((&kids[start..], None));
        let had_image = parts.len() > 1;
        for (nodes, img) in parts {
            self.paragraph_text(nodes, f, had_image);
            if let Some(idx) = img {
                self.place_inline_image(idx, f.x, f.w, f.size);
            }
        }
    }

    /// A run of inline nodes as wrapped text; a blank one is a gap, unless it
    /// only sits next to an image (`skip_blank`).
    fn paragraph_text(&mut self, nodes: &[Value], f: Frame, skip_blank: bool) {
        let mut spans = Vec::new();
        inline(nodes, &mut spans, false, &self.fn_map);
        if spans.iter().all(|s| s.text.trim().is_empty()) {
            if !skip_blank {
                self.gap(f.size * 0.7);
            }
        } else {
            self.flow(&spans, f.x, f.w, f.style(), Align::Left, true);
            self.gap(5.0);
        }
    }

    fn heading(&mut self, node: &Value, kids: &[Value], f: Frame) {
        let size = heading_size(attr_u64(node, "level").unwrap_or(1));
        let mut spans = Vec::new();
        inline(kids, &mut spans, true, &self.fn_map);
        // With its gaps, and at least two lines of what follows.
        self.ensure(line_height(size) + 9.0 + 2.0 * line_height(f.size));
        self.gap(4.0);
        self.flow(
            &spans,
            f.x,
            f.w,
            TextStyle::new(size, f.color),
            Align::Left,
            true,
        );
        self.gap(5.0);
    }

    fn list(&mut self, node: &Value, items: &[Value], ordered: bool, f: Frame) {
        let start = attr_u64(node, "order").unwrap_or(1);
        let inner = f.indented(indent_for(f.w, 20.0));
        for (i, item) in items.iter().enumerate() {
            let marker = if ordered {
                format!("{}.", start + i as u64)
            } else {
                BULLET.to_string()
            };
            self.marker = Some((marker, f.x + 2.0));
            self.blocks(content(item), inner);
            self.marker = None;
        }
        self.gap(2.0);
    }

    fn blockquote(&mut self, kids: &[Value], f: Frame) {
        let start = self.here();
        let inner = Frame {
            color: MUTED,
            ..f.indented(indent_for(f.w, 14.0))
        };
        self.blocks(kids, inner);
        for (page, y0, y1) in self.bands_since(start) {
            self.pages[page].push(Op::Rect {
                x: f.x + 2.0,
                y: y0,
                w: 2.5,
                h: y1 - y0 - 3.0,
                color: RULE,
            });
        }
    }

    /// Unknown nodes: their children as blocks, or else their text.
    fn unknown_block(&mut self, node: &Value, kids: &[Value], f: Frame) {
        if !kids.is_empty() {
            self.blocks(kids, f);
        } else if node.get("text").is_some() {
            let mut spans: Vec<Span> = Vec::new();
            inline(std::slice::from_ref(node), &mut spans, false, &self.fn_map);
            self.flow(&spans, f.x, f.w, f.style(), Align::Left, true);
        }
    }

    /// Current page index and position.
    pub fn here(&self) -> (usize, f32) {
        (self.pages.len() - 1, self.y)
    }

    /// The vertical band content laid out since `start` covers on each page
    /// it spans: `(page, top, bottom)`, footnote areas excluded.
    pub fn bands_since(&self, (start_page, start_y): (usize, f32)) -> Vec<(usize, f32, f32)> {
        let (end_page, end_y) = self.here();
        (start_page..=end_page)
            .filter_map(|p| {
                let y0 = if p == start_page { start_y } else { TOP };
                let y1 = if p == end_page {
                    end_y
                } else {
                    BOTTOM - Self::notes_height(&self.page_notes[p])
                };
                (y1 > y0).then_some((p, y0, y1))
            })
            .collect()
    }
}
