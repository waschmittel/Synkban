use actix_web::{web, HttpResponse};
use std::path::{Path, PathBuf};

use crate::config;
use crate::errors::AppError;
use crate::handlers::is_desktop;
use crate::models::{SettingsResponse, UpdateSettings};
use crate::{log_timestamp, mirror, store, DesktopMode, MirrorWake};

/// last_board_id self-heals: an id that no longer resolves to an active board
/// (deleted or archived) is reported as absent, so the startup redirect can
/// never point at a dead board.
fn settings_response(data_dir: &Path, cfg: &config::Config, is_desktop: bool) -> SettingsResponse {
    let last_board_id = cfg.last_board_id.clone().filter(|id| {
        store::list_boards(data_dir)
            .map(|boards| boards.iter().any(|b| b.id == *id))
            .unwrap_or(false)
    });
    SettingsResponse {
        startup_view: cfg
            .startup_view
            .clone()
            .unwrap_or_else(|| "overview".into()),
        theme: cfg.theme.clone().unwrap_or_else(|| "system".into()),
        last_board_id,
        data_dir: data_dir.display().to_string(),
        configured_data_dir: cfg.data_dir.clone(),
        default_data_dir: config::default_data_dir().display().to_string(),
        mirror_dir: cfg.mirror_dir.clone().filter(|_| is_desktop),
        mirror_schedule: cfg
            .mirror_schedule
            .clone()
            .filter(|_| is_desktop)
            .unwrap_or_else(|| "off".into()),
        mirror_status: is_desktop.then(mirror::load_status),
    }
}

pub async fn get_settings(
    data_dir: web::Data<PathBuf>,
    desktop_mode: Option<web::Data<DesktopMode>>,
) -> Result<HttpResponse, AppError> {
    let cfg = config::load();
    Ok(HttpResponse::Ok().json(settings_response(
        &data_dir,
        &cfg,
        is_desktop(&desktop_mode),
    )))
}

pub async fn update_settings(
    data_dir: web::Data<PathBuf>,
    desktop_mode: Option<web::Data<DesktopMode>>,
    mirror_wake: Option<web::Data<MirrorWake>>,
    body: web::Json<UpdateSettings>,
) -> Result<HttpResponse, AppError> {
    let is_desktop = is_desktop(&desktop_mode);
    check_general_settings(&body)?;
    let mirror_changes = mirror_changes(&body, is_desktop, &data_dir)?;

    let mut mirror_dir_changed = false;
    let cfg = config::update(|c| {
        apply_general_settings(&body, c);
        if let Some(m) = &mirror_changes {
            mirror_dir_changed = m.apply(c);
        }
    })?;

    if mirror_dir_changed {
        mirror::reset_status();
    }
    if mirror_changes.is_some() {
        if let Some(w) = mirror_wake {
            w.notify();
        }
    }

    println!(
        "[{}] UPDATE settings\n    wrote {}",
        log_timestamp(),
        config::config_path().display()
    );
    Ok(HttpResponse::Ok().json(settings_response(&data_dir, &cfg, is_desktop)))
}

/// 400 unless `value` is one of `allowed`.
fn check_choice(field: &str, value: &str, allowed: &[&str]) -> Result<(), AppError> {
    if allowed.contains(&value) {
        return Ok(());
    }
    Err(AppError::BadRequest(format!(
        "{field} must be {}, got \"{value}\"",
        one_of(allowed)
    )))
}

/// `"a" or "b"`, `"a", "b", or "c"`.
fn one_of(choices: &[&str]) -> String {
    let quoted: Vec<String> = choices.iter().map(|c| format!("\"{c}\"")).collect();
    match quoted.as_slice() {
        [] => String::new(),
        [only] => only.clone(),
        [a, b] => format!("{a} or {b}"),
        [init @ .., last] => format!("{}, or {last}", init.join(", ")),
    }
}

fn check_general_settings(body: &UpdateSettings) -> Result<(), AppError> {
    if let Some(view) = &body.startup_view {
        check_choice("startup_view", view, &["overview", "last"])?;
    }
    if let Some(theme) = &body.theme {
        check_choice("theme", theme, &["system", "light", "dark"])?;
    }
    if let Some(Some(dir)) = &body.data_dir {
        if dir.trim().is_empty() {
            return Err(AppError::BadRequest("data_dir must not be empty".into()));
        }
    }
    Ok(())
}

fn apply_general_settings(body: &UpdateSettings, c: &mut config::Config) {
    if let Some(view) = &body.startup_view {
        c.startup_view = Some(view.clone());
    }
    if let Some(theme) = &body.theme {
        c.theme = Some(theme.clone());
    }
    if let Some(id) = &body.last_board_id {
        c.last_board_id = id.clone();
    }
    if let Some(dir) = &body.data_dir {
        c.data_dir = dir.as_ref().map(|d| d.trim().to_string());
    }
}

/// Validated Readable Mirror settings to store; `None` leaves a field unchanged.
struct MirrorChanges {
    dir: Option<Option<String>>,
    schedule: Option<String>,
}

impl MirrorChanges {
    /// Returns whether the mirror folder changed.
    fn apply(&self, c: &mut config::Config) -> bool {
        let mut dir_changed = false;
        if let Some(dir) = &self.dir {
            dir_changed = c.mirror_dir != *dir;
            c.mirror_dir = dir.clone();
        }
        if let Some(schedule) = &self.schedule {
            c.mirror_schedule = (schedule != "off").then(|| schedule.clone());
        }
        dir_changed
    }
}

/// The request's mirror settings (Desktop Mode only), or `None` if it has
/// none. A schedule needs a folder: clearing the folder alone turns its
/// schedule off, enabling one without a folder is rejected.
fn mirror_changes(
    body: &UpdateSettings,
    is_desktop: bool,
    data_dir: &Path,
) -> Result<Option<MirrorChanges>, AppError> {
    if body.mirror_dir.is_none() && body.mirror_schedule.is_none() {
        return Ok(None);
    }
    if !is_desktop {
        return Err(AppError::BadRequest(
            "Readable mirror is only configurable in Desktop Mode; use `synkban export <dir>` on a server".into(),
        ));
    }
    if let Some(schedule) = &body.mirror_schedule {
        check_choice("mirror_schedule", schedule, &["off", "daily", "weekly"])?;
    }
    let dir = match &body.mirror_dir {
        Some(Some(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Err(AppError::BadRequest("mirror_dir must not be empty".into()));
            }
            mirror::validate_mirror_dir(Path::new(trimmed), data_dir, &config::config_dir())?;
            Some(Some(trimmed.to_string()))
        }
        Some(None) => Some(None),
        None => None,
    };

    let current = config::load();
    let resulting_dir = match &dir {
        Some(d) => d.as_deref(),
        None => current.mirror_dir.as_deref(),
    };
    let resulting_schedule = body
        .mirror_schedule
        .as_deref()
        .or(current.mirror_schedule.as_deref())
        .unwrap_or("off");
    let schedule = if resulting_dir.is_none() && resulting_schedule != "off" {
        if body.mirror_dir == Some(None) && body.mirror_schedule.is_none() {
            Some("off".to_string())
        } else {
            return Err(AppError::BadRequest(
                "Choose a mirror folder before enabling a schedule".into(),
            ));
        }
    } else {
        body.mirror_schedule.clone()
    };
    Ok(Some(MirrorChanges { dir, schedule }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn choice_errors_list_the_allowed_values() {
        assert!(check_choice("theme", "dark", &["system", "light", "dark"]).is_ok());
        let msg = |r: Result<(), AppError>| match r {
            Err(AppError::BadRequest(m)) => m,
            other => panic!("expected BadRequest, got {other:?}"),
        };
        assert_eq!(
            msg(check_choice("startup_view", "x", &["overview", "last"])),
            "startup_view must be \"overview\" or \"last\", got \"x\""
        );
        assert_eq!(
            msg(check_choice("theme", "", &["system", "light", "dark"])),
            "theme must be \"system\", \"light\", or \"dark\", got \"\""
        );
        assert_eq!(one_of(&["only"]), "\"only\"");
    }

    #[test]
    fn mirror_changes_apply_reports_a_changed_folder_and_drops_off() {
        let mut c = config::Config {
            mirror_dir: Some("/a".into()),
            mirror_schedule: Some("daily".into()),
            ..Default::default()
        };
        let same = MirrorChanges {
            dir: Some(Some("/a".into())),
            schedule: Some("off".into()),
        };
        assert!(!same.apply(&mut c));
        assert_eq!(c.mirror_schedule, None);
        let cleared = MirrorChanges {
            dir: Some(None),
            schedule: None,
        };
        assert!(cleared.apply(&mut c));
        assert_eq!(c.mirror_dir, None);
    }
}
