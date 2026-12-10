pub mod config;
pub mod doc;
pub mod drafts;
pub mod errors;
pub mod fields;
#[cfg(test)]
mod golden;
pub mod guard;
pub mod handlers;
pub mod icon_font;
pub mod mirror;
pub mod models;
pub mod pdf;
pub mod schema;
pub mod store;
#[cfg(test)]
mod ts_bindings;

use actix_web::dev::Service;
use actix_web::middleware::from_fn;
use actix_web::{web, App, HttpRequest, HttpResponse, HttpServer};
pub use guard::AllowedHosts;
use include_dir::{include_dir, Dir};
use std::path::PathBuf;
use std::sync::{mpsc, Arc, Condvar, Mutex};

/// Marks whether the server was launched in Desktop Mode (`DESKTOP_TOKEN` set).
#[derive(Clone, Copy, Debug)]
pub struct DesktopMode(pub bool);

/// Wakes the Desktop Mode periodic readable-mirror scheduler immediately after
/// mirror settings change.
#[derive(Clone, Default)]
pub struct MirrorWake(Arc<(Mutex<bool>, Condvar)>);

impl MirrorWake {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn notify(&self) {
        let (lock, cv) = &*self.0;
        let mut woken = lock.lock().unwrap_or_else(|e| e.into_inner());
        *woken = true;
        cv.notify_all();
    }

    /// Sleeps for `dur` or until notified; a notification that came while
    /// not waiting returns at once.
    fn wait_timeout(&self, dur: std::time::Duration) {
        let (lock, cv) = &*self.0;
        let mut woken = lock.lock().unwrap_or_else(|e| e.into_inner());
        if !*woken {
            woken = cv
                .wait_timeout(woken, dur)
                .unwrap_or_else(|e| e.into_inner())
                .0;
        }
        *woken = false;
    }
}

/// Build version: the release tag or a dated snapshot, baked in by build.rs.
pub const VERSION: &str = env!("SYNKBAN_VERSION");

pub fn log_timestamp() -> String {
    let d = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap();
    let secs = d.as_secs();
    let time_secs = secs % 86400;
    let h = time_secs / 3600;
    let m = (time_secs % 3600) / 60;
    let s = time_secs % 60;
    format!("{:02}:{:02}:{:02}", h, m, s)
}

/// Returns (authorized, needs_cookie) for desktop-mode token auth.
/// `needs_cookie` is true when authorized via query param but no cookie yet (so middleware must set one).
pub fn check_token_auth(
    cookie_value: Option<&str>,
    query_string: &str,
    token: &str,
) -> (bool, bool) {
    let has_cookie = cookie_value.map(|v| v == token).unwrap_or(false);
    let has_query = query_string
        .split('&')
        .any(|p| p.strip_prefix("token=") == Some(token));
    let authorized = has_cookie || has_query;
    let needs_cookie = has_query && !has_cookie;
    (authorized, needs_cookie)
}

/// Registers all `/api/*` routes. Used by both web and desktop server configs and by integration tests.
pub fn configure_routes(cfg: &mut web::ServiceConfig) {
    // Body/query errors (malformed JSON, a broken field rule, unknown enum
    // variants) answer like every other 400 — `{"error": …}` — so the UI can
    // show the reason (ADR-0038).
    cfg.app_data(
        web::JsonConfig::default()
            .error_handler(|err, _| errors::AppError::from_json_payload(&err).into()),
    )
    .app_data(
        web::QueryConfig::default()
            .error_handler(|err, _| errors::AppError::from_query_payload(&err).into()),
    )
    .route(
        "/api/changes",
        web::get().to(handlers::boards::check_changes),
    )
    .route(
        "/api/warnings",
        web::get().to(handlers::boards::get_warnings),
    )
    .route("/api/cleanup", web::post().to(handlers::boards::cleanup))
    .route(
        "/api/settings",
        web::get().to(handlers::settings::get_settings),
    )
    .route(
        "/api/settings",
        web::put().to(handlers::settings::update_settings),
    )
    .route("/api/mirror/run", web::post().to(handlers::mirror::run_now))
    .route("/api/boards", web::get().to(handlers::boards::list_boards))
    .route("/api/draft", web::get().to(handlers::drafts::get_draft))
    .route(
        "/api/draft/{card_id}",
        web::put().to(handlers::drafts::save_draft),
    )
    .route(
        "/api/draft/{card_id}",
        web::delete().to(handlers::drafts::delete_draft),
    )
    .route(
        "/api/boards",
        web::post().to(handlers::boards::create_board),
    )
    .route(
        "/api/boards/archive",
        web::get().to(handlers::boards::list_archived_boards),
    )
    .route(
        "/api/boards/order",
        web::put().to(handlers::boards::reorder_boards),
    )
    .route(
        "/api/boards/{id}",
        web::get().to(handlers::boards::get_board),
    )
    .route(
        "/api/boards/{id}",
        web::put().to(handlers::boards::update_board),
    )
    .route(
        "/api/boards/{id}",
        web::delete().to(handlers::boards::delete_board),
    )
    .route(
        "/api/boards/{board_id}/archive",
        web::get().to(handlers::boards::get_archived_cards),
    )
    .route(
        "/api/boards/{board_id}/lists",
        web::post().to(handlers::lists::create_list),
    )
    .route(
        "/api/lists/{id}",
        web::put().to(handlers::lists::update_list),
    )
    .route(
        "/api/lists/{id}",
        web::delete().to(handlers::lists::delete_list),
    )
    .route(
        "/api/boards/{board_id}/labels",
        web::post().to(handlers::labels::create_label),
    )
    .route(
        "/api/boards/{board_id}/labels/order",
        web::put().to(handlers::labels::reorder_labels),
    )
    .route(
        "/api/labels/{id}",
        web::put().to(handlers::labels::update_label),
    )
    .route(
        "/api/labels/{id}",
        web::delete().to(handlers::labels::delete_label),
    )
    .route(
        "/api/lists/{list_id}/cards",
        web::post().to(handlers::cards::create_card),
    )
    .route(
        "/api/cards/{id}",
        web::put().to(handlers::cards::update_card),
    )
    .route(
        "/api/cards/{id}/history",
        web::get().to(handlers::cards::get_card_history),
    )
    .route(
        "/api/cards/{id}/pdf",
        web::get().to(handlers::cards::export_card_pdf),
    )
    .route(
        "/api/cards/{id}",
        web::delete().to(handlers::cards::delete_card),
    )
    .route(
        "/api/cards/{card_id}/attachments",
        web::post().to(handlers::cards::upload_attachment),
    )
    .route(
        "/api/cards/{card_id}/attachments/copy",
        web::post().to(handlers::cards::copy_attachment),
    )
    .route(
        "/api/cards/{card_id}/attachments/{att_id}",
        web::get().to(handlers::cards::download_attachment),
    )
    .route(
        "/api/cards/{card_id}/attachments/{att_id}/thumb",
        web::get().to(handlers::cards::download_thumbnail),
    )
    .route(
        "/api/cards/{card_id}/attachments/{att_id}",
        web::delete().to(handlers::cards::delete_attachment),
    );
}

static STATIC_DIR: Dir = include_dir!("$CARGO_MANIFEST_DIR/static");

/// Cache-Control (and optional extra header) for embedded PWA metadata files.
fn pwa_headers(path: &str) -> Option<(&'static str, Option<(&'static str, &'static str)>)> {
    if path == "sw.js" {
        Some(("no-cache", Some(("Service-Worker-Allowed", "/"))))
    } else if path == "manifest.webmanifest" {
        Some(("public, max-age=3600", None))
    } else if path == "favicon.png" || path == "apple-touch-icon.png" || path.starts_with("icons/")
    {
        Some(("public, max-age=86400", None))
    } else {
        None
    }
}

fn embedded_mime(path: &str) -> String {
    // mime_guess has no entry for `.webmanifest` and some platforms omit `.wasm`.
    if path.ends_with(".webmanifest") {
        "application/manifest+json".to_string()
    } else if path.ends_with(".wasm") {
        "application/wasm".to_string()
    } else {
        mime_guess::from_path(path)
            .first_or_octet_stream()
            .to_string()
    }
}

async fn serve_embedded(req: HttpRequest) -> HttpResponse {
    let path = req.path().trim_start_matches('/');

    if let Some(file) = STATIC_DIR.get_file(path) {
        let mime = embedded_mime(path);
        let mut res = HttpResponse::Ok();
        res.content_type(mime);
        if let Some((cache_control, extra)) = pwa_headers(path) {
            res.insert_header(("Cache-Control", cache_control));
            if let Some((k, v)) = extra {
                res.insert_header((k, v));
            }
        }
        return res.body(file.contents());
    }

    match STATIC_DIR.get_file("index.html") {
        Some(file) => HttpResponse::Ok()
            .content_type("text/html")
            .body(file.contents()),
        None => HttpResponse::NotFound().body("Not found"),
    }
}

/// Run the startup reconcile (legacy attachment migration + garbage, ADR-0004)
/// and log its result. Best-effort: a failure is logged but never blocks startup.
fn reconcile_attachments(data_dir: &std::path::Path) {
    match store::gc::reconcile(data_dir) {
        Ok(actions) => {
            let ops = store::drain_file_ops(data_dir);
            if !ops.is_empty() {
                println!(
                    "[{}] RECONCILE data ({} action(s))\n{}",
                    log_timestamp(),
                    actions,
                    ops.join("\n")
                );
            }
        }
        Err(e) => eprintln!("[{}] RECONCILE failed: {e}", log_timestamp()),
    }
}

pub async fn run_server(
    host: &str,
    port: u16,
    data_dir: &str,
    allowed_hosts: AllowedHosts,
) -> std::io::Result<()> {
    let data_dir = PathBuf::from(data_dir);
    std::fs::create_dir_all(&data_dir)?;
    reconcile_attachments(&data_dir);

    let bind = format!("{host}:{port}");
    println!("Server running at http://{bind}");
    println!("Data directory: {}", data_dir.display());
    match &allowed_hosts {
        AllowedHosts::Any => println!("Allowed hosts: any (set ALLOWED_HOSTS to restrict)"),
        AllowedHosts::List(l) => println!("Allowed hosts: {}", l.join(", ")),
    }
    let allowed_hosts = web::Data::new(allowed_hosts);

    HttpServer::new(move || {
        App::new()
            .wrap(from_fn(guard::middleware))
            .app_data(allowed_hosts.clone())
            .app_data(web::Data::new(DesktopMode(false)))
            .app_data(web::Data::new(data_dir.clone()))
            .app_data(web::PayloadConfig::new(MAX_PAYLOAD))
            .configure(configure_routes)
            .default_service(web::get().to(serve_embedded))
    })
    .keep_alive(KEEP_ALIVE)
    .bind(&bind)?
    .run()
    .await
}

/// Idle keep-alive, longer than clients' own (Node's agent: 5 s). At actix's
/// default 5 s both sides close together and a request on the reused socket
/// gets ECONNRESET (Node doesn't retry; e2e API calls flaked).
const KEEP_ALIVE: std::time::Duration = std::time::Duration::from_secs(75);

/// Request body limit: a 50 MB attachment (checked by its handler for a
/// clear 413) plus headroom, so the upload isn't cut off before that check.
const MAX_PAYLOAD: usize = 52 * 1024 * 1024;

fn start_mirror_scheduler(data_dir: PathBuf, wake: MirrorWake) {
    std::thread::spawn(move || {
        // Brief startup settle before checking whether a periodic mirror is due.
        wake.wait_timeout(std::time::Duration::from_secs(3));
        loop {
            let cfg = config::load();
            let sched = cfg.mirror_schedule.unwrap_or_default();
            if cfg
                .mirror_dir
                .as_deref()
                .is_some_and(|d| !d.trim().is_empty())
                && mirror::is_schedule_due(sched, mirror::state::now_ms())
            {
                let _ = mirror::run_configured_mirror(&data_dir);
            }
            wake.wait_timeout(std::time::Duration::from_secs(60));
        }
    });
}

pub async fn run_desktop_server(
    data_dir: &str,
    token: &str,
    port_tx: mpsc::Sender<u16>,
) -> std::io::Result<()> {
    let data_dir = PathBuf::from(data_dir);
    std::fs::create_dir_all(&data_dir)?;
    reconcile_attachments(&data_dir);
    let mirror_wake = MirrorWake::new();
    start_mirror_scheduler(data_dir.clone(), mirror_wake.clone());
    let token = token.to_string();
    let data_dir_display = data_dir.display().to_string();

    let server = HttpServer::new(move || {
        let token = token.clone();
        App::new()
            .wrap_fn(move |req, srv| {
                let token = token.clone();
                let cookie_value = req.cookie("synkban_token").map(|c| c.value().to_string());
                let query = req.query_string().to_string();
                let (authorized, needs_cookie) =
                    check_token_auth(cookie_value.as_deref(), &query, &token);
                let fut = srv.call(req);
                async move {
                    if !authorized {
                        return Err(actix_web::error::ErrorForbidden(""));
                    }
                    let mut res = fut.await?;
                    if needs_cookie {
                        res.response_mut().headers_mut().append(
                            actix_web::http::header::SET_COOKIE,
                            format!("synkban_token={}; Path=/; HttpOnly; SameSite=Strict", token)
                                .parse()
                                .unwrap(),
                        );
                    }
                    Ok(res)
                }
            })
            // Outermost: rejects foreign hosts/origins before the token check.
            .wrap(from_fn(guard::middleware))
            .app_data(web::Data::new(AllowedHosts::loopback()))
            .app_data(web::Data::new(DesktopMode(true)))
            .app_data(web::Data::new(mirror_wake.clone()))
            .app_data(web::Data::new(data_dir.clone()))
            .app_data(web::PayloadConfig::new(MAX_PAYLOAD))
            .configure(configure_routes)
            .default_service(web::get().to(serve_embedded))
    })
    .keep_alive(KEEP_ALIVE)
    .bind("127.0.0.1:0")?;

    let port = server.addrs()[0].port();
    println!("Desktop server at http://127.0.0.1:{port} (token-protected)");
    println!("Data directory: {data_dir_display}");
    port_tx.send(port).ok();

    server.run().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn log_timestamp_format() {
        let ts = log_timestamp();
        assert_eq!(ts.len(), 8);
        assert_eq!(&ts[2..3], ":");
        assert_eq!(&ts[5..6], ":");
        let h: u32 = ts[0..2].parse().unwrap();
        let m: u32 = ts[3..5].parse().unwrap();
        let s: u32 = ts[6..8].parse().unwrap();
        assert!(h < 24);
        assert!(m < 60);
        assert!(s < 60);
    }

    #[test]
    fn token_auth_cookie_only() {
        let (auth, needs) = check_token_auth(Some("tok123"), "", "tok123");
        assert!(auth);
        assert!(!needs);
    }

    #[test]
    fn token_auth_query_only() {
        let (auth, needs) = check_token_auth(None, "token=tok123", "tok123");
        assert!(auth);
        assert!(needs);
    }

    #[test]
    fn token_auth_query_with_other_params() {
        let (auth, needs) = check_token_auth(None, "foo=bar&token=tok123&baz=qux", "tok123");
        assert!(auth);
        assert!(needs);
    }

    #[test]
    fn token_auth_both_cookie_and_query() {
        let (auth, needs) = check_token_auth(Some("tok123"), "token=tok123", "tok123");
        assert!(auth);
        assert!(!needs);
    }

    #[test]
    fn token_auth_wrong_cookie() {
        let (auth, needs) = check_token_auth(Some("wrong"), "", "tok123");
        assert!(!auth);
        assert!(!needs);
    }

    #[test]
    fn token_auth_wrong_query() {
        let (auth, needs) = check_token_auth(None, "token=wrong", "tok123");
        assert!(!auth);
        assert!(!needs);
    }

    #[test]
    fn token_auth_no_credentials() {
        let (auth, needs) = check_token_auth(None, "", "tok123");
        assert!(!auth);
        assert!(!needs);
    }

    #[test]
    fn token_auth_empty_query_string() {
        let (auth, needs) = check_token_auth(None, "foo=bar", "tok123");
        assert!(!auth);
        assert!(!needs);
    }

    #[test]
    fn token_auth_substring_not_a_match() {
        // ensure token=tok12 doesn't match token=tok123 prefix
        let (auth, _) = check_token_auth(None, "token=tok12", "tok123");
        assert!(!auth);
    }

    #[test]
    fn pwa_headers_cover_metadata_paths() {
        assert_eq!(
            pwa_headers("sw.js"),
            Some(("no-cache", Some(("Service-Worker-Allowed", "/"))))
        );
        assert_eq!(
            pwa_headers("manifest.webmanifest"),
            Some(("public, max-age=3600", None))
        );
        assert_eq!(
            pwa_headers("apple-touch-icon.png"),
            Some(("public, max-age=86400", None))
        );
        assert_eq!(
            pwa_headers("favicon.png"),
            Some(("public, max-age=86400", None))
        );
        assert_eq!(
            pwa_headers("icons/icon-192.png"),
            Some(("public, max-age=86400", None))
        );
        assert_eq!(pwa_headers("index.html"), None);
    }

    #[test]
    fn embedded_mime_handles_wasm_and_webmanifest() {
        assert_eq!(
            embedded_mime("manifest.webmanifest"),
            "application/manifest+json"
        );
        assert_eq!(embedded_mime("assets/glue-123.wasm"), "application/wasm");
    }
}
