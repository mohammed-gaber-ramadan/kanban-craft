//! Kanban Craft server.
//!
//! Usage:
//!   kanban-craft            start the server (runs migrations first unless
//!                           TC_MIGRATE_ON_START=false)
//!   kanban-craft migrate    apply database migrations and exit
//!   kanban-craft check-config   validate configuration and exit
//!
//! Configuration comes from environment variables (and a `.env` file in the
//! working directory, if present). See `.env.example`.

mod config;

use anyhow::Context;
use config::Config;
use std::net::SocketAddr;
use std::time::Duration;
use tc_http::{router, AppState};
use tc_store::Db;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let _ = dotenvy::dotenv();
    let config = Config::from_env()?;
    init_logging(&config);

    match std::env::args().nth(1).as_deref() {
        None | Some("serve") => serve(config).await,
        Some("migrate") => {
            tc_store::migrate(&config.database_owner_url()?)
                .await
                .context("migration failed")?;
            tracing::info!("migrations applied");
            Ok(())
        }
        Some("check-config") => {
            tracing::info!(bind = %config.bind, env = %config.env, "configuration is valid");
            Ok(())
        }
        Some(other) => {
            anyhow::bail!("unknown command `{other}` (expected serve, migrate or check-config)")
        }
    }
}

fn init_logging(config: &Config) {
    let filter = EnvFilter::try_new(&config.log_filter).unwrap_or_else(|_| EnvFilter::new("info"));
    let builder = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_target(true);
    if config.log_json {
        builder.json().flatten_event(true).init();
    } else {
        builder.init();
    }
}

async fn serve(config: Config) -> anyhow::Result<()> {
    if config.migrate_on_start {
        tc_store::migrate(&config.database_owner_url()?)
            .await
            .context("migration failed")?;
        tracing::info!("migrations applied");
    }
    let db = Db::connect(&config.database_url, config.max_connections)
        .await
        .context("cannot connect to PostgreSQL with TC_DATABASE_URL")?;
    if !db.migrations_applied().await.unwrap_or(false) {
        anyhow::bail!("database migrations are not applied; run `kanban-craft migrate`");
    }
    std::fs::create_dir_all(&config.data_dir).context("cannot create TC_DATA_DIR")?;

    // Housekeeping: drop expired sessions, old access tokens and remembered AI
    // client requests hourly.
    let housekeeping = db.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(3600));
        loop {
            tick.tick().await;
            match housekeeping.delete_expired_sessions().await {
                Ok(n) if n > 0 => tracing::info!(removed = n, "expired sessions removed"),
                Ok(_) => {}
                Err(e) => tracing::warn!(error = %e, "session cleanup failed"),
            }
            if let Err(e) = housekeeping.prune_agent_records().await {
                tracing::warn!(error = %e, "access token cleanup failed");
            }
        }
    });

    let state = AppState::new(db, config.http_settings());
    let hub = state.hub.clone();
    let tunnel = state.tunnel.clone();
    state.exports.clean_up().await;
    // The automation scheduler (scheduled, due-date and rule runs).
    if state.settings.automation.worker {
        tc_http::automation::spawn_worker(state.clone());
    }
    let app = router(state);
    let listener = tokio::net::TcpListener::bind(config.bind)
        .await
        .with_context(|| format!("cannot listen on {}", config.bind))?;
    tracing::info!(
        url = %format!("http://{}", config.bind),
        env = %config.env,
        web_dir = ?config.web_dir,
        "Kanban Craft is running"
    );
    tokio::spawn(tunnel.clone().resume());
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        shutdown_signal().await;
        // Close live-update sockets so stopping never waits for them.
        hub.close();
    })
    .await?;
    tunnel.stop().await;
    tracing::info!("stopped");
    Ok(())
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
    tracing::info!("shutdown requested");
}
