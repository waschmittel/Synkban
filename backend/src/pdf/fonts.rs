//! Embedded fonts, per-character face fallback and shaped text measuring.

use krilla::text::{Font, Tag};

use super::internal;
use crate::errors::AppError;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Face {
    Regular = 0,
    Bold = 1,
    Italic = 2,
    BoldItalic = 3,
    Mono = 4,
    Emoji = 5,
    Arabic = 6,
    Hebrew = 7,
    Devanagari = 8,
    Thai = 9,
    /// Synkban Icons (ADR-0041): its status icons win over every other face.
    Icons = 10,
}

static FONT_DATA: [&[u8]; 11] = [
    include_bytes!("../../fonts/DejaVuSans.ttf"),
    include_bytes!("../../fonts/DejaVuSans-Bold.ttf"),
    include_bytes!("../../fonts/DejaVuSans-Oblique.ttf"),
    include_bytes!("../../fonts/DejaVuSans-BoldOblique.ttf"),
    include_bytes!("../../fonts/DejaVuSansMono.ttf"),
    include_bytes!("../../fonts/NotoEmoji.ttf"),
    include_bytes!("../../fonts/NotoSansArabic.ttf"),
    include_bytes!("../../fonts/NotoSansHebrew.ttf"),
    include_bytes!("../../fonts/NotoSansDevanagari.ttf"),
    include_bytes!("../../fonts/NotoSansThai.ttf"),
    crate::icon_font::ICON_FONT,
];

/// Every face, in `FONT_DATA` order.
const ALL: [Face; 11] = [
    Face::Regular,
    Face::Bold,
    Face::Italic,
    Face::BoldItalic,
    Face::Mono,
    Face::Emoji,
    Face::Arabic,
    Face::Hebrew,
    Face::Devanagari,
    Face::Thai,
    Face::Icons,
];

/// Tried in this order for a character the style's own face lacks.
const FALLBACKS: [Face; 6] = [
    Face::Regular,
    Face::Emoji,
    Face::Arabic,
    Face::Hebrew,
    Face::Devanagari,
    Face::Thai,
];

impl Face {
    pub fn rtl(self) -> bool {
        matches!(self, Face::Arabic | Face::Hebrew)
    }

    /// The Noto fonts (emoji and scripts) are variable.
    fn variable(self) -> bool {
        matches!(
            self,
            Face::Emoji | Face::Arabic | Face::Hebrew | Face::Devanagari | Face::Thai
        )
    }

    fn is_script(self) -> bool {
        matches!(
            self,
            Face::Arabic | Face::Hebrew | Face::Devanagari | Face::Thai
        )
    }

    /// The face a character belongs to by script, regardless of style.
    fn of_script(c: char) -> Option<Face> {
        match c as u32 {
            0x0590..=0x05FF | 0xFB1D..=0xFB4F => Some(Face::Hebrew),
            0x0600..=0x06FF
            | 0x0750..=0x077F
            | 0x08A0..=0x08FF
            | 0xFB50..=0xFDFF
            | 0xFE70..=0xFEFF => Some(Face::Arabic),
            0x0900..=0x097F | 0xA8E0..=0xA8FF => Some(Face::Devanagari),
            0x0E00..=0x0E7F => Some(Face::Thai),
            0x1F000..=0x1FAFF => Some(Face::Emoji),
            _ => None,
        }
    }
}

/// Some of the variable Noto fonts default to Thin: this instance is pinned
/// for drawing and for measuring alike.
const REGULAR_INSTANCE: [(&[u8; 4], f32); 2] = [(b"wght", 400.0), (b"wdth", 100.0)];

/// Zero-width and soft-hyphen characters, which would draw as `?` or `.notdef`.
fn is_invisible(c: char) -> bool {
    matches!(
        c,
        '\u{200B}'..='\u{200F}' | '\u{2060}' | '\u{FEFF}' | '\u{00AD}'
    )
}

/// Each face twice: krilla's for drawing, rustybuzz's for shaping/measuring.
pub(super) struct Fonts {
    pub kr: Vec<Font>,
    bz: Vec<rustybuzz::Face<'static>>,
}

impl Fonts {
    pub fn load() -> Result<Self, AppError> {
        let mut kr = Vec::new();
        let mut bz = Vec::new();
        for (face, data) in ALL.into_iter().zip(FONT_DATA) {
            let variable = face.variable();
            kr.push(krilla_font(data, variable)?);
            bz.push(shaping_face(data, variable)?);
        }
        Ok(Fonts { kr, bz })
    }

    pub fn has(&self, face: Face, c: char) -> bool {
        self.bz[face as usize].glyph_index(c).is_some()
    }

    /// Splits text into runs that each use one face: the style's own face,
    /// or a script/emoji/fallback face for characters it lacks; the icon
    /// font's characters always use it. Control and zero-width characters
    /// (and emoji skin-tone/variation selectors, which a monochrome font
    /// can't show) are dropped; a character no face has
    /// becomes `?`, because PDF/A forbids `.notdef` glyphs. `\n` is kept.
    pub fn runs(&self, primary: Face, s: &str) -> Vec<(Face, String)> {
        let mut out: Vec<(Face, String)> = Vec::new();
        for c in s.chars() {
            let c = match c {
                '\n' => '\n',
                '\t' => ' ',
                c if is_invisible(c) => continue,
                '\u{FE00}'..='\u{FE0F}' | '\u{1F3FB}'..='\u{1F3FF}' => continue,
                c if c.is_control() => continue,
                c => c,
            };
            let (face, c) = match self.pick(primary, c, out.last().map(|r| r.0)) {
                Some(face) => (face, c),
                None => (primary, '?'),
            };
            match out.last_mut() {
                Some((f, t)) if *f == face => t.push(c),
                _ => out.push((face, c.to_string())),
            }
        }
        out
    }

    fn pick(&self, primary: Face, c: char, prev: Option<Face>) -> Option<Face> {
        if self.has(Face::Icons, c) {
            return Some(Face::Icons);
        }
        if let Some(f) = Face::of_script(c) {
            if self.has(f, c) {
                return Some(f);
            }
        } else if let Some(p) = prev.filter(|p| p.is_script()) {
            // Neutral characters (digits, punctuation) inside a script run
            // stay in it, so the run is shaped as one piece.
            if !c.is_alphabetic() && c != '\n' && self.has(p, c) {
                return Some(p);
            }
        }
        if self.has(primary, c) {
            return Some(primary);
        }
        FALLBACKS.into_iter().find(|f| self.has(*f, c))
    }

    /// Like `runs` for text that must stay in one face (code keeps its
    /// column alignment): characters the face lacks become `?`.
    pub fn sanitize(&self, face: Face, s: &str) -> String {
        s.chars()
            .filter(|c| !is_invisible(*c))
            .filter(|c| *c == '\n' || !c.is_control())
            .map(|c| {
                if c == '\n' || self.has(face, c) {
                    c
                } else {
                    '?'
                }
            })
            .collect()
    }

    /// Shaped advance width, so kerning and contextual forms are counted.
    pub fn width(&self, face: Face, text: &str, size: f32) -> f32 {
        let f = &self.bz[face as usize];
        let mut buf = rustybuzz::UnicodeBuffer::new();
        buf.push_str(text);
        buf.guess_segment_properties();
        let shaped = rustybuzz::shape(f, &[], buf);
        let units: f32 = shaped
            .glyph_positions()
            .iter()
            .map(|p| p.x_advance as f32)
            .sum();
        units / f.units_per_em() as f32 * size
    }

    pub fn runs_width(&self, primary: Face, text: &str, size: f32) -> f32 {
        self.runs(primary, text)
            .iter()
            .map(|(f, t)| self.width(*f, t, size))
            .sum()
    }

    /// Shortens single-line text with an ellipsis so it fits `max` points.
    pub fn truncate(&self, primary: Face, text: &str, size: f32, max: f32) -> String {
        let text = text.replace('\n', " ");
        if self.runs_width(primary, &text, size) <= max {
            return text;
        }
        let mut out = String::new();
        for c in text.chars() {
            if self.runs_width(primary, &format!("{out}{c}\u{2026}"), size) > max {
                break;
            }
            out.push(c);
        }
        out.push('\u{2026}');
        out
    }

    /// Cuts `text` by characters into chunks no wider than `max` (each holds
    /// at least one character), with their widths. Always returns at least
    /// one chunk; only the last can be empty, and only for empty `text`.
    pub fn hard_wrap(&self, face: Face, text: &str, size: f32, max: f32) -> Vec<(String, f32)> {
        let mut chunks = Vec::new();
        let mut chunk = String::new();
        let mut chunk_w = 0.0;
        for c in text.chars() {
            let w = self.width(face, &c.to_string(), size);
            if chunk_w + w > max && !chunk.is_empty() && w > 0.0 {
                chunks.push((std::mem::take(&mut chunk), chunk_w));
                chunk_w = 0.0;
            }
            chunk.push(c);
            chunk_w += w;
        }
        chunks.push((chunk, chunk_w));
        chunks
    }
}

fn krilla_font(data: &'static [u8], variable: bool) -> Result<Font, AppError> {
    let coords: Vec<(Tag, f32)> = if variable {
        REGULAR_INSTANCE
            .iter()
            .map(|(t, v)| (Tag::new(t), *v))
            .collect()
    } else {
        Vec::new()
    };
    Font::new_variable(data.into(), 0, &coords).ok_or_else(|| internal("font load failed"))
}

fn shaping_face(data: &'static [u8], variable: bool) -> Result<rustybuzz::Face<'static>, AppError> {
    let mut face =
        rustybuzz::Face::from_slice(data, 0).ok_or_else(|| internal("font parse failed"))?;
    if variable {
        let vars: Vec<rustybuzz::Variation> = REGULAR_INSTANCE
            .iter()
            .map(|(tag, value)| rustybuzz::Variation {
                tag: rustybuzz::ttf_parser::Tag::from_bytes(tag),
                value: *value,
            })
            .collect();
        face.set_variations(&vars);
    }
    Ok(face)
}
