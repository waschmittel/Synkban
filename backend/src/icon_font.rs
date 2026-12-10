//! Synkban Icons: a small COLRv0 colour font with the eight status icons that
//! icon codes like `(/)` turn into (ADR-0041). One file serves the PDF
//! (`pdf/fonts.rs`), the Readable Mirror (`mirror/assets.rs`) and the web UI
//! (`app.css`). It is generated from `icon_font/design.rs` by a test: the
//! committed file must match, `UPDATE_GOLDEN=1 cargo test --lib icon_font`
//! rewrites it.

#[cfg(test)]
mod design;

/// The font file, owned by the frontend (Vite bundles it) like `schema.json`.
pub const ICON_FONT: &[u8] = include_bytes!("../../frontend/src/assets/synkban-icons.ttf");

/// CSS `unicode-range` of the font: the icons plus VARIATION SELECTOR-16.
/// `app.css` repeats it (checked by a test).
pub const UNICODE_RANGE: &str =
    "U+2139, U+26A0, U+26D4, U+2705, U+274C, U+2753, U+2795, U+2B50, U+FE0F";

#[cfg(test)]
mod build {
    use super::design::{Icon, ADVANCE, ICONS, PALETTE, UPM};
    use write_fonts::tables::cmap::Cmap;
    use write_fonts::tables::colr::{BaseGlyph, Colr, Layer};
    use write_fonts::tables::cpal::{ColorRecord, Cpal};
    use write_fonts::tables::glyf::{Bbox, GlyfLocaBuilder, Glyph, SimpleGlyph};
    use write_fonts::tables::head::{Flags, Head, MacStyle};
    use write_fonts::tables::hhea::Hhea;
    use write_fonts::tables::hmtx::{Hmtx, LongMetric};
    use write_fonts::tables::maxp::Maxp;
    use write_fonts::tables::name::{Name, NameRecord};
    use write_fonts::tables::os2::{Os2, SelectionFlags};
    use write_fonts::tables::post::Post;
    use write_fonts::types::{FWord, Fixed, GlyphId, GlyphId16, LongDateTime, NameId, Tag, UfWord};
    use write_fonts::FontBuilder;

    const ASCENDER: i16 = 800;
    const DESCENDER: i16 = -200;
    /// VARIATION SELECTOR-16 maps to an empty glyph, so a pasted `⚠️` (with
    /// the emoji selector) is still drawn by this font, not the system's.
    const VS16: char = '\u{FE0F}';

    struct G {
        name: String,
        glyph: Glyph,
        advance: u16,
    }

    fn simple(path: &kurbo::BezPath, overlaps: bool) -> Glyph {
        let mut g = SimpleGlyph::from_bezpath(path).expect("valid outline");
        g.overlaps = overlaps;
        Glyph::Simple(g)
    }

    fn bbox(g: &Glyph) -> Option<Bbox> {
        match g {
            Glyph::Simple(s) => Some(s.bbox),
            _ => None,
        }
    }

    /// The font file's bytes; deterministic (fixed dates, sorted tables).
    pub fn font() -> Vec<u8> {
        let layers = super::design::layer_glyphs();
        let mut glyphs = vec![
            G {
                name: ".notdef".into(),
                glyph: Glyph::Empty,
                advance: ADVANCE,
            },
            G {
                name: "uniFE0F".into(),
                glyph: Glyph::Empty,
                advance: 0,
            },
        ];
        let first_icon = glyphs.len();
        for Icon { ch, layers: l } in &ICONS {
            let bg = &layers.iter().find(|g| g.0 == l[0].0).unwrap().1;
            glyphs.push(G {
                name: format!("uni{:04X}", *ch as u32),
                glyph: simple(bg, false),
                advance: ADVANCE,
            });
        }
        let first_layer = glyphs.len();
        for (name, path, overlaps) in &layers {
            glyphs.push(G {
                name: (*name).into(),
                glyph: simple(path, *overlaps),
                advance: ADVANCE,
            });
        }
        let gid = |i: usize| GlyphId16::new(i as u16);
        let layer_gid =
            |name: &str| gid(first_layer + layers.iter().position(|g| g.0 == name).unwrap());

        // COLRv0: base glyphs (sorted by id) pointing into one layer list.
        let (mut bases, mut layer_records) = (Vec::new(), Vec::new());
        for (i, icon) in ICONS.iter().enumerate() {
            bases.push(BaseGlyph::new(
                gid(first_icon + i),
                layer_records.len() as u16,
                icon.layers.len() as u16,
            ));
            layer_records.extend(
                icon.layers
                    .iter()
                    .map(|(name, color)| Layer::new(layer_gid(name), *color)),
            );
        }
        let colr = Colr::new(
            bases.len() as u16,
            Some(bases),
            Some(layer_records.clone()),
            layer_records.len() as u16,
        );
        let colors: Vec<_> = PALETTE
            .iter()
            .map(|c| ColorRecord::new(*c as u8, (c >> 8) as u8, (c >> 16) as u8, 0xFF))
            .collect();
        let cpal = Cpal::new(
            colors.len() as u16,
            1,
            colors.len() as u16,
            Some(colors),
            vec![0],
        );

        let mut mappings: Vec<_> = ICONS
            .iter()
            .enumerate()
            .map(|(i, icon)| (icon.ch, GlyphId::new((first_icon + i) as u32)))
            .collect();
        mappings.push((VS16, GlyphId::new(1)));
        let cmap = Cmap::from_mappings(mappings).expect("no cmap conflicts");

        let mut glyf = GlyfLocaBuilder::new();
        let (mut max_points, mut max_contours) = (0u16, 0u16);
        let mut total = Bbox {
            x_min: i16::MAX,
            y_min: i16::MAX,
            x_max: i16::MIN,
            y_max: i16::MIN,
        };
        let mut metrics = Vec::new();
        for g in &glyphs {
            glyf.add_glyph(&g.glyph).expect("valid glyph");
            let b = bbox(&g.glyph);
            if let Glyph::Simple(s) = &g.glyph {
                max_points = max_points.max(s.contours.iter().map(|c| c.len() as u16).sum());
                max_contours = max_contours.max(s.contours.len() as u16);
            }
            if let Some(b) = b {
                total = Bbox {
                    x_min: total.x_min.min(b.x_min),
                    y_min: total.y_min.min(b.y_min),
                    x_max: total.x_max.max(b.x_max),
                    y_max: total.y_max.max(b.y_max),
                };
            }
            metrics.push(LongMetric::new(g.advance, b.map_or(0, |b| b.x_min)));
        }
        let (glyf, loca, loca_format) = glyf.build();
        assert!(
            total.y_max <= ASCENDER && total.y_min >= DESCENDER,
            "icons leave the line: {total:?}"
        );

        // 2026-12-10, fixed so the file is reproducible.
        let date = LongDateTime::new(3_879_705_600);
        let head = Head::new(
            Fixed::from_f64(1.0),
            0,
            Flags::BASELINE_AT_Y_0 | Flags::LSB_AT_X_0,
            UPM,
            date,
            date,
            total.x_min,
            total.y_min,
            total.x_max,
            total.y_max,
            MacStyle::empty(),
            8,
            loca_format as i16,
        );
        let min_rsb = metrics
            .iter()
            .zip(&glyphs)
            .filter_map(|(m, g)| bbox(&g.glyph).map(|b| m.advance as i16 - b.x_max))
            .min()
            .unwrap_or(0);
        let hhea = Hhea::new(
            FWord::new(ASCENDER),
            FWord::new(DESCENDER),
            FWord::new(0),
            UfWord::new(ADVANCE),
            FWord::new(total.x_min),
            FWord::new(min_rsb),
            FWord::new(total.x_max),
            1,
            0,
            0,
            glyphs.len() as u16,
        );
        let maxp = Maxp {
            num_glyphs: glyphs.len() as u16,
            max_points: Some(max_points),
            max_contours: Some(max_contours),
            max_composite_points: Some(0),
            max_composite_contours: Some(0),
            max_zones: Some(1),
            max_twilight_points: Some(0),
            max_storage: Some(0),
            max_function_defs: Some(0),
            max_instruction_defs: Some(0),
            max_stack_elements: Some(0),
            max_size_of_instructions: Some(0),
            max_component_elements: Some(0),
            max_component_depth: Some(0),
        };
        let os2 = Os2 {
            x_avg_char_width: ADVANCE as i16,
            us_weight_class: 400,
            us_width_class: 5,
            fs_type: 0, // installable: embeddable in PDFs
            ach_vend_id: Tag::new(b"NONE"),
            fs_selection: SelectionFlags::REGULAR | SelectionFlags::USE_TYPO_METRICS,
            us_first_char_index: ICONS[0].ch as u16,
            us_last_char_index: VS16 as u16,
            s_typo_ascender: ASCENDER,
            s_typo_descender: DESCENDER,
            s_typo_line_gap: 0,
            us_win_ascent: ASCENDER as u16,
            us_win_descent: (-DESCENDER) as u16,
            ul_code_page_range_1: Some(0),
            ul_code_page_range_2: Some(0),
            sx_height: Some(0),
            s_cap_height: Some(0),
            us_default_char: Some(0),
            us_break_char: Some(0),
            us_max_context: Some(0),
            ..Default::default()
        };
        let records = [
            (
                NameId::COPYRIGHT_NOTICE,
                "Copyright (c) 2026 Daniel Flassak",
            ),
            (NameId::FAMILY_NAME, "Synkban Icons"),
            (NameId::SUBFAMILY_NAME, "Regular"),
            (NameId::UNIQUE_ID, "Synkban Icons Regular 1.000"),
            (NameId::FULL_NAME, "Synkban Icons Regular"),
            (NameId::VERSION_STRING, "Version 1.000"),
            (NameId::POSTSCRIPT_NAME, "SynkbanIcons-Regular"),
            (NameId::LICENSE_DESCRIPTION, "MIT License"),
        ];
        let name = Name::new(
            records
                .iter()
                .map(|(id, s)| NameRecord::new(3, 1, 0x409, *id, s.to_string().into()))
                .collect(),
        );
        let post = Post::new_v2(glyphs.iter().map(|g| g.name.as_str()));
        let hmtx = Hmtx::new(metrics, vec![]);

        let mut fb = FontBuilder::new();
        fb.add_table(&head).unwrap();
        fb.add_table(&hhea).unwrap();
        fb.add_table(&maxp).unwrap();
        fb.add_table(&os2).unwrap();
        fb.add_table(&hmtx).unwrap();
        fb.add_table(&cmap).unwrap();
        fb.add_table(&loca).unwrap();
        fb.add_table(&glyf).unwrap();
        fb.add_table(&name).unwrap();
        fb.add_table(&post).unwrap();
        fb.add_table(&colr).unwrap();
        fb.add_table(&cpal).unwrap();
        fb.build()
    }

    /// An SVG sheet of all icons in their colours, for reviewing a change.
    pub fn preview_svg() -> String {
        let layers = super::design::layer_glyphs();
        let size = ADVANCE as f64;
        let mut out = format!(
            "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {} {}\" width=\"{}\" height=\"64\">\n",
            size * ICONS.len() as f64,
            size,
            64 * ICONS.len()
        );
        for (i, icon) in ICONS.iter().enumerate() {
            // Font units are y-up with the baseline at 0; SVG is y-down.
            out.push_str(&format!(
                "<g transform=\"translate({} {}) scale(1 -1)\"><title>U+{:04X}</title>\n",
                i as f64 * size,
                ASCENDER,
                icon.ch as u32
            ));
            for (name, color) in icon.layers {
                let path = &layers.iter().find(|g| g.0 == *name).unwrap().1;
                out.push_str(&format!(
                    "  <path fill=\"#{:06X}\" d=\"{}\"/>\n",
                    PALETTE[*color as usize],
                    path.to_svg()
                ));
            }
            out.push_str("</g>\n");
        }
        out.push_str("</svg>\n");
        out
    }
}

#[cfg(test)]
mod tests {
    use super::build::{font, preview_svg};
    use super::design::{ICONS, PALETTE};
    use super::ICON_FONT;
    use rustybuzz::ttf_parser::{Face, GlyphId, RgbaColor};
    use std::path::Path;

    #[test]
    fn committed_font_is_up_to_date() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let ttf = root.join("frontend/src/assets/synkban-icons.ttf");
        let svg = root.join("docs/icon-font-preview.svg");
        let actual = font();
        if std::env::var_os("UPDATE_GOLDEN").is_some() {
            std::fs::write(&ttf, &actual).unwrap();
            std::fs::write(&svg, preview_svg()).unwrap();
            return;
        }
        assert!(
            ICON_FONT == actual,
            "{ttf:?} is stale; run UPDATE_GOLDEN=1 cargo test --lib icon_font"
        );
        crate::golden::assert_file(&svg, &preview_svg());
    }

    #[test]
    fn unicode_range_and_frontend_match_the_font() {
        let mut chars: Vec<char> = ICONS.iter().map(|i| i.ch).collect();
        chars.push('\u{FE0F}');
        let range: Vec<_> = chars
            .iter()
            .map(|c| format!("U+{:04X}", *c as u32))
            .collect();
        assert_eq!(super::UNICODE_RANGE, range.join(", "));
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../frontend/src");
        let css = std::fs::read_to_string(root.join("styles/app.css")).unwrap();
        assert!(
            css.contains(&format!("unicode-range: {};", super::UNICODE_RANGE)),
            "app.css @font-face is out of step"
        );
        // The icon codes insert exactly these characters.
        let codes = std::fs::read_to_string(root.join("shared/iconCodes.ts")).unwrap();
        for icon in &ICONS {
            assert!(
                codes.contains(&format!("\"{}\"", icon.ch)),
                "iconCodes.ts lacks {}",
                icon.ch
            );
        }
    }

    #[test]
    fn is_deterministic() {
        assert_eq!(font(), font());
    }

    /// Paints a glyph's COLR layers, collecting their colours.
    struct Colors(Vec<RgbaColor>);
    impl<'a> rustybuzz::ttf_parser::colr::Painter<'a> for Colors {
        fn outline_glyph(&mut self, _: GlyphId) {}
        fn paint(&mut self, paint: rustybuzz::ttf_parser::colr::Paint<'a>) {
            if let rustybuzz::ttf_parser::colr::Paint::Solid(c) = paint {
                self.0.push(c);
            }
        }
        fn push_clip(&mut self) {}
        fn push_clip_box(&mut self, _: rustybuzz::ttf_parser::colr::ClipBox) {}
        fn pop_clip(&mut self) {}
        fn push_layer(&mut self, _: rustybuzz::ttf_parser::colr::CompositeMode) {}
        fn pop_layer(&mut self) {}
        fn push_transform(&mut self, _: rustybuzz::ttf_parser::Transform) {}
        fn pop_transform(&mut self) {}
    }

    #[test]
    fn maps_each_icon_to_a_colour_glyph_with_its_layers() {
        let face = Face::parse(ICON_FONT, 0).unwrap();
        assert_eq!(
            face.names()
                .into_iter()
                .find_map(|n| (n.name_id == 1).then(|| n.to_string()).flatten())
                .as_deref(),
            Some("Synkban Icons")
        );
        for icon in &ICONS {
            let g = face
                .glyph_index(icon.ch)
                .unwrap_or_else(|| panic!("no glyph for {}", icon.ch));
            assert!(face.is_color_glyph(g), "{} is not a colour glyph", icon.ch);
            assert_eq!(face.glyph_hor_advance(g), Some(1000));
            let mut colors = Colors(vec![]);
            face.paint_color_glyph(g, 0, RgbaColor::new(0, 0, 0, 255), &mut colors)
                .unwrap();
            let expected: Vec<_> = icon
                .layers
                .iter()
                .map(|(_, i)| {
                    let c = PALETTE[*i as usize];
                    RgbaColor::new((c >> 16) as u8, (c >> 8) as u8, c as u8, 255)
                })
                .collect();
            assert_eq!(colors.0, expected, "{}", icon.ch);
        }
        let vs16 = face.glyph_index('\u{FE0F}').unwrap();
        assert_eq!(face.glyph_hor_advance(vs16), Some(0));
        // Nothing else: letters, digits and space come from the text font.
        for c in ['a', 'A', '0', ' ', '(', ')', '\u{2714}', '😀'] {
            assert!(face.glyph_index(c).is_none(), "{c:?}");
        }
    }

    #[test]
    fn loads_for_pdf_drawing_and_shaping() {
        assert!(krilla::text::Font::new(ICON_FONT.to_vec().into(), 0).is_some());
        let face = rustybuzz::Face::from_slice(ICON_FONT, 0).unwrap();
        let mut buf = rustybuzz::UnicodeBuffer::new();
        buf.push_str("\u{2705}\u{26A0}\u{FE0F}");
        let shaped = rustybuzz::shape(&face, &[], buf);
        let advances: Vec<_> = shaped
            .glyph_positions()
            .iter()
            .map(|p| p.x_advance)
            .collect();
        // HarfBuzz folds the selector into the icon's cluster: no extra width.
        assert_eq!(advances, [1000, 1000]);
    }
}
