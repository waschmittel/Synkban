//! Tables and matrices (ADR-0017).

use std::collections::HashMap;

use serde_json::Value;

use super::blocks::Frame;
use super::footnotes::note_refs;
use super::layout::{lines_to_keep, Align, Layout};
use super::node::{attr_str, content};
use super::style::*;
use super::text::{inline, paragraphs, Span};
use super::wrap::{line_width, Line};

const MIN_COL_W: f32 = 30.0;
const CELL_PAD: f32 = 4.0;

struct Cell {
    spans: Vec<Span>,
    align: Align,
    header: bool,
}

/// A table measured and wrapped for its column widths.
struct Table {
    cells: Vec<Vec<Cell>>,
    /// Lines per cell.
    lines: Vec<Vec<Vec<Line>>>,
    heights: Vec<f32>,
    cols: Vec<f32>,
    /// Left edge.
    x0: f32,
    size: f32,
    matrix: bool,
}

impl Table {
    fn row_refs(&self, rows: std::ops::Range<usize>) -> Vec<usize> {
        note_refs(self.lines[rows].iter().flatten().flatten())
    }
}

impl Layout {
    /// Tables are centred at their natural width (capped at the available
    /// width, widest columns shrinking first) and kept on one page when they
    /// fit; a longer table splits between rows and repeats its header.
    /// Matrices (`matrix == true`) leave the top-left corner open and style
    /// both the first row and the first column as centred headers.
    pub fn table(&mut self, rows: &[Value], f: Frame, matrix: bool) {
        let Some(t) = self.measure_table(rows, f, matrix) else {
            return;
        };
        let n = t.cells.len();
        self.gap(3.0);
        for ri in 0..n {
            // No single row alone at a page's top or bottom; the header
            // keeps two rows company.
            let keep = if ri == 0 { 3 } else { lines_to_keep(ri, n) };
            let end = (ri + keep).min(n);
            let need: f32 = t.heights[ri..end].iter().sum();
            if !self.fits_notes(need, &t.row_refs(ri..end)) && self.y > TOP {
                self.new_page();
                if ri > 0 && t.heights[0] + t.heights[ri] <= self.bottom() - TOP {
                    self.table_row(&t, 0);
                }
            }
            self.table_row(&t, ri);
        }
        self.gap(8.0);
    }

    fn measure_table(&self, rows: &[Value], f: Frame, matrix: bool) -> Option<Table> {
        let size = f.size - 1.0;
        let cells: Vec<Vec<Cell>> = rows
            .iter()
            .enumerate()
            .map(|(ri, r)| table_cells(r, ri, matrix, &self.fn_map))
            .collect();
        let ncols = cells.iter().map(Vec::len).max().unwrap_or(0);
        if ncols == 0 {
            return None;
        }
        let mut natural = vec![MIN_COL_W; ncols];
        for row in &cells {
            for (ci, cell) in row.iter().enumerate() {
                let widest = self
                    .fonts
                    .wrap(&cell.spans, size, f32::MAX, INK)
                    .iter()
                    .map(|l| line_width(l))
                    .fold(0.0, f32::max);
                natural[ci] = natural[ci].max(widest + 2.0 * CELL_PAD);
            }
        }
        let cols = fit_columns(&natural, f.w);
        let x0 = f.x + (f.w - cols.iter().sum::<f32>()) / 2.0;
        let lines: Vec<Vec<Vec<Line>>> = cells
            .iter()
            .map(|row| {
                row.iter()
                    .enumerate()
                    .map(|(ci, c)| {
                        self.fonts
                            .wrap(&c.spans, size, cols[ci] - 2.0 * CELL_PAD, INK)
                    })
                    .collect()
            })
            .collect();
        let heights = lines
            .iter()
            .map(|row| {
                row.iter().map(Vec::len).max().unwrap_or(1).max(1) as f32 * line_height(size)
                    + 2.0 * CELL_PAD
            })
            .collect();
        Some(Table {
            cells,
            lines,
            heights,
            cols,
            x0,
            size,
            matrix,
        })
    }

    /// Draws row `ri` and lists the footnotes it references.
    fn table_row(&mut self, t: &Table, ri: usize) {
        let h = t.heights[ri];
        self.register_notes(h, &t.row_refs(ri..ri + 1));
        let open_corner = t.matrix && ri == 0;
        let top = self.y;
        let total_w: f32 = t.cols.iter().sum();
        let mut cx = t.x0;
        for (ci, lines) in t.lines[ri].iter().enumerate() {
            let cell = &t.cells[ri][ci];
            let col_w = t.cols[ci];
            if cell.header {
                self.rect(cx, top, col_w, h, HEAD_BG);
            }
            for (li, line) in lines.iter().enumerate() {
                self.emit_line_at(
                    line,
                    cx + CELL_PAD,
                    top + CELL_PAD + li as f32 * t.size * LINE_SPACING,
                    col_w - 2.0 * CELL_PAD,
                    t.size,
                    cell.align,
                );
            }
            if !(open_corner && ci == 0) {
                self.vrule(cx, top, h);
            }
            cx += col_w;
        }
        if !(open_corner && t.cols.len() == 1) {
            self.vrule(cx, top, h);
        }
        let corner_w = if open_corner {
            t.cols.first().copied().unwrap_or(0.0)
        } else {
            0.0
        };
        if total_w > corner_w {
            self.hrule(t.x0 + corner_w, top, total_w - corner_w);
        }
        // Without body rows the corner stays open at the bottom too.
        let has_body = t.cells.len() > 1;
        let bottom_skip = if open_corner && !has_body {
            corner_w
        } else {
            0.0
        };
        if total_w > bottom_skip {
            self.hrule(t.x0 + bottom_skip, top + h, total_w - bottom_skip);
        }
        self.y = top + h;
    }
}

fn table_cells(row: &Value, ri: usize, matrix: bool, fn_map: &HashMap<String, usize>) -> Vec<Cell> {
    content(row)
        .iter()
        .enumerate()
        .map(|(ci, cell)| {
            let corner = matrix && ri == 0 && ci == 0;
            let header = if matrix {
                (ri == 0) != (ci == 0)
            } else {
                ri == 0
            };
            let mut spans = Vec::new();
            if !corner {
                for (pi, p) in paragraphs(cell).enumerate() {
                    if pi > 0 {
                        spans.push(Span::plain("\n"));
                    }
                    inline(p, &mut spans, header, fn_map);
                }
            }
            let align = if corner {
                Align::Left
            } else if header {
                Align::Center
            } else {
                match attr_str(cell, "align") {
                    Some("center") => Align::Center,
                    Some("right") => Align::Right,
                    _ => Align::Left,
                }
            };
            Cell {
                spans,
                align,
                header,
            }
        })
        .collect()
}

/// Column widths: natural widths when they fit, otherwise the widest
/// columns are capped at a common limit so everything adds up to `w`.
fn fit_columns(natural: &[f32], w: f32) -> Vec<f32> {
    if natural.iter().sum::<f32>() <= w {
        return natural.to_vec();
    }
    let mut sorted = natural.to_vec();
    sorted.sort_by(f32::total_cmp);
    let (mut taken, mut cap) = (0.0, w / natural.len() as f32);
    for (i, v) in sorted.iter().enumerate() {
        let share = (w - taken) / (sorted.len() - i) as f32;
        if *v > share {
            cap = share;
            break;
        }
        taken += v;
    }
    natural.iter().map(|v| v.min(cap)).collect()
}
