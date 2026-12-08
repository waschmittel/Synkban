//! Card → PDF/A-2u renderer.
//!
//! Layout is a small hand-rolled flow engine (`layout`): block content
//! (`blocks`, `code`, `table`, `alert`, `images`) is laid out top-down into
//! per-page lists of drawing ops, then the ops are replayed onto krilla
//! pages (`render`). Two passes because the footer needs the final page count.
//!
//! PDF/A: krilla's `Archival::A2_U` validator embeds an ICC-based colour
//! space, XMP metadata and an output intent, and fails the export if the
//! document breaks the standard. Every font is embedded (subsetted) — the
//! DejaVu family is compiled into the binary, so output doesn't depend on
//! what's installed. Characters without a glyph are replaced by `?` before
//! drawing, because PDF/A forbids `.notdef` glyphs.

mod alert;
mod blocks;
mod card;
mod code;
mod fonts;
mod footnotes;
mod images;
mod layout;
mod node;
mod render;
mod style;
mod table;
mod text;
mod wrap;

use std::collections::HashMap;

use crate::errors::AppError;
use crate::models::{Attachment, Card, Label};

/// Everything the renderer needs about one card, gathered by the store.
pub struct CardExport {
    pub card: Card,
    pub board_title: String,
    /// The card's labels, in the board's display order.
    pub labels: Vec<Label>,
    /// Attachment record plus its JPEG thumbnail (images only).
    pub attachments: Vec<(Attachment, Option<Vec<u8>>)>,
    /// Original files of the images the description shows inline, by
    /// attachment id (embedded instead of the thumbnail).
    pub originals: HashMap<String, Vec<u8>>,
    /// `YYYY-MM-DD HH:MM:SS` UTC, stamped into the PDF metadata.
    pub exported_at: String,
}

pub fn render_card(export: &CardExport) -> Result<Vec<u8>, AppError> {
    render::replay(&card::layout_card(export)?, export)
}

fn internal(msg: &str) -> AppError {
    AppError::Io(std::io::Error::other(format!("PDF export: {msg}")))
}

#[cfg(test)]
mod tests;
