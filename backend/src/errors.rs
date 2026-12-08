use actix_web::{HttpResponse, ResponseError};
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
