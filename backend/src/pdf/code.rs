//! Code blocks and runnable Lua blocks (ADR-0028) on shaded monospace rows.

use serde_json::Value;

use super::blocks::Frame;
use super::fonts::Face;
use super::layout::{lines_to_keep, Align, Layout};
use super::node::{attr_str, text_of};
use super::style::*;
use super::wrap::{Line, Seg};

/// Left and right padding inside the shaded rows.
const PAD: f32 = 5.0;

impl Layout {
    pub fn code_block(&mut self, kids: &[Value], f: Frame) {
        let rows: Vec<_> = self
            .code_lines(&text_of(kids), f.w - 2.0 * PAD)
            .into_iter()
            .map(|line| (CODE_BG, line))
            .collect();
        self.code_rows(&rows, f);
    }

    /// Header row, code, then the saved result (marked outdated when the code
    /// changed since it ran).
    pub fn lua_block(&mut self, node: &Value, kids: &[Value], f: Frame) {
        let code = text_of(kids);
        let width = f.w - 2.0 * PAD;
        let output = attr_str(node, "output");
        let error = attr_str(node, "error");
        let has_result = output.is_some() || error.is_some();
        let stale = has_result && attr_str(node, "ran_hash") != Some(fnv1a_32_hex(&code).as_str());

        let header = self
            .fonts
            .sanitize(Face::Mono, if stale { "Lua (outdated)" } else { "Lua" });
        let header_w = self.fonts.width(Face::Mono, &header, CODE_SIZE);
        let mut rows = vec![(
            HEAD_BG,
            vec![Seg::plain(header, Face::Mono, header_w, MUTED)],
        )];
        rows.extend(
            self.code_lines(&code, width)
                .into_iter()
                .map(|line| (CODE_BG, line)),
        );
        // An empty output only says so when there is no error to show.
        if let Some(out) = output.filter(|s| !s.is_empty() || error.is_none()) {
            let text = if out.is_empty() {
                "\u{2192} (no output)".to_string()
            } else {
                prefix_lines("\u{2192} ", out)
            };
            rows.extend(self.result_rows(&text, width, INK));
        }
        if let Some(err) = error {
            rows.extend(self.result_rows(&prefix_lines("! ", err), width, ERROR));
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

fn prefix_lines(prefix: &str, text: &str) -> String {
    text.split('\n')
        .map(|l| format!("{prefix}{l}"))
        .collect::<Vec<_>>()
        .join("\n")
}

fn recolor(line: Line, color: Rgb) -> Line {
    line.into_iter().map(|s| Seg { color, ..s }).collect()
}

/// 32-bit FNV-1a over UTF-16 code units, as the editor stamps `ran_hash`.
pub(super) fn fnv1a_32_hex(s: &str) -> String {
    let mut h: u32 = 0x811c_9dc5;
    for c in s.encode_utf16() {
        h ^= u32::from(c);
        h = h.wrapping_mul(0x0100_0193);
    }
    format!("{h:08x}")
}
