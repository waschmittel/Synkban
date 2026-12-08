pub mod boards;
pub mod cards;
pub mod drafts;
pub mod labels;
pub mod lists;
pub mod mirror;
pub mod settings;

use actix_web::web;

use crate::DesktopMode;

/// Whether the server runs in Desktop Mode (absent app data: web).
pub(crate) fn is_desktop(mode: &Option<web::Data<DesktopMode>>) -> bool {
    mode.as_ref().is_some_and(|d| d.0)
}
