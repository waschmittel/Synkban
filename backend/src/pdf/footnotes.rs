//! Numbered footnotes (ADR-0030): each page reserves room at its bottom for
//! the notes first referenced on it (numbered per page, at most
//! `NOTE_BUDGET` tall); what doesn't fit carries over to the next page.

use std::collections::HashMap;

use serde_json::Value;

use super::fonts::Face;
use super::layout::{highlight_start, Layout, Op};
use super::node::{attr_str, content, node_type};
use super::style::*;
use super::text::{footnote_label, inline, paragraphs, Span};
use super::wrap::{Line, Seg};

#[derive(Clone)]
pub(super) struct FootnoteDef {
    paragraphs: Vec<Vec<Span>>,
}

#[derive(Clone)]
pub(super) struct NoteItem {
    /// 1-based index into `Layout.notes`.
    num: usize,
    lines: Vec<Line>,
    /// Continuation carried from the previous page (marker is not repeated).
    cont: bool,
}

/// Footnote numbers referenced on `lines`, in order.
pub(super) fn note_refs<'a>(lines: impl IntoIterator<Item = &'a Line>) -> Vec<usize> {
    lines
        .into_iter()
        .flatten()
        .filter_map(|s| s.marks.fn_num)
        .collect()
}

impl Layout {
    /// Numbers the footnotes `body` references by first reference and
    /// collects their text from the trailing `footnote_list`.
    pub fn load_footnotes(&mut self, list: Option<&Value>, body: &[Value]) {
        let defs = footnote_defs(list);
        // Footnotes don't reference footnotes.
        let no_refs = HashMap::new();
        for (i, id) in referenced(body, &defs).into_iter().enumerate() {
            let paragraphs = paragraphs(defs[id.as_str()])
                .map(|p| {
                    let mut spans = Vec::new();
                    inline(p, &mut spans, false, &no_refs);
                    spans
                })
                .collect();
            self.fn_map.insert(id, i + 1);
            self.notes.push(FootnoteDef { paragraphs });
        }
        if !self.notes.is_empty() {
            let widest = footnote_label(self.notes.len());
            let w = self.fonts.width(Face::Regular, &widest, NOTE_MARKER_SIZE);
            self.note_wrap_indent = marker_indent(w);
        }
    }

    pub fn notes_height(items: &[NoteItem]) -> f32 {
        if items.is_empty() {
            return 0.0;
        }
        let lines: usize = items.iter().map(|i| i.lines.len()).sum();
        NOTE_GAP + lines as f32 * NOTE_LINE + (items.len() - 1) as f32 * NOTE_BETWEEN
    }

    /// Space above a note: the separator gap for the page's first one.
    fn note_head(first: bool) -> f32 {
        if first {
            NOTE_GAP
        } else {
            NOTE_BETWEEN
        }
    }

    fn lines_fitting(height: f32) -> usize {
        (height / NOTE_LINE).floor().max(0.0) as usize
    }

    fn page_items(&self) -> &[NoteItem] {
        self.page_notes.last().expect("at least one page")
    }

    /// Height of this page's footnote area so far.
    pub fn reserved(&self) -> f32 {
        Self::notes_height(self.page_items())
    }

    /// Bottom of the text area on this page, above its footnotes.
    pub fn bottom(&self) -> f32 {
        BOTTOM - self.reserved()
    }

    fn note_lines(&self, num: usize) -> Vec<Line> {
        let width = CONTENT_W - self.note_wrap_indent;
        self.notes[num - 1]
            .paragraphs
            .iter()
            .flat_map(|spans| self.fonts.wrap(spans, NOTE_SIZE, width, INK))
            .collect()
    }

    /// Of the footnotes `nums`, those not yet listed on this page.
    fn new_notes(&self, nums: &[usize]) -> Vec<usize> {
        let shown = self.page_items();
        let mut new = Vec::new();
        for &n in nums {
            if !new.contains(&n) && !shown.iter().any(|i| !i.cont && i.num == n) {
                new.push(n);
            }
        }
        new
    }

    /// Footnote `fn_num`'s number on this page.
    pub fn page_note_display_num(&self, fn_num: usize) -> usize {
        self.page_items()
            .iter()
            .filter(|i| !i.cont)
            .position(|i| i.num == fn_num)
            .map_or(fn_num, |k| k + 1)
    }

    /// Whether content `height` tall fits on this page together with the
    /// footnotes it references (in full, within `NOTE_BUDGET`).
    pub fn fits_notes(&self, height: f32, nums: &[usize]) -> bool {
        let new = self.new_notes(nums);
        let mut extra = 0.0;
        if !new.is_empty() {
            let mut first = self.page_items().is_empty();
            for &n in &new {
                extra += Self::note_head(first) + self.note_lines(n).len() as f32 * NOTE_LINE;
                first = false;
            }
            if self.reserved() + extra > NOTE_BUDGET {
                return false;
            }
        }
        self.y + height + self.reserved() + extra <= BOTTOM
    }

    /// Lists the footnotes `nums` on this page below content `height` tall;
    /// lines that don't fit carry over.
    pub fn register_notes(&mut self, height: f32, nums: &[usize]) {
        for num in self.new_notes(nums) {
            let page = self.page_items();
            let used = Self::notes_height(page);
            let free = (BOTTOM - self.y - height - used).min(NOTE_BUDGET - used);
            let room = Self::lines_fitting(free - Self::note_head(page.is_empty()));
            let mut lines = self.note_lines(num);
            let rest = lines.split_off(room.min(lines.len()));
            let placed = !lines.is_empty();
            if placed {
                self.page_notes
                    .last_mut()
                    .expect("at least one page")
                    .push(NoteItem {
                        num,
                        lines,
                        cont: false,
                    });
            }
            if !rest.is_empty() {
                self.carry.push(NoteItem {
                    num,
                    lines: rest,
                    cont: placed,
                });
            }
        }
    }

    /// Fills a fresh page's footnote area with carried-over lines.
    pub fn place_carried_notes(&mut self) {
        let page = self.page_notes.last_mut().expect("at least one page");
        while !self.carry.is_empty() {
            let used = Self::notes_height(page);
            let room = Self::lines_fitting(NOTE_BUDGET - used - Self::note_head(page.is_empty()));
            if room == 0 {
                break;
            }
            let mut item = self.carry.remove(0);
            let rest = item.lines.split_off(room.min(item.lines.len()));
            if !rest.is_empty() {
                self.carry.insert(
                    0,
                    NoteItem {
                        num: item.num,
                        lines: rest,
                        cont: true,
                    },
                );
            }
            page.push(item);
        }
    }

    /// Flushes carried footnotes onto new pages, then draws each page's
    /// footnote area above the footer.
    pub fn finish_notes(&mut self) {
        while !self.carry.is_empty() {
            self.new_page();
        }
        let page_notes = std::mem::take(&mut self.page_notes);
        for (page, mut items) in page_notes.into_iter().enumerate() {
            if items.is_empty() {
                continue;
            }
            // Carried continuations first, then this page's notes in order of
            // first reference on this page (numbered 1, 2, ... per page).
            items.sort_by_key(|i| !i.cont);
            let ops = self.note_area(&items);
            self.pages[page].extend(ops);
        }
    }

    fn note_area(&self, items: &[NoteItem]) -> Vec<Op> {
        let top = BOTTOM - Self::notes_height(items);
        let indent = self.note_indent(items.iter().filter(|i| !i.cont).count());
        let mut ops = vec![Op::Rect {
            x: MARGIN,
            y: top + 2.0,
            w: CONTENT_W / 4.0,
            h: HAIRLINE,
            color: MUTED,
        }];
        let mut y = top + NOTE_GAP;
        let mut num = 0;
        for (k, item) in items.iter().enumerate() {
            if k > 0 {
                y += NOTE_BETWEEN;
            }
            if !item.cont {
                num += 1;
                ops.push(note_marker(num, y));
            }
            for line in &item.lines {
                note_line(&mut ops, line, MARGIN + indent, y);
                y += NOTE_LINE;
            }
        }
        ops
    }

    /// Text indent for `count` numbered notes: past the widest marker.
    fn note_indent(&self, count: usize) -> f32 {
        let widest = (1..=count)
            .map(|k| {
                self.fonts
                    .width(Face::Regular, &footnote_label(k), NOTE_MARKER_SIZE)
            })
            .fold(0.0, f32::max);
        marker_indent(widest)
    }
}

/// Note text starts past a marker column `w` wide, at most a third in.
fn marker_indent(w: f32) -> f32 {
    (w + NOTE_MARKER_GAP).min(CONTENT_W / 3.0)
}

/// Marker raised like the reference in the body text.
fn note_marker(num: usize, top: f32) -> Op {
    Op::Text {
        x: MARGIN,
        y: top + NOTE_SIZE * BASELINE - (BODY_SIZE - NOTE_SIZE) * 0.8,
        face: Face::Regular,
        size: NOTE_MARKER_SIZE,
        color: BLACK,
        text: footnote_label(num),
    }
}

fn note_line(ops: &mut Vec<Op>, line: &[Seg], x: f32, top: f32) {
    let base = top + NOTE_SIZE * BASELINE;
    let mut cx = x;
    let mut prev_hl: Option<Rgb> = None;
    for seg in line {
        let gap_x = cx;
        cx += seg.lead;
        if let Some(bg) = seg.marks.highlight {
            let rx = highlight_start(prev_hl, bg, gap_x, cx);
            ops.push(Op::Rect {
                x: rx,
                y: top + 0.5,
                w: (cx + seg.w) - rx,
                h: NOTE_SIZE * 1.25,
                color: bg,
            });
        }
        prev_hl = seg.marks.highlight;
        ops.push(Op::Text {
            x: cx,
            y: base,
            face: seg.face,
            size: NOTE_SIZE,
            color: seg.color,
            text: seg.text.clone(),
        });
        if let Some(url) = &seg.marks.link {
            ops.push(Op::Rect {
                x: cx,
                y: base + 1.4,
                w: seg.w,
                h: 0.5,
                color: LINK,
            });
            ops.push(Op::Link {
                x: cx,
                y: top,
                w: seg.w,
                h: NOTE_LINE,
                url: url.clone(),
            });
        }
        cx += seg.w;
    }
}

/// `footnote_def` nodes of the `footnote_list` by id (first one wins).
fn footnote_defs(list: Option<&Value>) -> HashMap<&str, &Value> {
    let mut defs = HashMap::new();
    for def in list.map_or(&[][..], content) {
        if node_type(def) == Some("footnote_def") {
            if let Some(id) = attr_str(def, "id") {
                defs.entry(id).or_insert(def);
            }
        }
    }
    defs
}

/// Ids of defined footnotes in order of first reference in `body`.
fn referenced(body: &[Value], defs: &HashMap<&str, &Value>) -> Vec<String> {
    fn walk(node: &Value, defs: &HashMap<&str, &Value>, out: &mut Vec<String>) {
        match node_type(node) {
            Some("footnote_list") => return,
            Some("footnote_ref") => {
                if let Some(id) = attr_str(node, "id") {
                    if defs.contains_key(id) && !out.iter().any(|x| x == id) {
                        out.push(id.to_string());
                    }
                }
                return;
            }
            _ => {}
        }
        for child in content(node) {
            walk(child, defs, out);
        }
    }
    let mut out = Vec::new();
    for node in body {
        walk(node, defs, &mut out);
    }
    out
}
