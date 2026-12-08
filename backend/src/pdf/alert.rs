//! Alert callout blocks (ADR-0031): tinted box, accent bar, icon and label.

use krilla::geom::PathBuilder;
use krilla::surface::Surface;
use serde_json::Value;

use super::blocks::{indent_for, Frame};
use super::fonts::Face;
use super::layout::{Layout, Op};
use super::node::attr_str;
use super::render::{fill, stroke};
use super::style::*;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum AlertKind {
    Note,
    Tip,
    Important,
    Warning,
    Caution,
}

impl AlertKind {
    fn from_str(s: &str) -> Self {
        match s {
            "tip" => Self::Tip,
            "important" => Self::Important,
            "warning" => Self::Warning,
            "caution" => Self::Caution,
            _ => Self::Note,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Note => "Note",
            Self::Tip => "Tip",
            Self::Important => "Important",
            Self::Warning => "Warning",
            Self::Caution => "Caution",
        }
    }

    /// GitHub light theme accent colors (aligned with `../tct`).
    fn color(self) -> Rgb {
        match self {
            Self::Note => [9, 105, 218],
            Self::Tip => [26, 127, 55],
            Self::Important => [130, 80, 223],
            Self::Warning => [154, 103, 0],
            Self::Caution => [207, 34, 46],
        }
    }

    /// Soft 7% tint on white paper for the alert box background.
    fn bg(self) -> Rgb {
        let [r, g, b] = self.color();
        let mix = |c: u8| ((u16::from(c) * 7 + 255 * 93) / 100) as u8;
        [mix(r), mix(g), mix(b)]
    }
}

const PAD_TOP: f32 = 6.0;
const HEADER_H: f32 = 15.0;
const ICON_SIZE: f32 = 10.5;
const ACCENT_W: f32 = 3.0;

impl Layout {
    pub fn alert(&mut self, node: &Value, kids: &[Value], f: Frame) {
        let kind = AlertKind::from_str(attr_str(node, "kind").unwrap_or("note"));
        let pad_left = indent_for(f.w, 13.0);
        let pad_right = 8.0_f32.min((f.w - pad_left) / 4.0).max(0.0);
        // Keep the alert header together with at least the first body line.
        self.ensure(PAD_TOP + HEADER_H + line_height(f.size) + 4.0);
        let start = self.here();
        let start_op = self.page().len();

        self.y += PAD_TOP;
        self.alert_header(kind, f.x + pad_left, f.size);
        self.y += HEADER_H;
        let body = Frame {
            x: f.x + pad_left,
            w: (f.w - pad_left - pad_right).max(20.0),
            size: f.size,
            color: INK,
        };
        let outer_in_alert = std::mem::replace(&mut self.in_alert, true);
        self.blocks(kids, body);
        self.in_alert = outer_in_alert;
        self.y += 2.0;

        for (page, y0, y1) in self.bands_since(start) {
            // Behind everything drawn since the alert started.
            let at = if page == start.0 { start_op } else { 0 };
            let background = [
                Op::Rect {
                    x: f.x,
                    y: y0,
                    w: f.w,
                    h: y1 - y0,
                    color: kind.bg(),
                },
                Op::Rect {
                    x: f.x,
                    y: y0,
                    w: ACCENT_W,
                    h: y1 - y0,
                    color: kind.color(),
                },
            ];
            self.pages[page].splice(at..at, background);
        }
        self.gap(6.0);
    }

    fn alert_header(&mut self, kind: AlertKind, x: f32, size: f32) {
        let y = self.y;
        self.page().push(Op::AlertIcon {
            kind,
            x,
            y: y + 0.5,
            size: ICON_SIZE,
            color: kind.color(),
        });
        self.text_runs(
            x + ICON_SIZE + 4.5,
            y + 9.5,
            Face::Bold,
            size * 0.95,
            kind.color(),
            kind.label(),
        );
    }
}

/// Bézier control point distance for a quarter circle, relative to the radius.
const KAPPA: f32 = 0.552_284_8;

fn circle(pb: &mut PathBuilder, (cx, cy): (f32, f32), r: f32) {
    let c = r * KAPPA;
    pb.move_to(cx, cy - r);
    pb.cubic_to(cx + c, cy - r, cx + r, cy - c, cx + r, cy);
    pb.cubic_to(cx + r, cy + c, cx + c, cy + r, cx, cy + r);
    pb.cubic_to(cx - c, cy + r, cx - r, cy + c, cx - r, cy);
    pb.cubic_to(cx - r, cy - c, cx - c, cy - r, cx, cy - r);
    pb.close();
}

fn polygon(pb: &mut PathBuilder, points: &[(f32, f32)]) {
    pb.move_to(points[0].0, points[0].1);
    for p in &points[1..] {
        pb.line_to(p.0, p.1);
    }
    pb.close();
}

fn segment(pb: &mut PathBuilder, a: (f32, f32), b: (f32, f32)) {
    pb.move_to(a.0, a.1);
    pb.line_to(b.0, b.1);
}

/// The "i" / "!" inside an icon, on the 16-unit grid at x = 8: stem from
/// `top` to `bottom`, and a dot.
struct Glyph {
    top: f32,
    bottom: f32,
    dot: f32,
}

impl AlertKind {
    fn glyph(self) -> Option<Glyph> {
        let (top, bottom, dot) = match self {
            Self::Note => (7.4, 11.6, 4.9),
            Self::Tip => return None,
            Self::Important => (4.2, 7.6, 9.4),
            Self::Warning => (5.6, 9.4, 11.4),
            Self::Caution => (4.6, 8.8, 11.2),
        };
        Some(Glyph { top, bottom, dot })
    }
}

/// Draws a crisp 16×16 vector alert icon scaled to `size` at `(x, y)`.
pub(super) fn draw_alert_icon(
    s: &mut Surface<'_>,
    kind: AlertKind,
    x: f32,
    y: f32,
    size: f32,
    color: Rgb,
) {
    let k = size / 16.0;
    let pt = |px: f32, py: f32| (x + px * k, y + py * k);

    let mut outline = PathBuilder::new();
    match kind {
        AlertKind::Note => circle(&mut outline, pt(8.0, 8.0), 6.75 * k),
        AlertKind::Tip => {
            // Lightbulb and base bars.
            let (p0, p1, p2, p3, p4) = (
                pt(5.5, 10.6),
                pt(3.4, 8.6),
                pt(3.4, 3.0),
                pt(8.0, 1.4),
                pt(12.6, 3.0),
            );
            let (p5, p6) = (pt(12.6, 8.6), pt(10.5, 10.6));
            outline.move_to(p0.0, p0.1);
            outline.cubic_to(p1.0, p1.1, p2.0, p2.1, p3.0, p3.1);
            outline.cubic_to(p4.0, p4.1, p5.0, p5.1, p6.0, p6.1);
            segment(&mut outline, pt(6.0, 12.6), pt(10.0, 12.6));
            segment(&mut outline, pt(6.6, 14.6), pt(9.4, 14.6));
        }
        // Speech bubble.
        AlertKind::Important => polygon(
            &mut outline,
            &[
                pt(2.0, 1.8),
                pt(14.0, 1.8),
                pt(14.0, 11.4),
                pt(7.2, 11.4),
                pt(3.8, 14.4),
                pt(3.8, 11.4),
                pt(2.0, 11.4),
            ],
        ),
        AlertKind::Warning => polygon(&mut outline, &[pt(8.0, 1.6), pt(14.6, 13.8), pt(1.4, 13.8)]),
        // Octagon.
        AlertKind::Caution => polygon(
            &mut outline,
            &[
                pt(5.2, 1.4),
                pt(10.8, 1.4),
                pt(14.6, 5.2),
                pt(14.6, 10.8),
                pt(10.8, 14.6),
                pt(5.2, 14.6),
                pt(1.4, 10.8),
                pt(1.4, 5.2),
            ],
        ),
    }
    let glyph = kind.glyph();
    if let Some(g) = &glyph {
        segment(&mut outline, pt(8.0, g.top), pt(8.0, g.bottom));
    }

    if let Some(path) = outline.finish() {
        s.set_fill(None);
        s.set_stroke(Some(stroke(color, (1.35 * k).max(0.75))));
        s.draw_path(&path);
        s.set_stroke(None);
    }

    if let Some(g) = glyph {
        let mut dot = PathBuilder::new();
        circle(&mut dot, pt(8.0, g.dot), 0.9 * k);
        if let Some(path) = dot.finish() {
            s.set_fill(Some(fill(color)));
            s.draw_path(&path);
        }
    }
}
