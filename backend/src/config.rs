//! App-level configuration file: `~/.config/synkban/synkban.toml`.
//!
//! Holds the configured data directory plus UI settings that must persist
//! server-side: the desktop shell serves the UI from a random port on every
//! launch, and browser localStorage is scoped per origin (scheme+host+port),
//! so nothing stored client-side survives a desktop restart.
//!
//! The config dir is overridable via `SYNKBAN_CONFIG_DIR` (used by the e2e
//! harness to keep tests away from the real user config).

use crate::models::{MirrorSchedule, StartupView, Theme};
use serde::de::{DeserializeOwned, IntoDeserializer};
use serde::{Deserialize, Deserializer, Serialize};
use std::io;
use std::path::PathBuf;
use std::sync::Mutex;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Config {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data_dir: Option<String>,
    #[serde(
        default,
        deserialize_with = "lenient",
        skip_serializing_if = "Option::is_none"
    )]
    pub startup_view: Option<StartupView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_board_id: Option<String>,
    #[serde(
        default,
        deserialize_with = "lenient",
        skip_serializing_if = "Option::is_none"
    )]
    pub theme: Option<Theme>,
    /// Desktop-only readable mirror output directory.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mirror_dir: Option<String>,
    /// Desktop-only readable mirror schedule.
    #[serde(
        default,
        deserialize_with = "lenient",
        skip_serializing_if = "Option::is_none"
    )]
    pub mirror_schedule: Option<MirrorSchedule>,
}

/// A choice the app doesn't know (hand-edited file) reads as unset instead
/// of discarding the whole file.
fn lenient<'de, T: DeserializeOwned, D: Deserializer<'de>>(d: D) -> Result<Option<T>, D::Error> {
    Ok(Option::<String>::deserialize(d)?.and_then(|s| {
        T::deserialize(IntoDeserializer::<serde::de::value::Error>::into_deserializer(s)).ok()
    }))
}

/// Serializes read-modify-write cycles from concurrent PUT /api/settings.
static CONFIG_LOCK: Mutex<()> = Mutex::new(());

fn home_dir() -> PathBuf {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

pub fn config_dir() -> PathBuf {
    std::env::var_os("SYNKBAN_CONFIG_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| home_dir().join(".config").join("synkban"))
}

pub fn config_path() -> PathBuf {
    config_dir().join("synkban.toml")
}

pub fn default_data_dir() -> PathBuf {
    config_dir().join("data")
}

/// Missing or unreadable file yields the default config — the file only
/// exists once a setting has been changed.
pub fn load() -> Config {
    match std::fs::read_to_string(config_path()) {
        Ok(text) => toml::from_str(&text).unwrap_or_else(|e| {
            eprintln!(
                "warning: {} is not valid TOML ({e}); using defaults",
                config_path().display()
            );
            Config::default()
        }),
        Err(_) => Config::default(),
    }
}

fn save(config: &Config) -> io::Result<()> {
    let text = toml::to_string_pretty(config)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    std::fs::create_dir_all(config_dir())?;
    std::fs::write(config_path(), text)
}

/// Atomically load, mutate, and persist the config. Returns the saved state.
pub fn update(mutate: impl FnOnce(&mut Config)) -> io::Result<Config> {
    let _guard = CONFIG_LOCK.lock().unwrap();
    let mut config = load();
    mutate(&mut config);
    save(&config)?;
    Ok(config)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_toml() {
        let config = Config {
            data_dir: Some("/tmp/x".into()),
            startup_view: Some(StartupView::Last),
            last_board_id: None,
            theme: Some(Theme::Dark),
            mirror_dir: None,
            mirror_schedule: None,
        };
        let text = toml::to_string_pretty(&config).unwrap();
        let parsed: Config = toml::from_str(&text).unwrap();
        assert_eq!(parsed.data_dir.as_deref(), Some("/tmp/x"));
        assert_eq!(parsed.startup_view, Some(StartupView::Last));
        assert_eq!(parsed.theme, Some(Theme::Dark));
        assert!(text.contains("theme = \"dark\""), "{text}");
        assert!(parsed.last_board_id.is_none());
        assert!(!text.contains("last_board_id"));
    }

    #[test]
    fn empty_file_is_default() {
        let parsed: Config = toml::from_str("").unwrap();
        assert!(parsed.data_dir.is_none());
        assert!(parsed.startup_view.is_none());
    }

    #[test]
    fn unknown_choice_reads_as_unset_and_keeps_the_rest() {
        let parsed: Config = toml::from_str(
            "data_dir = \"/d\"\ntheme = \"purple\"\nstartup_view = \"last\"\nmirror_schedule = \"hourly\"\n",
        )
        .unwrap();
        assert_eq!(parsed.data_dir.as_deref(), Some("/d"));
        assert_eq!(parsed.theme, None);
        assert_eq!(parsed.startup_view, Some(StartupView::Last));
        assert_eq!(parsed.mirror_schedule, None);
    }
}
