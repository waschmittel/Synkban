//! Page geometry, type sizes and colours.

use crate::doc::HighlightColor;

pub(super) const PAGE_W: f32 = 595.0;
pub(super) const PAGE_H: f32 = 842.0;
pub(super) const MARGIN: f32 = 50.0;
pub(super) const TOP: f32 = 50.0;
pub(super) const BOTTOM: f32 = PAGE_H - 62.0;
pub(super) const CONTENT_W: f32 = PAGE_W - 2.0 * MARGIN;

/// Blocks up to this tall (half the text area of a page) are kept whole on one
/// page; bigger ones split. Inline pictures are at most this high.
pub(super) const KEEP_MAX: f32 = (BOTTOM - TOP) / 2.0;
pub(super) const MAX_IMAGE_H: f32 = KEEP_MAX;
/// Space a section heading takes: gap, 12pt line, rule, gap.
pub(super) const HEADING_H: f32 = 36.0;

/// Line height and baseline (from the line's top), relative to the font size.
pub(super) const LINE_SPACING: f32 = 1.4;
pub(super) const BASELINE: f32 = 1.05;
/// Thickness of rules, table borders and link underlines.
pub(super) const HAIRLINE: f32 = 0.6;
pub(super) const CODE_SIZE: f32 = 9.0;
pub(super) const BULLET: &str = "\u{2022}";

/// Footnote area metrics (aligned with tct's PDF renderer).
pub(super) const BODY_SIZE: f32 = 10.5;
pub(super) const NOTE_SIZE: f32 = 8.5;
pub(super) const NOTE_LINE: f32 = 11.5;
pub(super) const NOTE_GAP: f32 = 12.0;
pub(super) const NOTE_BETWEEN: f32 = 4.0;
pub(super) const NOTE_MARKER_GAP: f32 = 4.0;
pub(super) const NOTE_BUDGET: f32 = (BOTTOM - TOP) / 2.0;
pub(super) const SUP_SCALE: f32 = 0.68;
pub(super) const NOTE_MARKER_SIZE: f32 = BODY_SIZE * SUP_SCALE;

pub(super) type Rgb = [u8; 3];
pub(super) const BLACK: Rgb = [0x00, 0x00, 0x00];
pub(super) const WHITE: Rgb = [0xff, 0xff, 0xff];
pub(super) const INK: Rgb = [0x1f, 0x23, 0x28];
pub(super) const MUTED: Rgb = [0x6b, 0x72, 0x80];
pub(super) const LINK: Rgb = [0x00, 0x55, 0xaa];
pub(super) const RULE: Rgb = [0xd0, 0xd4, 0xda];
pub(super) const CODE_BG: Rgb = [0xf1, 0xf3, 0xf5];
pub(super) const ALERT_CODE_BG: Rgb = [0xd6, 0xde, 0xe7];
pub(super) const HEAD_BG: Rgb = [0xe9, 0xec, 0xef];
pub(super) const ERROR: Rgb = [0xb9, 0x1c, 0x1c];
/// Chip colour for a label whose colour doesn't parse.
const UNKNOWN_LABEL: Rgb = [0xdd, 0xdd, 0xdd];

#[derive(Clone, Copy)]
pub(super) struct TextStyle {
    pub size: f32,
    pub color: Rgb,
}

impl TextStyle {
    pub const fn new(size: f32, color: Rgb) -> Self {
        TextStyle { size, color }
    }
}

pub(super) fn line_height(size: f32) -> f32 {
    size * LINE_SPACING
}

/// Print-friendly pastel RGB for each `highlight` mark color (ADR-0031).
pub(super) fn highlight_rgb(color: HighlightColor) -> Rgb {
    match color {
        HighlightColor::Yellow => [0xfe, 0xf0, 0x8a],
        HighlightColor::Orange => [0xfe, 0xd7, 0xaa],
        HighlightColor::Red => [0xfe, 0xca, 0xca],
        HighlightColor::Pink => [0xfb, 0xcf, 0xe8],
        HighlightColor::Purple => [0xe9, 0xd5, 0xff],
        HighlightColor::Blue => [0xbf, 0xdb, 0xfe],
        HighlightColor::Green => [0xbb, 0xf7, 0xd0],
        HighlightColor::Gray => [0xe5, 0xe7, 0xeb],
    }
}

/// `#RRGGBB` (the `#` optional).
pub(super) fn hex_color(s: &str) -> Rgb {
    let h = s.trim_start_matches('#');
    if h.len() == 6 {
        if let Ok(v) = u32::from_str_radix(h, 16) {
            return [(v >> 16) as u8, (v >> 8) as u8, v as u8];
        }
    }
    UNKNOWN_LABEL
}

/// WCAG 2.1 relative luminance for an sRGB triple.
fn relative_luminance(rgb: Rgb) -> f64 {
    let lin = |c: u8| {
        let s = f64::from(c) / 255.0;
        if s <= 0.04045 {
            s / 12.92
        } else {
            ((s + 0.055) / 1.055).powf(2.4)
        }
    };
    0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2])
}

/// Picks `INK` or `WHITE`, whichever gives higher WCAG contrast on `bg`.
pub(super) fn contrast_ink(bg: Rgb) -> Rgb {
    let l_bg = relative_luminance(bg);
    let ratio = |fg: Rgb| {
        let l_fg = relative_luminance(fg);
        let (hi, lo) = if l_fg > l_bg {
            (l_fg, l_bg)
        } else {
            (l_bg, l_fg)
        };
        (hi + 0.05) / (lo + 0.05)
    };
    if ratio(WHITE) > ratio(INK) {
        WHITE
    } else {
        INK
    }
}
