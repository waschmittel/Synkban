use actix_web::error::{JsonPayloadError, QueryPayloadError};
use actix_web::{HttpResponse, ResponseError};
use serde_json::error::Category;
use std::fmt;

#[derive(Debug)]
pub enum AppError {
    NotFound(String),
    Io(std::io::Error),
    TooLarge,
    BadRequest(String),
    /// 409: the request would need an explicit confirmation flag.
    Conflict(String),
}

impl AppError {
    /// `Io` error for content that can't be (de)serialised.
    pub fn invalid_data(e: impl Into<Box<dyn std::error::Error + Send + Sync>>) -> Self {
        AppError::Io(std::io::Error::new(std::io::ErrorKind::InvalidData, e))
    }

    /// A body that didn't parse. A rejected value (a `fields` rule, an
    /// unknown variant, a wrong type, a missing field) reads as serde's bare
    /// message, without actix's "Json deserialize error: " and serde's
    /// " at line … column …" (ADR-0038); malformed JSON keeps both.
    pub fn from_json_payload(err: &JsonPayloadError) -> Self {
        let msg = match err {
            JsonPayloadError::Deserialize(e) if e.classify() == Category::Data => {
                let full = e.to_string();
                let at = format!(" at line {} column {}", e.line(), e.column());
                full.strip_suffix(&at).unwrap_or(&full).to_string()
            }
            _ => err.to_string(),
        };
        AppError::BadRequest(msg)
    }

    /// A query string that didn't parse, as its bare serde message.
    pub fn from_query_payload(err: &QueryPayloadError) -> Self {
        AppError::BadRequest(match err {
            QueryPayloadError::Deserialize(e) => e.to_string(),
            _ => err.to_string(),
        })
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            AppError::NotFound(msg) => write!(f, "Not found: {msg}"),
            AppError::Io(e) => write!(f, "IO error: {e}"),
            AppError::TooLarge => write!(f, "Payload too large"),
            AppError::BadRequest(msg) => write!(f, "Bad request: {msg}"),
            AppError::Conflict(msg) => write!(f, "Conflict: {msg}"),
        }
    }
}

impl ResponseError for AppError {
    fn error_response(&self) -> HttpResponse {
        match self {
            AppError::NotFound(msg) => {
                HttpResponse::NotFound().json(serde_json::json!({"error": msg}))
            }
            AppError::Io(e) => HttpResponse::InternalServerError()
                .json(serde_json::json!({"error": e.to_string()})),
            AppError::TooLarge => HttpResponse::PayloadTooLarge()
                .json(serde_json::json!({"error": "File too large (max 50 MB)"})),
            AppError::BadRequest(msg) => {
                HttpResponse::BadRequest().json(serde_json::json!({"error": msg}))
            }
            AppError::Conflict(msg) => {
                HttpResponse::Conflict().json(serde_json::json!({"error": msg}))
            }
        }
    }
}

impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        AppError::Io(e)
    }
}
