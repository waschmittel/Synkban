//! Code blocks and runnable Lua blocks (ADR-0028) on shaded monospace rows.

use super::blocks::Frame;
use super::fonts::Face;
use super::layout::{lines_to_keep, Align, Layout};
use super::style::*;
use super::wrap::{line_width, Line, Seg};
use crate::doc::LuaBlock;

/// Left and right padding inside the shaded rows.
const PAD: f32 = 5.0;
/// Code lines ending past this share of the width don't move the column of
/// calculator values (nor do wrapped ones).
const VALUE_COLUMN_MAX: f32 = 2.0 / 3.0;

impl Layout {
    pub fn code_block(&mut self, code: &str, f: Frame) {
        let rows: Vec<_> = self
            .code_lines(code, f.w - 2.0 * PAD)
            .into_iter()
            .map(|line| (CODE_BG, line))
            .collect();
        self.code_rows(&rows, f);
    }

    /// Header row, code with its calculator values, then the saved result
    /// (marked outdated when the code changed since it ran).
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
            self.lua_code_lines(lua, width)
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

    /// Code with each line's value muted after it, `→ `-prefixed. Values
    /// share one column, right after the longest valued line that neither
    /// wraps nor ends past `VALUE_COLUMN_MAX`; one that doesn't fit after its
    /// line goes below it, at that column (at least two characters in),
    /// wrapped.
    fn lua_code_lines(&self, lua: &LuaBlock, width: f32) -> Vec<Line> {
        let gap = self.fonts.width(Face::Mono, "  ", CODE_SIZE);
        let lines: Vec<(Vec<Line>, Option<String>)> = lua
            .lines()
            .map(|(code, value)| {
                let value =
                    value.map(|v| self.fonts.sanitize(Face::Mono, &format!("\u{2192} {v}")));
                (self.code_lines(code, width), value)
            })
            .collect();
        let end = |code: &[Line]| code.last().map_or(0.0, |l| line_width(l));
        let col = lines
            .iter()
            .filter(|(code, v)| v.is_some() && code.len() == 1)
            .map(|(code, _)| end(code) + gap)
            .filter(|x| *x <= width * VALUE_COLUMN_MAX)
            .fold(0.0, f32::max);
        let mut out = Vec::new();
        for (mut code, value) in lines {
            if let Some(value) = value {
                let value_w = self.fonts.width(Face::Mono, &value, CODE_SIZE);
                let code_end = end(&code);
                let x = col.max(code_end + gap);
                match code.last_mut() {
                    Some(last) if x + value_w <= width => last.push(Seg {
                        lead: x - code_end,
                        ..Seg::plain(value, Face::Mono, value_w, MUTED)
                    }),
                    _ => {
                        let indent = col.max(gap);
                        code.extend(
                            self.fonts
                                .hard_wrap(Face::Mono, &value, CODE_SIZE, width - indent)
                                .into_iter()
                                .map(|(chunk, w)| {
                                    vec![Seg {
                                        lead: indent,
                                        ..Seg::plain(chunk, Face::Mono, w, MUTED)
                                    }]
                                }),
                        )
                    }
                }
            }
            out.extend(code);
        }
        out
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
