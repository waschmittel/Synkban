use actix_web::{web, HttpRequest, HttpResponse};
use std::path::PathBuf;

use crate::errors::AppError;
use crate::models::*;
use crate::store::{self, paths::check_due_date};

const MAX_ATTACHMENT_SIZE: usize = 50 * 1024 * 1024; // 50 MB

/// RFC 6266 download header: an ASCII fallback name for old clients plus the
/// exact UTF-8 name (RFC 5987).
fn content_disposition(filename: &str) -> String {
    let ascii: String = filename
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| {
            if c.is_ascii() && c != '"' && c != '\\' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let encoded: String = filename
        .bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.' {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect();
    format!("attachment; filename=\"{ascii}\"; filename*=UTF-8''{encoded}")
}

/// The card title reduced to letters, digits, spaces, `-` and `_` ("card" if
/// nothing remains), so the PDF name is safe on every OS.
fn pdf_file_stem(title: &str) -> String {
    let stem: String = title
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, ' ' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    match stem.trim() {
        "" => "card".to_string(),
        trimmed => trimmed.to_string(),
    }
}

/// Audit-log summary of the fields an update touches.
fn changed_fields(body: &UpdateCard) -> String {
    let changes: Vec<&str> = [
        (body.title.is_some(), "title"),
        (body.description.is_some(), "description"),
        (body.position.is_some(), "position"),
        (body.list_id.is_some(), "list_id"),
        (body.label_ids.is_some(), "labels"),
        (body.archived == Some(true), "archived"),
        (body.archived == Some(false), "restored"),
        (body.due_date.is_some(), "due_date"),
        (body.checklist.is_some(), "checklist"),
    ]
    .into_iter()
    .filter_map(|(changed, name)| changed.then_some(name))
    .collect();
    if changes.is_empty() {
        "no-op".to_string()
    } else {
        changes.join(", ")
    }
}

pub async fn create_card(
    data_dir: web::Data<PathBuf>,
    path: web::Path<String>,
    body: web::Json<CreateCard>,
) -> Result<HttpResponse, AppError> {
    if let Some(d) = body.due_date.as_deref() {
        check_due_date(d)?;
    }
    let list_id = path.into_inner();
    let card = store::audit_op(
        &data_dir,
        |dd| {
            store::create_card_with(
                dd,
                &list_id,
                &body.title,
                &body.label_ids,
                body.due_date.as_deref(),
            )
        },
        |c| {
            format!(
                "CREATE card \"{}\" (id: {}) in list {}",
                c.title, c.id, list_id
            )
        },
    )?;
    Ok(HttpResponse::Created().json(card))
}

pub async fn update_card(
    data_dir: web::Data<PathBuf>,
    path: web::Path<String>,
    body: web::Json<UpdateCard>,
) -> Result<HttpResponse, AppError> {
    if let Some(Some(d)) = &body.due_date {
        check_due_date(d)?;
    }
    let card_id = path.into_inner();
    let due_date = body.due_date.as_ref().map(|dd| dd.as_deref());
    let fields = changed_fields(&body);

    let checklist = body.checklist.clone();
    let card = store::audit_op(
        &data_dir,
        |dd| {
            store::update_card(
                dd,
                &card_id,
                CardPatch {
                    title: body.title.as_deref(),
                    description: body.description.as_deref(),
                    position: body.position,
                    list_id: body.list_id.as_deref(),
                    label_ids: body.label_ids.as_deref(),
                    archived: body.archived,
                    due_date,
                    checklist: checklist.clone(),
                },
            )
        },
        |c| format!("UPDATE card \"{}\" (id: {}) [{}]", c.title, c.id, fields),
    )?;
    Ok(HttpResponse::Ok().json(card))
}

pub async fn get_card_history(
    data_dir: web::Data<PathBuf>,
    path: web::Path<String>,
) -> Result<HttpResponse, AppError> {
    let history = store::get_card_history(&data_dir, &path.into_inner())?;
    Ok(HttpResponse::Ok().json(history))
}

pub async fn export_card_pdf(
    data_dir: web::Data<PathBuf>,
    path: web::Path<String>,
) -> Result<HttpResponse, AppError> {
    let export = store::export_card(&data_dir, &path.into_inner())?;
    let pdf = crate::pdf::render_card(&export)?;
    let disposition = content_disposition(&format!("{}.pdf", pdf_file_stem(&export.card.title)));
    Ok(HttpResponse::Ok()
        .content_type("application/pdf")
        .append_header(("Content-Disposition", disposition))
        .body(pdf))
}

pub async fn delete_card(
    data_dir: web::Data<PathBuf>,
    path: web::Path<String>,
) -> Result<HttpResponse, AppError> {
    let card_id = path.into_inner();
    store::audit_op(
        &data_dir,
        |dd| store::delete_card(dd, &card_id),
        |_| format!("DELETE card (id: {})", card_id),
    )?;
    Ok(HttpResponse::NoContent().finish())
}

pub async fn upload_attachment(
    data_dir: web::Data<PathBuf>,
    path: web::Path<String>,
    query: web::Query<AttachmentQuery>,
    body: web::Bytes,
    req: HttpRequest,
) -> Result<HttpResponse, AppError> {
    if body.len() > MAX_ATTACHMENT_SIZE {
        return Err(AppError::TooLarge);
    }
    let card_id = path.into_inner();
    let content_type = req
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let att = store::audit_op(
        &data_dir,
        |dd| store::create_attachment(dd, &card_id, &query.filename, &content_type, &body),
        |a| {
            format!(
                "CREATE attachment \"{}\" ({}, {} bytes) on card {}",
                a.filename, a.content_type, a.size, card_id
            )
        },
    )?;
    Ok(HttpResponse::Created().json(att))
}

pub async fn copy_attachment(
    data_dir: web::Data<PathBuf>,
    path: web::Path<String>,
    body: web::Json<CopyAttachment>,
) -> Result<HttpResponse, AppError> {
    let card_id = path.into_inner();
    let att = store::audit_op(
        &data_dir,
        |dd| store::copy_attachment(dd, &body.from_card, &body.att_id, &card_id),
        |a| {
            format!(
                "COPY attachment \"{}\" ({} → {}) from card {} to card {}",
                a.filename, body.att_id, a.id, body.from_card, card_id
            )
        },
    )?;
    Ok(HttpResponse::Created().json(att))
}

pub async fn download_attachment(
    data_dir: web::Data<PathBuf>,
    path: web::Path<(String, String)>,
) -> Result<HttpResponse, AppError> {
    let (card_id, att_id) = path.into_inner();
    let (att, data) = store::get_attachment_data(&data_dir, &card_id, &att_id)?;
    let disposition = content_disposition(&att.filename);
    Ok(HttpResponse::Ok()
        .content_type(att.content_type)
        .append_header(("Content-Disposition", disposition))
        .body(data))
}

pub async fn download_thumbnail(
    data_dir: web::Data<PathBuf>,
    path: web::Path<(String, String)>,
) -> Result<HttpResponse, AppError> {
    let (card_id, att_id) = path.into_inner();
    let data = store::get_thumbnail_data(&data_dir, &card_id, &att_id)?;
    Ok(HttpResponse::Ok().content_type("image/jpeg").body(data))
}

pub async fn delete_attachment(
    data_dir: web::Data<PathBuf>,
    path: web::Path<(String, String)>,
) -> Result<HttpResponse, AppError> {
    let (card_id, att_id) = path.into_inner();
    store::audit_op(
        &data_dir,
        |dd| store::delete_attachment(dd, &card_id, &att_id),
        |_| format!("DELETE attachment (id: {}) from card {}", att_id, card_id),
    )?;
    Ok(HttpResponse::NoContent().finish())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::is_valid_iso_date;

    #[test]
    fn attachment_disposition_has_ascii_fallback_and_utf8_name() {
        assert_eq!(
            content_disposition("Bericht \"ä\".txt"),
            "attachment; filename=\"Bericht ___.txt\"; filename*=UTF-8''Bericht%20%22%C3%A4%22.txt"
        );
    }

    #[test]
    fn pdf_name_keeps_only_safe_title_characters() {
        assert_eq!(pdf_file_stem("  Q3 Plan: ü/ß  "), "Q3 Plan_ ü_ß");
        assert_eq!(pdf_file_stem("???"), "___");
        assert_eq!(pdf_file_stem("   "), "card");
        assert_eq!(pdf_file_stem("\t"), "_");
        assert_eq!(
            content_disposition(&format!("{}.pdf", pdf_file_stem("Q3 Plan: ü/ß"))),
            "attachment; filename=\"Q3 Plan_ ___.pdf\"; filename*=UTF-8''Q3%20Plan_%20%C3%BC_%C3%9F.pdf"
        );
    }

    #[test]
    fn changed_fields_names_each_touched_field() {
        let body: UpdateCard = serde_json::from_value(serde_json::json!({
            "title": "T", "archived": false, "due_date": null
        }))
        .unwrap();
        assert_eq!(changed_fields(&body), "title, restored, due_date");
        let empty: UpdateCard = serde_json::from_value(serde_json::json!({})).unwrap();
        assert_eq!(changed_fields(&empty), "no-op");
    }

    #[test]
    fn valid_iso_dates() {
        assert!(is_valid_iso_date("2024-01-01"));
        assert!(is_valid_iso_date("2024-12-31"));
        assert!(is_valid_iso_date("2000-02-29"));
        assert!(is_valid_iso_date("1999-06-15"));
    }

    #[test]
    fn invalid_too_short() {
        assert!(!is_valid_iso_date("2024-1-1"));
    }

    #[test]
    fn invalid_not_a_date() {
        assert!(!is_valid_iso_date("not-a-date"));
    }

    #[test]
    fn invalid_wrong_separators() {
        assert!(!is_valid_iso_date("2024/01/01"));
    }

    #[test]
    fn invalid_month_zero() {
        assert!(!is_valid_iso_date("2024-00-01"));
    }

    #[test]
    fn invalid_month_thirteen() {
        assert!(!is_valid_iso_date("2024-13-01"));
    }

    #[test]
    fn invalid_day_zero() {
        assert!(!is_valid_iso_date("2024-01-00"));
    }

    #[test]
    fn invalid_day_thirtytwo() {
        assert!(!is_valid_iso_date("2024-01-32"));
    }

    #[test]
    fn invalid_empty() {
        assert!(!is_valid_iso_date(""));
    }

    #[test]
    fn invalid_no_dashes() {
        assert!(!is_valid_iso_date("20240101"));
    }

    #[test]
    fn invalid_year_zero() {
        assert!(!is_valid_iso_date("0000-01-01"));
    }

    #[test]
    fn invalid_calendar_days_and_non_leap_feb_29() {
        assert!(!is_valid_iso_date("2025-02-29"));
        assert!(!is_valid_iso_date("2026-02-30"));
        assert!(!is_valid_iso_date("2026-04-31"));
        assert!(!is_valid_iso_date("1900-02-29"));
        assert!(is_valid_iso_date("2024-02-29"));
        assert!(is_valid_iso_date("2000-02-29"));
    }
}
