//! The flow engine: lays text out top-down into per-page drawing ops,
//! breaking pages and keeping blocks together.

use std::collections::HashMap;

use krilla::image::Image;

use super::alert::AlertKind;
use super::fonts::{Face, Fonts};
use super::footnotes::{note_refs, FootnoteDef, NoteItem};
use super::style::*;
use super::text::{footnote_label, Span};
use super::wrap::{line_width, Line, Seg};

pub(super) enum Op {
    Text {
        x: f32,
        y: f32,
        face: Face,
        size: f32,
        color: Rgb,
        text: String,
    },
    Rect {
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        color: Rgb,
    },
    Image {
        idx: usize,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
    },
    Link {
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        url: String,
    },
    AlertIcon {
        kind: AlertKind,
        x: f32,
        y: f32,
        size: f32,
        color: Rgb,
    },
}

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Align {
    Left,
    Center,
    Right,
}

impl Align {
    /// Where a line `line_w` wide starts within `width`.
    fn offset(self, width: f32, line_w: f32) -> f32 {
        match self {
            Align::Left => 0.0,
            Align::Center => ((width - line_w) / 2.0).max(0.0),
            Align::Right => (width - line_w).max(0.0),
        }
    }
}

/// A point in the layout to roll back to (see `Layout::keep_together_up_to`).
struct Checkpoint {
    pages: usize,
    page_len: usize,
    images: usize,
    y: f32,
    marker: Option<(String, f32)>,
    in_alert: bool,
    page_notes: Vec<Vec<NoteItem>>,
    carry: Vec<NoteItem>,
}

pub(super) struct Layout {
    pub fonts: Fonts,
    pub pages: Vec<Vec<Op>>,
    pub images: Vec<Image>,
    /// JPEG thumbnails by attachment id, for inline image references.
    pub thumbs: HashMap<String, Vec<u8>>,
    /// Index into `images` per attachment id (an image used twice is stored once).
    pub thumb_idx: HashMap<String, usize>,
    pub y: f32,
    /// List marker waiting for the next line emitted: (text, x).
    pub marker: Option<(String, f32)>,
    /// True while laying out blocks inside an `alert` node (darkens inline code bg).
    pub in_alert: bool,
    /// Referenced footnotes in document order of first reference.
    pub notes: Vec<FootnoteDef>,
    /// Maps footnote_def id -> 1-based index in `notes`.
    pub fn_map: HashMap<String, usize>,
    /// Conservative wrap indent for the widest marker in the document.
    pub note_wrap_indent: f32,
    /// Footnotes assigned to each page (in order of first reference on that page).
    pub page_notes: Vec<Vec<NoteItem>>,
    /// Footnote lines that overflowed a page's `NOTE_BUDGET` and carry forward.
    pub carry: Vec<NoteItem>,
}

impl Layout {
    pub fn new(fonts: Fonts) -> Self {
        Layout {
            fonts,
            pages: vec![Vec::new()],
            images: Vec::new(),
            thumbs: HashMap::new(),
            thumb_idx: HashMap::new(),
            y: TOP,
            marker: None,
            in_alert: false,
            notes: Vec::new(),
            fn_map: HashMap::new(),
            note_wrap_indent: 0.0,
            page_notes: vec![Vec::new()],
            carry: Vec::new(),
        }
    }

    pub fn page(&mut self) -> &mut Vec<Op> {
        self.pages.last_mut().expect("at least one page")
    }

    pub fn new_page(&mut self) {
        self.pages.push(Vec::new());
        self.page_notes.push(Vec::new());
        self.y = TOP;
        self.place_carried_notes();
    }

    /// Starts a new page unless `h` fits on this one (or it is empty anyway).
    pub fn ensure(&mut self, h: f32) {
        if self.y + h > self.bottom() && self.y > TOP {
            self.new_page();
        }
    }

    pub fn gap(&mut self, h: f32) {
        self.y += h;
    }

    fn checkpoint(&self) -> Checkpoint {
        Checkpoint {
            pages: self.pages.len(),
            page_len: self.pages.last().map_or(0, Vec::len),
            images: self.images.len(),
            y: self.y,
            marker: self.marker.clone(),
            in_alert: self.in_alert,
            page_notes: self.page_notes.clone(),
            carry: self.carry.clone(),
        }
    }

    fn rollback(&mut self, c: &Checkpoint) {
        self.pages.truncate(c.pages);
        self.page().truncate(c.page_len);
        self.images.truncate(c.images);
        self.thumb_idx.retain(|_, i| *i < c.images);
        self.y = c.y;
        self.marker = c.marker.clone();
        self.in_alert = c.in_alert;
        self.page_notes = c.page_notes.clone();
        self.carry = c.carry.clone();
    }

    /// Runs `build` so that its output starts on a fresh page if it would
    /// otherwise be split but fits one page (and is at most `max` tall);
    /// anything bigger just flows. Output that fits the rest of the page
    /// stays put. (Same rule as the terminal app's export.)
    pub fn keep_together_up_to(&mut self, max: f32, build: &dyn Fn(&mut Layout)) {
        let start = self.checkpoint();
        build(self);
        if self.pages.len() == start.pages {
            return;
        }
        self.rollback(&start);
        if self.y > TOP {
            self.new_page();
            let fresh = self.checkpoint();
            build(self);
            if self.pages.len() == fresh.pages && (self.y - TOP + self.reserved()) <= max {
                return;
            }
            self.rollback(&start);
        }
        build(self);
    }

    pub fn rect(&mut self, x: f32, y: f32, w: f32, h: f32, color: Rgb) {
        self.page().push(Op::Rect { x, y, w, h, color });
    }

    pub fn hrule(&mut self, x: f32, y: f32, w: f32) {
        self.rect(x, y, w, HAIRLINE, RULE);
    }

    pub fn vrule(&mut self, x: f32, y: f32, h: f32) {
        self.rect(x, y, HAIRLINE, h, RULE);
    }

    /// Draws the pending list marker, if any, on the baseline `base`.
    pub fn draw_marker(&mut self, base: f32, size: f32) {
        if let Some((text, x)) = self.marker.take() {
            self.page().push(Op::Text {
                x,
                y: base,
                face: Face::Regular,
                size,
                color: INK,
                text,
            });
        }
    }

    /// Draws one wrapped line with its top at `top`.
    pub fn emit_line_at(
        &mut self,
        line: &[Seg],
        x: f32,
        top: f32,
        width: f32,
        size: f32,
        align: Align,
    ) {
        let mut cx = x + align.offset(width, line_width(line));
        let base = top + size * BASELINE;
        self.draw_marker(base, size);
        let mut prev_hl: Option<Rgb> = None;
        for seg in line {
            let gap_x = cx;
            cx += seg.lead;
            let (draw_size, draw_y) = if seg.marks.sup {
                (size * SUP_SCALE, base - size * 0.34)
            } else {
                (size, base)
            };
            // Footnotes are numbered per page, known only now.
            let (text, draw_w) = match seg.marks.fn_num {
                Some(n) => {
                    let label = footnote_label(self.page_note_display_num(n));
                    let w = self.fonts.width(seg.face, &label, draw_size);
                    (label, w)
                }
                None => (seg.text.clone(), seg.w),
            };
            if let Some(bg) = seg.marks.highlight {
                let rx = highlight_start(prev_hl, bg, gap_x, cx);
                self.rect(rx, top + 0.5, (cx + draw_w) - rx, size * 1.28, bg);
            } else if seg.marks.code && self.in_alert {
                self.rect(
                    cx - 2.0,
                    top + 0.5,
                    draw_w + 4.0,
                    size * 1.28,
                    ALERT_CODE_BG,
                );
            }
            prev_hl = seg.marks.highlight;
            self.page().push(Op::Text {
                x: cx,
                y: draw_y,
                face: seg.face,
                size: draw_size,
                color: seg.color,
                text,
            });
            if let Some(url) = &seg.marks.link {
                self.rect(cx, base + 1.6, draw_w, HAIRLINE, LINK);
                self.page().push(Op::Link {
                    x: cx,
                    y: top,
                    w: draw_w,
                    h: line_height(size),
                    url: url.clone(),
                });
            }
            cx += draw_w;
        }
    }

    /// Flows wrapped lines down the page, breaking pages as needed.
    /// With `keep`, the block moves to the next page as a whole when it
    /// would otherwise be split — unless it is taller than a page.
    pub fn flow(
        &mut self,
        spans: &[Span],
        x: f32,
        width: f32,
        TextStyle { size, color }: TextStyle,
        align: Align,
        keep: bool,
    ) {
        let lines = self.fonts.wrap(spans, size, width, color);
        let line_h = line_height(size);
        let total = lines.len() as f32 * line_h;
        if keep && total <= KEEP_MAX && !self.fits_notes(total, &note_refs(&lines)) && self.y > TOP
        {
            self.new_page();
        }
        let align = rtl_aware(align, &lines);
        for (i, line) in lines.iter().enumerate() {
            let keep_n = lines_to_keep(i, lines.len());
            let group_refs = note_refs(&lines[i..(i + keep_n).min(lines.len())]);
            while !self.fits_notes(keep_n as f32 * line_h, &group_refs) && self.y > TOP {
                self.new_page();
            }
            self.register_notes(line_h, &note_refs([line]));
            let y = self.y;
            self.emit_line_at(line, x, y, width, size, align);
            self.y += line_h;
        }
    }

    /// Draws single-line text at a baseline, switching faces per run;
    /// returns its width.
    pub fn text_runs(
        &mut self,
        x: f32,
        y: f32,
        primary: Face,
        size: f32,
        color: Rgb,
        text: &str,
    ) -> f32 {
        let mut cx = x;
        for (face, t) in self.fonts.runs(primary, text) {
            let w = self.fonts.width(face, &t, size);
            self.page().push(Op::Text {
                x: cx,
                y,
                face,
                size,
                color,
                text: t,
            });
            cx += w;
        }
        cx - x
    }

    /// Section heading. `keep_h` is the height of the content that must stay
    /// on the same page as the heading (capped at a page).
    pub fn heading_rule(&mut self, title: &str, keep_h: f32) {
        let room = BOTTOM - TOP - HEADING_H;
        self.ensure(HEADING_H + keep_h.clamp(30.0, room));
        self.gap(10.0);
        self.flow(
            &[Span::bold(title)],
            MARGIN,
            CONTENT_W,
            TextStyle::new(12.0, MUTED),
            Align::Left,
            false,
        );
        self.hrule(MARGIN, self.y, CONTENT_W);
        self.gap(8.0);
    }
}

/// Adjacent runs with the same highlight form one band, spanning the gap
/// between them.
pub(super) fn highlight_start(prev: Option<Rgb>, bg: Rgb, gap_x: f32, x: f32) -> f32 {
    if prev == Some(bg) {
        gap_x
    } else {
        x
    }
}

/// A paragraph that starts in a right-to-left script is right-aligned.
fn rtl_aware(align: Align, lines: &[Line]) -> Align {
    let rtl = lines
        .first()
        .and_then(|l| l.first())
        .is_some_and(|s| s.face.rtl());
    if rtl && align == Align::Left {
        Align::Right
    } else {
        align
    }
}

/// Lines that must fit before line `i` of `n` may be drawn: no single line is
/// left alone at the top or bottom of a page.
pub(super) fn lines_to_keep(i: usize, n: usize) -> usize {
    if i == 0 || (n >= 4 && i + 2 == n) {
        n.min(2)
    } else {
        1
    }
}
