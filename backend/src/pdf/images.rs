//! Pictures: inline description images (ADR-0020) and the attachment gallery.

use krilla::image::Image;
use serde_json::Value;

use super::layout::{Layout, Op};
use super::node::{attr_str, node_type};
use super::style::*;
use crate::models::Attachment;

/// Longest side of an embedded picture: ~300 dpi on a full-width line, which
/// keeps the PDF small while staying sharp in print.
pub(super) const PICTURE_MAX_PX: u32 = 2000;
/// Longest side of an attachment gallery thumbnail.
const GALLERY_MAX: f32 = 230.0;

/// A picture file (PNG, JPEG, GIF, WebP…) as JPEG bytes for the PDF: scaled
/// down to `PICTURE_MAX_PX`, transparency flattened onto white. `None` when it
/// cannot be decoded.
pub(super) fn prepare_picture(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut img = image::load_from_memory(bytes).ok()?;
    if img.width().max(img.height()) > PICTURE_MAX_PX {
        img = img.resize(
            PICTURE_MAX_PX,
            PICTURE_MAX_PX,
            image::imageops::FilterType::Lanczos3,
        );
    }
    let mut rgba = img.to_rgba8();
    for px in rgba.pixels_mut() {
        let a = u16::from(px[3]);
        for c in &mut px.0[..3] {
            *c = ((u16::from(*c) * a + 255 * (255 - a)) / 255) as u8;
        }
    }
    let rgb = image::DynamicImage::ImageRgba8(rgba).to_rgb8();
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 90)
        .encode_image(&rgb)
        .ok()?;
    Some(out)
}

/// A JPEG with a drawable (non-empty) size.
fn decode_jpeg(bytes: &[u8]) -> Option<Image> {
    let img = Image::from_jpeg(bytes.to_vec().into(), false).ok()?;
    let (w, h) = img.size();
    (w > 0 && h > 0).then_some(img)
}

/// `img` at its natural size (1px = 1pt), scaled down to fit `max_w`×`max_h`.
fn fit(img: &Image, max_w: f32, max_h: f32) -> (f32, f32) {
    let (iw, ih) = img.size();
    let scale = (max_w / iw as f32).min(max_h / ih as f32).min(1.0);
    (iw as f32 * scale, ih as f32 * scale)
}

impl Layout {
    /// Index of the embedded picture for an `image` node whose attachment has
    /// a decodable thumbnail; other nodes (and dangling references) fall back
    /// to their text placeholder.
    pub fn inline_image(&mut self, node: &Value) -> Option<usize> {
        if node_type(node) != Some("image") {
            return None;
        }
        let att = attr_str(node, "att")?;
        if let Some(&idx) = self.thumb_idx.get(att) {
            return Some(idx);
        }
        let img = decode_jpeg(self.thumbs.get(att)?)?;
        self.images.push(img);
        self.thumb_idx
            .insert(att.to_string(), self.images.len() - 1);
        Some(self.images.len() - 1)
    }

    /// Draws picture `idx` on its own line `w` wide: neither wider than the
    /// line nor higher than half the text area of a page.
    pub fn place_inline_image(&mut self, idx: usize, x: f32, w: f32, size: f32) {
        let (iw, ih) = fit(&self.images[idx], w, MAX_IMAGE_H);
        self.ensure(ih);
        let y = self.y;
        self.draw_marker(y + size * BASELINE, size);
        self.page().push(Op::Image {
            idx,
            x,
            y,
            w: iw,
            h: ih,
        });
        self.y += ih + 5.0;
    }

    /// Image thumbnails, packed left to right and wrapped.
    pub fn gallery(&mut self, atts: &[&(Attachment, Option<Vec<u8>>)]) {
        let (mut cx, mut row_h) = (0.0f32, 0.0f32);
        for (_, thumb) in atts {
            let Some(img) = thumb.as_deref().and_then(decode_jpeg) else {
                continue;
            };
            let (w, h) = fit(&img, GALLERY_MAX, GALLERY_MAX);
            if cx > 0.0 && cx + w > CONTENT_W {
                self.y += row_h + 8.0;
                cx = 0.0;
                row_h = 0.0;
            }
            if self.y + h > BOTTOM && self.y > TOP {
                self.new_page();
                cx = 0.0;
                row_h = 0.0;
            }
            self.images.push(img);
            let idx = self.images.len() - 1;
            let y = self.y;
            self.page().push(Op::Image {
                idx,
                x: MARGIN + cx,
                y,
                w,
                h,
            });
            cx += w + 10.0;
            row_h = row_h.max(h);
        }
        self.y += row_h;
    }
}
