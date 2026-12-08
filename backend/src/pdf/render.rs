//! Replays laid-out ops onto krilla pages as a PDF/A-2u document.

use krilla::action::LinkAction;
use krilla::annotation::{Annotation, LinkAnnotation, Target};
use krilla::color::rgb;
use krilla::configure::{Archival, ConfigurationBuilder};
use krilla::geom::{PathBuilder, Point, Rect, Size, Transform};
use krilla::metadata::{DateTime, Metadata};
use krilla::page::PageSettings;
use krilla::paint::{Fill, LineCap, LineJoin, Stroke};
use krilla::surface::Surface;
use krilla::text::TextDirection;
use krilla::{Document, SerializeSettings};

use super::alert::draw_alert_icon;
use super::layout::{Layout, Op};
use super::style::{Rgb, PAGE_H, PAGE_W};
use super::text::plain_md;
use super::{internal, CardExport};
use crate::errors::AppError;

pub(super) fn replay(l: &Layout, export: &CardExport) -> Result<Vec<u8>, AppError> {
    let mut doc = pdfa_document()?;
    doc.set_metadata(metadata(export));
    for ops in &l.pages {
        let mut page = doc.start_page_with(
            PageSettings::from_wh(PAGE_W, PAGE_H).ok_or_else(|| internal("page size"))?,
        );
        let mut links = Vec::new();
        let mut s = page.surface();
        for op in ops {
            draw(&mut s, op, l, &mut links);
        }
        s.finish();
        for a in links {
            page.add_annotation(a);
        }
        page.finish();
    }
    doc.finish().map_err(|e| internal(&format!("{e:?}")))
}

/// A document that krilla validates against PDF/A-2u on `finish`.
fn pdfa_document() -> Result<Document, AppError> {
    let configuration = ConfigurationBuilder::new()
        .with_archival_validator(Archival::A2_U)
        .finish()
        .map_err(|e| internal(&format!("{e:?}")))?;
    Ok(Document::new_with(SerializeSettings {
        configuration,
        ..Default::default()
    }))
}

fn metadata(export: &CardExport) -> Metadata {
    let title = plain_md(&export.card.title);
    let meta = Metadata::new()
        .title(if title.trim().is_empty() {
            "Untitled card".into()
        } else {
            title
        })
        .creator("Synkban".into())
        .producer("Synkban".into());
    match parse_timestamp(&export.exported_at) {
        Some(dt) => meta.creation_date(dt),
        None => meta,
    }
}

/// Draws `op`; links become annotations, added once the page is drawn.
fn draw(s: &mut Surface<'_>, op: &Op, l: &Layout, links: &mut Vec<Annotation>) {
    match op {
        Op::Text {
            x,
            y,
            face,
            size,
            color,
            text,
        } => {
            s.set_fill(Some(fill(*color)));
            s.draw_text(
                Point::from_xy(*x, *y),
                l.fonts.kr[*face as usize].clone(),
                *size,
                text,
                false,
                if face.rtl() {
                    TextDirection::RightToLeft
                } else {
                    TextDirection::Auto
                },
            );
        }
        Op::Rect { x, y, w, h, color } => {
            let Some(r) = Rect::from_xywh(*x, *y, *w, *h) else {
                return;
            };
            let mut pb = PathBuilder::new();
            pb.push_rect(r);
            if let Some(path) = pb.finish() {
                s.set_fill(Some(fill(*color)));
                s.draw_path(&path);
            }
        }
        Op::Image { idx, x, y, w, h } => {
            if let Some(size) = Size::from_wh(*w, *h) {
                s.push_transform(&Transform::from_translate(*x, *y));
                s.draw_image(l.images[*idx].clone(), size);
                s.pop();
            }
        }
        Op::Link { x, y, w, h, url } => {
            if let Some(r) = Rect::from_xywh(*x, *y, *w, *h) {
                let target = Target::Action(LinkAction::new(url.clone()).into());
                links.push(Annotation::new_link(
                    LinkAnnotation::new(r, target),
                    Some(url.clone()),
                ));
            }
        }
        Op::AlertIcon {
            kind,
            x,
            y,
            size,
            color,
        } => draw_alert_icon(s, *kind, *x, *y, *size, *color),
    }
}

pub(super) fn fill(c: Rgb) -> Fill {
    Fill {
        paint: rgb::Color::new(c[0], c[1], c[2]).into(),
        ..Default::default()
    }
}

pub(super) fn stroke(c: Rgb, width: f32) -> Stroke {
    Stroke {
        paint: rgb::Color::new(c[0], c[1], c[2]).into(),
        width,
        line_cap: LineCap::Round,
        line_join: LineJoin::Round,
        ..Default::default()
    }
}

/// `YYYY-MM-DD HH:MM:SS` as a PDF date.
fn parse_timestamp(ts: &str) -> Option<DateTime> {
    let n = |r: std::ops::Range<usize>| ts.get(r)?.parse::<u32>().ok();
    Some(
        DateTime::new(n(0..4)? as u16)
            .month(n(5..7)? as u8)
            .day(n(8..10)? as u8)
            .hour(n(11..13)? as u8)
            .minute(n(14..16)? as u8)
            .second(n(17..19)? as u8),
    )
}
