//! Line breaking: spans → lines of measured segments.

use super::fonts::{Face, Fonts};
use super::style::{Rgb, LINK, SUP_SCALE};
use super::text::{Decoration, Span};

/// One styled run on a laid-out line. `lead` is the gap before it (a space
/// when it follows another run on the same line).
#[derive(Clone)]
pub(super) struct Seg {
    pub text: String,
    pub face: Face,
    pub w: f32,
    pub lead: f32,
    pub marks: Decoration,
    pub color: Rgb,
}

impl Seg {
    pub fn plain(text: String, face: Face, w: f32, color: Rgb) -> Self {
        Seg {
            text,
            face,
            w,
            lead: 0.0,
            marks: Decoration::default(),
            color,
        }
    }
}

pub(super) type Line = Vec<Seg>;

pub(super) fn line_width(line: &[Seg]) -> f32 {
    line.iter().map(|s| s.lead + s.w).sum()
}

struct Word {
    text: String,
    face: Face,
    /// Style face of the surrounding span; measures the space before the word.
    lead_face: Face,
    marks: Decoration,
    space: bool,
}

impl Word {
    fn color(&self, text_color: Rgb) -> Rgb {
        if self.marks.link.is_some() {
            LINK
        } else {
            text_color
        }
    }

    fn seg(&self, text: String, w: f32, text_color: Rgb) -> Seg {
        Seg {
            text,
            face: self.face,
            w,
            lead: 0.0,
            marks: self.marks.clone(),
            color: self.color(text_color),
        }
    }
}

enum Tok {
    Word(Word),
    Break,
}

/// Wrapped lines so far plus the line being built and its width.
#[derive(Default)]
struct LineBuf {
    lines: Vec<Line>,
    cur: Line,
    cur_w: f32,
}

impl LineBuf {
    fn break_line(&mut self) {
        self.lines.push(std::mem::take(&mut self.cur));
        self.cur_w = 0.0;
    }

    /// Appends a word to the line, merging it into the previous run when the
    /// style matches so the real space ends up in the text (copy/paste).
    fn push_word(&mut self, w: Word, lead: f32, ww: f32, color: Rgb, merge: bool) {
        match self.cur.last_mut() {
            Some(last) if merge => {
                last.text.push(' ');
                last.text.push_str(&w.text);
                last.w += lead + ww;
            }
            _ => {
                let color = w.color(color);
                self.cur.push(Seg {
                    text: w.text,
                    face: w.face,
                    w: ww,
                    lead,
                    marks: w.marks,
                    color,
                })
            }
        }
        self.cur_w += lead + ww;
    }

    /// A single word wider than the line: hard-wrap it by characters. The
    /// last chunk stays open as the current line.
    fn push_long(&mut self, fonts: &Fonts, word: &Word, size: f32, width: f32, color: Rgb) {
        if !self.cur.is_empty() {
            self.lines.push(std::mem::take(&mut self.cur));
        }
        let mut chunks = fonts.hard_wrap(word.face, &word.text, size, width);
        let (last, last_w) = chunks.pop().expect("at least one chunk");
        self.lines.extend(
            chunks
                .into_iter()
                .map(|(text, w)| vec![word.seg(text, w, color)]),
        );
        self.cur = vec![word.seg(last, last_w, color)];
        self.cur_w = last_w;
    }

    fn finish(mut self) -> Vec<Line> {
        if !self.cur.is_empty() || self.lines.is_empty() {
            self.lines.push(self.cur);
        }
        self.lines
    }
}

impl Fonts {
    /// Breaks `spans` into lines no wider than `width`.
    pub fn wrap(&self, spans: &[Span], size: f32, width: f32, color: Rgb) -> Vec<Line> {
        let mut buf = LineBuf::default();
        for tok in self.tokens(spans) {
            let Tok::Word(w) = tok else {
                buf.break_line();
                continue;
            };
            let size_w = if w.marks.sup { size * SUP_SCALE } else { size };
            let ww = self.width(w.face, &w.text, size_w);
            let mut merge = self.merges_into(&w, buf.cur.last());
            let mut lead = if w.space && !buf.cur.is_empty() {
                let space_face = if merge { w.face } else { w.lead_face };
                self.width(space_face, " ", size)
            } else {
                0.0
            };
            if buf.cur_w + lead + ww > width && !buf.cur.is_empty() {
                buf.break_line();
                lead = 0.0;
                merge = false;
            }
            if ww > width {
                buf.push_long(self, &w, size_w, width, color);
            } else {
                buf.push_word(w, lead, ww, color, merge);
            }
        }
        buf.finish()
    }

    /// Words of one style run share a segment, with a real space glyph
    /// from that run's face in between (copy/paste, correct shaping).
    fn merges_into(&self, w: &Word, last: Option<&Seg>) -> bool {
        w.space
            && !w.marks.is_raised()
            && self.has(w.face, ' ')
            && last.is_some_and(|l| l.face == w.face && l.marks == w.marks)
    }

    /// Words split at spaces and into single-face runs; `\n` is a `Break`.
    fn tokens(&self, spans: &[Span]) -> Vec<Tok> {
        let mut toks = Vec::new();
        let mut space = false;
        for span in spans {
            let primary = span.face();
            for (li, line) in span.text.split('\n').enumerate() {
                if li > 0 {
                    toks.push(Tok::Break);
                    space = false;
                }
                for (i, word) in line.split(' ').enumerate() {
                    if i > 0 {
                        space = true;
                    }
                    for (ri, (face, text)) in self.runs(primary, word).into_iter().enumerate() {
                        toks.push(Tok::Word(Word {
                            text,
                            face,
                            lead_face: primary,
                            marks: span.marks.clone(),
                            space: space && ri == 0,
                        }));
                    }
                    if !word.is_empty() {
                        space = false;
                    }
                }
            }
        }
        toks
    }
}
