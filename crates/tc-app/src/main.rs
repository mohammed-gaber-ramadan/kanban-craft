//! Kanban Craft server.
//!
//! `kanban-craft` starts the server (migrating the database first unless
//! TC_MIGRATE_ON_START=false); `kanban-craft help` lists the other commands.
//!
//! Configuration comes from environment variables (and a `.env` file in the
//! working directory, if present). See `.env.example`.

mod admin;
mod config;

use anyhow::Context;
use config::Config;
use std::net::SocketAddr;
use std::process::ExitCode;
use std::time::Duration;
use tc_http::{router, AppState};
use tc_store::Db;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match start(&args).await {
        Ok(code) => code,
        Err(e) => {
            eprintln!("Error: {e:?}");
            ExitCode::FAILURE
        }
    }
}

async fn start(args: &[String]) -> anyhow::Result<ExitCode> {
    let command = args.first().map(String::as_str);
    match command {
        Some("help" | "--help" | "-h") => {
            println!("{}", admin::HELP);
            return Ok(ExitCode::SUCCESS);
        }
        Some("version" | "--version") => {
            println!(
                "Kanban Craft {} ({} migrations)",
                env!("CARGO_PKG_VERSION"),
                tc_store::MIGRATOR.iter().count()
            );
            return Ok(ExitCode::SUCCESS);
        }
        _ => {}
    }
    let _ = dotenvy::dotenv();
    let config = Config::from_env()?;
    if let Some(name) = command.filter(|c| admin::is_command(c)) {
        let outcome = admin::run(name, &args[1..], &config).await?;
        if let admin::Outcome::Usage(why) = &outcome {
            eprintln!("{why}\nRun `kanban-craft help` to see every command.");
        }
        return Ok(ExitCode::from(outcome.code()));
    }
    init_logging(&config);
    let done = match command {
        None | Some("serve") => serve(config).await,
        Some("migrate") => {
            tc_store::migrate(&config.database_owner_url()?)
                .await
                .context("migration failed")?;
            tracing::info!("migrations applied");
            Ok(())
        }
        Some("check-config") => {
            // Finds mistakes that only show when an email is sent, too.
            let _ = config.http_settings()?;
            tracing::info!(bind = %config.bind, env = %config.env, "configuration is valid");
            Ok(())
        }
        Some(other) => {
            eprintln!("Unknown command `{other}`. Run `kanban-craft help` to see every command.");
            return Ok(ExitCode::from(2));
        }
    };
    done.map(|()| ExitCode::SUCCESS)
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
    let settings = config.http_settings()?;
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

    let state = AppState::new(db, settings);

    // Housekeeping: drop expired sessions, old access tokens, remembered AI
    // client requests, old recovery links and security log entries hourly.
    let housekeeper = state.clone();
    let housekeeping = state.db.clone();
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
            if let Err(e) = housekeeping.prune_resets().await {
                tracing::warn!(error = %e, "recovery link cleanup failed");
            }
            match housekeeping.prune_security_events().await {
                Ok(n) if n > 0 => tracing::info!(removed = n, "old security log entries removed"),
                Ok(_) => {}
                Err(e) => tracing::warn!(error = %e, "security log cleanup failed"),
            }
            match housekeeping.prune_ai_usage().await {
                Ok(n) if n > 0 => tracing::info!(removed = n, "old usage records removed"),
                Ok(_) => {}
                Err(e) => tracing::warn!(error = %e, "usage record cleanup failed"),
            }
            tc_http::retention::remove_files(&housekeeper).await;
        }
    });

    let hub = state.hub.clone();
    let tunnel = state.tunnel.clone();
    state.exports.clean_up().await;
    state.imports.clean_up(&state).await;
    state.ai.tidy(&state.db).await;
    // The automation scheduler (scheduled, due-date and rule runs).
    if state.settings.automation.worker {
        tc_http::automation::spawn_worker(state.clone());
    }
    tc_http::backups::spawn_automatic(state.clone());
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
