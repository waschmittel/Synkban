//! The icons' shapes and colours, drawn in code (ADR-0041). Coordinates are
//! font units, y up; `at(x, y)` takes multiples of the disc radius `R`
//! around the icon's centre. Every shape is built from three primitives —
//! discs, round-capped strokes and rounded polygons — as quadratic outlines.

use kurbo::{BezPath, Point, Vec2};
use std::f64::consts::PI;

pub const UPM: u16 = 1000;
pub const ADVANCE: u16 = 1000;
/// The icon's centre: a bit above the x-height's middle, so it sits with text.
const CENTRE: Point = Point::new(500.0, 330.0);
/// Disc radius: the disc spans y -100..760, within ascender/descender.
const R: f64 = 430.0;
/// Half the symbols' stroke width, in `R`.
const W: f64 = 0.126;

/// CPAL colours (`0xRRGGBB`): Atlassian Design System semantic colours.
pub const PALETTE: [u32; 7] = [
    0x22A06B, // 0 success green
    0xC9372C, // 1 danger red
    0x1D7AFC, // 2 information blue
    0x8270DB, // 3 discovery purple
    0xE2B203, // 4 warning yellow
    0xFFFFFF, // 5 symbol white
    0x172B4D, // 6 symbol ink (on yellow)
];

/// An icon: its character and the layers drawn bottom to top as (layer
/// glyph name, palette index). The first layer's outline is also the
/// character's own (monochrome) glyph.
pub struct Icon {
    pub ch: char,
    pub layers: &'static [(&'static str, u16)],
}

/// Sorted by character (the cmap and COLR base records want glyph order).
pub const ICONS: [Icon; 8] = [
    Icon {
        ch: '\u{2139}',
        layers: &[("disc", 2), ("info", 5)],
    }, // ℹ (i)
    Icon {
        ch: '\u{26A0}',
        layers: &[("triangle", 4), ("exclam", 6)],
    }, // ⚠ (!)
    Icon {
        ch: '\u{26D4}',
        layers: &[("disc", 1), ("bar", 5)],
    }, // ⛔ (-)
    Icon {
        ch: '\u{2705}',
        layers: &[("disc", 0), ("check", 5)],
    }, // ✅ (/)
    Icon {
        ch: '\u{274C}',
        layers: &[("disc", 1), ("cross", 5)],
    }, // ❌ (x)
    Icon {
        ch: '\u{2753}',
        layers: &[("disc", 3), ("question", 5)],
    }, // ❓ (?)
    Icon {
        ch: '\u{2795}',
        layers: &[("disc", 0), ("plus", 5)],
    }, // ➕ (+)
    Icon {
        ch: '\u{2B50}',
        layers: &[("star", 4)],
    }, // ⭐ (*)
];

/// Layer glyphs by name: (name, path, contours overlap).
pub fn layer_glyphs() -> Vec<(&'static str, BezPath, bool)> {
    let s = |a: (f64, f64), b: (f64, f64)| capsule(at(a.0, a.1), at(b.0, b.1), W * R);
    vec![
        ("disc", path(&[disc(at(0.0, 0.0), R)]), false),
        ("triangle", path(&[triangle()]), false),
        ("star", path(&[star()]), false),
        (
            "check",
            path(&[
                s((-0.42, 0.02), (-0.13, -0.28)),
                s((-0.13, -0.28), (0.42, 0.30)),
            ]),
            true,
        ),
        (
            "cross",
            path(&[
                s((-0.30, -0.30), (0.30, 0.30)),
                s((-0.30, 0.30), (0.30, -0.30)),
            ]),
            true,
        ),
        (
            "plus",
            path(&[s((-0.46, 0.0), (0.46, 0.0)), s((0.0, -0.46), (0.0, 0.46))]),
            true,
        ),
        ("bar", path(&[s((-0.50, 0.0), (0.50, 0.0))]), false),
        (
            "info",
            path(&[s((0.0, -0.42), (0.0, 0.06)), disc(at(0.0, 0.40), 0.135 * R)]),
            false,
        ),
        (
            "exclam",
            path(&[
                s((0.0, -0.18), (0.0, 0.20)),
                disc(at(0.0, -0.52), 0.125 * R),
            ]),
            false,
        ),
        (
            "question",
            path(&[
                arc_stroke(
                    at(0.0, 0.20),
                    0.25 * R,
                    165f64.to_radians(),
                    -PI / 2.0,
                    W * R,
                ),
                s((0.0, -0.05), (0.0, -0.10)),
                disc(at(0.0, -0.46), 0.13 * R),
            ]),
            true,
        ),
    ]
}

fn at(x: f64, y: f64) -> Point {
    CENTRE + Vec2::new(x * R, y * R)
}

/// Rounded triangle; the "!" sits around its incentre.
fn triangle() -> Contour {
    let r = 0.22 * R;
    rounded_polygon(&[
        (at(0.0, 1.0), r),
        (at(1.06, -0.86), r),
        (at(-1.06, -0.86), r),
    ])
}

/// Five-pointed star with soft tips.
fn star() -> Contour {
    let c = at(0.0, -0.06);
    let corners: Vec<_> = (0..10)
        .map(|i| {
            let (radius, round) = if i % 2 == 0 {
                (1.04, 0.14)
            } else {
                (0.50, 0.05)
            };
            let a = PI / 2.0 - i as f64 * PI / 5.0;
            (c + Vec2::from_angle(a) * radius * R, round * R)
        })
        .collect();
    rounded_polygon(&corners)
}

/// A closed contour of on-curve and off-curve (quadratic control) points,
/// starting on-curve, never two off-curve points in a row.
#[derive(Clone)]
pub struct Contour(Vec<(Point, bool)>);

impl Contour {
    /// Twice the signed area of the control polygon: < 0 is clockwise.
    fn area2(&self) -> f64 {
        let p = &self.0;
        (0..p.len())
            .map(|i| p[i].0.to_vec2().cross(p[(i + 1) % p.len()].0.to_vec2()))
            .sum()
    }

    /// Clockwise, as TrueType wants filled contours.
    fn clockwise(mut self) -> Self {
        if self.area2() > 0.0 {
            self.0.reverse();
            self.0.rotate_right(1); // the former start, on-curve, first again
        }
        self
    }
}

fn path(contours: &[Contour]) -> BezPath {
    let mut out = BezPath::new();
    for c in contours {
        let pts = &c.clone().clockwise().0;
        out.move_to(pts[0].0);
        let mut i = 1;
        while i < pts.len() {
            let (p, on) = pts[i];
            if on {
                out.line_to(p);
                i += 1;
            } else {
                out.quad_to(p, pts.get(i + 1).map_or(pts[0].0, |n| n.0));
                i += 2;
            }
        }
        out.close_path();
    }
    out
}

/// Points of a circular arc around `o` from angle `a0` to `a1` (radians,
/// either direction), without the start point: quadratic pieces of ≤ 30°.
fn arc(o: Point, r: f64, a0: f64, a1: f64) -> Vec<(Point, bool)> {
    let n = ((a1 - a0).abs() / (PI / 6.0)).ceil().max(1.0) as usize;
    let step = (a1 - a0) / n as f64;
    let mut out = Vec::new();
    for i in 0..n {
        let mid = a0 + step * (i as f64 + 0.5);
        out.push((o + Vec2::from_angle(mid) * (r / (step / 2.0).cos()), false));
        out.push((o + Vec2::from_angle(a0 + step * (i + 1) as f64) * r, true));
    }
    out
}

fn disc(o: Point, r: f64) -> Contour {
    let mut pts = vec![(o + Vec2::new(r, 0.0), true)];
    pts.extend(arc(o, r, 0.0, -2.0 * PI));
    pts.pop(); // back at the start
    Contour(pts)
}

/// A straight stroke from `a` to `b` with round caps, `w` half wide.
fn capsule(a: Point, b: Point, w: f64) -> Contour {
    let d = (b - a).normalize();
    let n = d.turn_90() * w;
    let an = n.atan2();
    let mut pts = vec![(a + n, true), (b + n, true)];
    pts.extend(arc(b, w, an, an - PI));
    pts.push((a - n, true));
    pts.extend(arc(a, w, an + PI, an));
    pts.pop();
    Contour(pts)
}

/// A stroke along the circle of radius `r` around `o` from angle `t0`
/// clockwise to `t1`, with round caps, `w` half wide.
fn arc_stroke(o: Point, r: f64, t0: f64, t1: f64, w: f64) -> Contour {
    let end = o + Vec2::from_angle(t1) * r;
    let start = o + Vec2::from_angle(t0) * r;
    let mut pts = vec![(o + Vec2::from_angle(t0) * (r + w), true)];
    pts.extend(arc(o, r + w, t0, t1));
    pts.extend(arc(end, w, t1, t1 - PI));
    pts.extend(arc(o, r - w, t1, t0));
    pts.extend(arc(start, w, t0 + PI, t0));
    pts.pop();
    Contour(pts)
}

/// A polygon whose corners are each rounded by a quadratic curve that starts
/// and ends `round` away from the corner along its edges.
fn rounded_polygon(corners: &[(Point, f64)]) -> Contour {
    let n = corners.len();
    let mut pts = Vec::new();
    for i in 0..n {
        let (v, round) = corners[i];
        let prev = corners[(i + n - 1) % n].0;
        let next = corners[(i + 1) % n].0;
        pts.push((v + (prev - v).normalize() * round, true));
        pts.push((v, false));
        pts.push((v + (next - v).normalize() * round, true));
    }
    Contour(pts)
}

#[cfg(test)]
mod tests {
    use super::*;
    use kurbo::Shape;

    #[test]
    fn contours_are_clockwise_and_start_on_curve() {
        for c in [
            disc(at(0.0, 0.0), R),
            capsule(at(0.0, 0.0), at(1.0, 0.0), 10.0),
            star(),
        ] {
            let c = c.clockwise();
            assert!(c.area2() < 0.0);
            assert!(c.0[0].1);
            assert!(
                c.0.windows(2).all(|w| w[0].1 || w[1].1),
                "two off-curve points in a row"
            );
        }
    }

    #[test]
    fn disc_is_round() {
        let p = path(&[disc(at(0.0, 0.0), R)]);
        let area = p.area().abs();
        let exact = PI * R * R;
        assert!((area - exact).abs() / exact < 0.001, "{area} vs {exact}");
    }

    #[test]
    fn symbols_stay_inside_their_background() {
        let bounds = |name: &str| {
            let g = layer_glyphs().into_iter().find(|g| g.0 == name).unwrap();
            g.1.bounding_box()
        };
        for icon in &ICONS {
            let [(bg, _), rest @ ..] = icon.layers else {
                unreachable!()
            };
            let outer = bounds(bg);
            for (sym, _) in rest {
                let inner = bounds(sym);
                assert!(
                    outer.contains(inner.origin())
                        && outer.contains(Point::new(inner.x1, inner.y1)),
                    "{sym} leaves {bg}"
                );
            }
        }
    }
}
