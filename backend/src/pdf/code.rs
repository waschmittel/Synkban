//! Code blocks and runnable Lua blocks (ADR-0028) on shaded monospace rows.

use super::blocks::Frame;
use super::fonts::Face;
use super::layout::{lines_to_keep, Align, Layout};
use super::style::*;
use super::wrap::{Line, Seg};
use crate::doc::LuaBlock;

/// Left and right padding inside the shaded rows.
const PAD: f32 = 5.0;

impl Layout {
    pub fn code_block(&mut self, code: &str, f: Frame) {
        let rows: Vec<_> = self
            .code_lines(code, f.w - 2.0 * PAD)
            .into_iter()
            .map(|line| (CODE_BG, line))
            .collect();
        self.code_rows(&rows, f);
    }

    /// Header row, code, then the saved result (marked outdated when the code
    /// changed since it ran).
    pub fn lua_block(&mut self, lua: &LuaBlock, f: Frame) {
        let width = f.w - 2.0 * PAD;
        let header = self
            .fonts
            .sanitize(Face::Mono, if lua.stale { "Lua (outdated)" } else { "Lua" });
        let header_w = self.fonts.width(Face::Mono, &header, CODE_SIZE);
        let mut rows = vec![(
            HEAD_BG,
            vec![Seg::plain(header, Face::Mono, header_w, MUTED)],
        )];
        rows.extend(
            self.code_lines(&lua.code, width)
                .into_iter()
                .map(|line| (CODE_BG, line)),
        );
        if let Some(out) = lua.shown_output() {
            rows.extend(self.result_rows(&out, width, INK));
        }
        if let Some(err) = lua.shown_error() {
            rows.extend(self.result_rows(&err, width, ERROR));
        }
        self.code_rows(&rows, f);
    }

    fn result_rows(&self, text: &str, width: f32, color: Rgb) -> Vec<(Rgb, Line)> {
        self.code_lines(text, width)
            .into_iter()
            .map(|line| (HEAD_BG, recolor(line, color)))
            .collect()
    }

    /// Code keeps its spaces: every source line is cut by width into
    /// unbreakable segments, in the one monospace face.
    fn code_lines(&self, text: &str, width: f32) -> Vec<Line> {
        let text = self.fonts.sanitize(Face::Mono, text);
        text.split('\n')
            .flat_map(|raw| self.fonts.hard_wrap(Face::Mono, raw, CODE_SIZE, width))
            .map(|(chunk, w)| {
                if chunk.is_empty() {
                    Vec::new()
                } else {
                    vec![Seg::plain(chunk, Face::Mono, w, INK)]
                }
            })
            .collect()
    }

    /// Lines on shaded rows of `(background, line)`, none left alone at a
    /// page's top or bottom.
    fn code_rows(&mut self, rows: &[(Rgb, Line)], f: Frame) {
        let line_h = line_height(CODE_SIZE);
        self.gap(2.0);
        for (i, (bg, line)) in rows.iter().enumerate() {
            self.ensure(lines_to_keep(i, rows.len()) as f32 * line_h);
            let y = self.y;
            self.rect(f.x, y, f.w, line_h, *bg);
            self.emit_line_at(line, f.x + PAD, y, f.w - 2.0 * PAD, CODE_SIZE, Align::Left);
            self.y += line_h;
        }
        self.gap(7.0);
    }
}

fn recolor(line: Line, color: Rgb) -> Line {
    line.into_iter().map(|s| Seg { color, ..s }).collect()
}
