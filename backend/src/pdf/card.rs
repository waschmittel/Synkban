//! The card's sections, top to bottom, then footnotes and the page footer.

use std::collections::HashMap;

use serde_json::Value;

use super::blocks::{heading_level, section_end, Frame};
use super::fonts::{Face, Fonts};
use super::images::prepare_picture;
use super::layout::{Align, Layout, Op};
use super::node::node_type;
use super::style::*;
use super::text::{parse_md, plain_md, Span};
use super::CardExport;
use crate::errors::AppError;
use crate::models::{Attachment, ChecklistItem, Label};

const DESCRIPTION: &str = "Description";
/// Indent of checklist and attachment items, past their marker.
const ITEM_INDENT: f32 = 20.0;
const CHIP_SIZE: f32 = 9.0;
const CHIP_PAD_X: f32 = 6.0;
const CHIP_H: f32 = 15.0;
const ATTACHMENT_SIZE: f32 = 10.0;
const FOOTER_SIZE: f32 = 8.0;
/// Footer width kept free of the title for the page number.
const PAGE_NUMBER_W: f32 = 90.0;

pub(super) fn layout_card(export: &CardExport) -> Result<Layout, AppError> {
    let card = &export.card;
    let mut l = Layout::new(Fonts::load()?);
    l.thumbs = inline_pictures(export);
    title(&mut l, export);
    label_chips(&mut l, &export.labels);
    if let Some(due) = &card.due_date {
        due_date(&mut l, due);
    }
    description(&mut l, &card.description);
    checklist(&mut l, &card.checklist);
    attachments(&mut l, &export.attachments);
    l.finish_notes();
    footer(&mut l, &card.title);
    Ok(l)
}

/// JPEGs for the description's inline images by attachment id: the prepared
/// original where there is one, else the thumbnail.
fn inline_pictures(export: &CardExport) -> HashMap<String, Vec<u8>> {
    let mut pictures: HashMap<String, Vec<u8>> = export
        .attachments
        .iter()
        .filter_map(|(a, t)| Some((a.id.clone(), t.clone()?)))
        .collect();
    for (id, bytes) in &export.originals {
        if let Some(jpeg) = prepare_picture(bytes) {
            pictures.insert(id.clone(), jpeg);
        }
    }
    pictures
}

/// Title, then board and export time (to the minute).
fn title(l: &mut Layout, export: &CardExport) {
    let mut title = Vec::new();
    parse_md(&export.card.title, true, false, &mut title);
    l.flow(
        &title,
        MARGIN,
        CONTENT_W,
        TextStyle::new(20.0, INK),
        Align::Left,
        false,
    );
    l.gap(4.0);
    let status = export.exported_at.get(..16).unwrap_or(&export.exported_at);
    let meta = Span::plain(format!(
        "Board: {}   \u{b7}   Status: {status} UTC",
        plain_md(&export.board_title)
    ));
    l.flow(
        &[meta],
        MARGIN,
        CONTENT_W,
        TextStyle::new(9.0, MUTED),
        Align::Left,
        false,
    );
    l.gap(8.0);
}

fn label_chips(l: &mut Layout, labels: &[Label]) {
    if labels.is_empty() {
        return;
    }
    let mut cx = 0.0;
    l.ensure(CHIP_H);
    for label in labels {
        let name = l.fonts.truncate(
            Face::Regular,
            &plain_md(&label.name),
            CHIP_SIZE,
            CONTENT_W - 2.0 * CHIP_PAD_X,
        );
        let chip_w = l.fonts.runs_width(Face::Regular, &name, CHIP_SIZE) + 2.0 * CHIP_PAD_X;
        if cx > 0.0 && cx + chip_w > CONTENT_W {
            cx = 0.0;
            l.gap(CHIP_H + 4.0);
            l.ensure(CHIP_H);
        }
        chip(l, MARGIN + cx, chip_w, &name, hex_color(&label.color));
        cx += chip_w + 5.0;
    }
    l.gap(CHIP_H + 8.0);
}

fn chip(l: &mut Layout, x: f32, w: f32, name: &str, bg: Rgb) {
    let y = l.y;
    l.rect(x, y, w, CHIP_H, bg);
    l.text_runs(
        x + CHIP_PAD_X,
        y + 10.5,
        Face::Regular,
        CHIP_SIZE,
        contrast_ink(bg),
        name,
    );
}

fn due_date(l: &mut Layout, due: &str) {
    l.flow(
        &[Span::bold("Due: "), Span::plain(due)],
        MARGIN,
        CONTENT_W,
        Frame::BODY.style(),
        Align::Left,
        false,
    );
    l.gap(4.0);
}

fn description(l: &mut Layout, description: &str) {
    match serde_json::from_str::<Value>(description) {
        Ok(doc) => rich_description(l, doc),
        Err(_) if !description.trim().is_empty() => plain_description(l, description),
        Err(_) => {}
    }
}

fn rich_description(l: &mut Layout, mut doc: Value) {
    let Some(Value::Array(mut content)) = doc.get_mut("content").map(Value::take) else {
        return;
    };
    let footnotes = if content.last().and_then(node_type) == Some("footnote_list") {
        content.pop()
    } else {
        None
    };
    l.load_footnotes(footnotes.as_ref(), &content);
    if content.is_empty() {
        return;
    }
    // The section heading is kept with the first heading's section, or else
    // with the first block only (a big first block must not drag it away).
    let by_heading = heading_level(&content[0]).is_some();
    let first = &content[..if by_heading {
        section_end(&content, 0)
    } else {
        1
    }];
    // A first block over half a page (e.g. a paragraph of big images)
    // flows from where the title is instead of moving as a whole.
    let max = if by_heading { f32::MAX } else { KEEP_MAX };
    l.keep_together_up_to(max, &|l| {
        l.heading_rule(DESCRIPTION, 0.0);
        l.blocks_inner(first, Frame::BODY, true);
    });
    l.blocks(&content[first.len()..], Frame::BODY);
}

/// A description that isn't ProseMirror JSON: paragraphs at blank lines.
fn plain_description(l: &mut Layout, text: &str) {
    l.heading_rule(DESCRIPTION, 0.0);
    for para in text.split("\n\n") {
        l.flow(
            &[Span::plain(para)],
            MARGIN,
            CONTENT_W,
            Frame::BODY.style(),
            Align::Left,
            true,
        );
        l.gap(5.0);
    }
}

/// Header and items move to a fresh page as a unit when they fit one.
fn checklist(l: &mut Layout, items: &[ChecklistItem]) {
    if items.is_empty() {
        return;
    }
    let done = items.iter().filter(|i| i.done).count();
    l.keep_together_up_to(f32::MAX, &|l| {
        l.heading_rule(&format!("Checklist ({done}/{})", items.len()), 0.0);
        for item in items {
            let (mark, color) = if item.done {
                ("\u{2611}", MUTED)
            } else {
                ("\u{2610}", INK)
            };
            l.marker = Some((mark.to_string(), MARGIN));
            l.flow(
                &[Span::plain(&item.text)],
                MARGIN + ITEM_INDENT,
                CONTENT_W - ITEM_INDENT,
                TextStyle::new(BODY_SIZE, color),
                Align::Left,
                false,
            );
            l.marker = None;
            l.gap(2.0);
        }
    });
}

/// Header and file list stay together; images follow. Images already shown
/// inline in the description aren't repeated here.
fn attachments(l: &mut Layout, all: &[(Attachment, Option<Vec<u8>>)]) {
    let attachments: Vec<_> = all
        .iter()
        .filter(|(att, _)| !l.thumb_idx.contains_key(&att.id))
        .collect();
    if attachments.is_empty() {
        return;
    }
    let (x, w) = (MARGIN + ITEM_INDENT, CONTENT_W - ITEM_INDENT);
    let list_h: f32 = attachments
        .iter()
        .map(|(att, _)| {
            let lines = l
                .fonts
                .wrap(&attachment_spans(att), ATTACHMENT_SIZE, w, INK);
            lines.len() as f32 * ATTACHMENT_SIZE * LINE_SPACING + 2.0
        })
        .sum();
    l.heading_rule(&format!("Attachments ({})", attachments.len()), list_h);
    for (att, _) in &attachments {
        l.marker = Some((BULLET.to_string(), MARGIN + 2.0));
        l.flow(
            &attachment_spans(att),
            x,
            w,
            TextStyle::new(ATTACHMENT_SIZE, INK),
            Align::Left,
            false,
        );
        l.marker = None;
        l.gap(2.0);
    }
    l.gap(6.0);
    l.gallery(&attachments);
}

fn attachment_spans(att: &Attachment) -> [Span; 2] {
    [
        Span::plain(&att.filename),
        Span::plain(format!(
            "  {} \u{b7} {}",
            human_size(att.size),
            att.content_type
        )),
    ]
}

fn human_size(n: u64) -> String {
    const UNITS: [&str; 4] = ["B", "KB", "MB", "GB"];
    let mut v = n as f64;
    let mut u = 0;
    while v >= 1024.0 && u < UNITS.len() - 1 {
        v /= 1024.0;
        u += 1;
    }
    if u == 0 {
        format!("{n} B")
    } else {
        format!("{v:.1} {}", UNITS[u])
    }
}

/// Rule, card title and page number on every page.
fn footer(l: &mut Layout, title: &str) {
    let total = l.pages.len();
    let title = l.fonts.truncate(
        Face::Regular,
        &plain_md(title),
        FOOTER_SIZE,
        CONTENT_W - PAGE_NUMBER_W,
    );
    let mut title_runs = Vec::new();
    let mut x = MARGIN;
    for (face, text) in l.fonts.runs(Face::Regular, &title) {
        let w = l.fonts.width(face, &text, FOOTER_SIZE);
        title_runs.push((face, text, x));
        x += w;
    }
    let y = PAGE_H - 36.0;
    for (i, ops) in l.pages.iter_mut().enumerate() {
        let number = format!("Page {} / {total}", i + 1);
        let number_w = l.fonts.width(Face::Regular, &number, FOOTER_SIZE);
        ops.push(Op::Rect {
            x: MARGIN,
            y: y - 12.0,
            w: CONTENT_W,
            h: HAIRLINE,
            color: RULE,
        });
        for (face, text, x) in &title_runs {
            ops.push(Op::Text {
                x: *x,
                y,
                face: *face,
                size: FOOTER_SIZE,
                color: MUTED,
                text: text.clone(),
            });
        }
        ops.push(Op::Text {
            x: PAGE_W - MARGIN - number_w,
            y,
            face: Face::Regular,
            size: FOOTER_SIZE,
            color: MUTED,
            text: number,
        });
    }
}
