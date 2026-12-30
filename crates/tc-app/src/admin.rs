//! Commands for the person who runs the installation. They work on this
//! computer only: whoever can start them can already read `.env` and the
//! database, so they open no door that wasn't open.
//!
//! Nothing here is written to the log. The one secret ever printed is the
//! recovery link that was asked for.

use crate::config::Config;
use anyhow::Context;
use tc_store::Db;

pub const HELP: &str = "\
Kanban Craft server and administrator commands

Usage: kanban-craft [command] [options]
Or, with this installation's settings and database:
  powershell -ExecutionPolicy Bypass -File scripts\\admin.ps1 [command] [options]

Server
  serve                  Start the server (also without any command)
  migrate                Bring the database up to this version, then stop
  check-config           Check the settings in .env
  version                Show the version and how many migrations it knows
  help                   Show this text

Accounts
  reset-link --email <address>
                         Make a link with which one person can choose a new
                         password. Works once, for 30 minutes. Give it only to
                         that person, in private.
  make-admin --email <address>
                         Make an existing account an administrator of this
                         installation

Data
  retention              Show what each workspace's retention would delete now.
                         Deletes nothing.
  check-data             Check that every attached file is there and unchanged
  after-restore [--end-integrations]
                         After loading a backup: sign everybody out and cancel
                         open recovery links. With --end-integrations every
                         access token and connected app stops working too.

Backups are made and loaded with scripts\\backup-db.ps1 and
scripts\\restore-db.ps1. The administrator guide describes both: open /docs/
in the app, or docs\\guides\\administrator.md.

Exit codes: 0 done, 1 failed or a problem was found, 2 wrong usage,
3 no account with that address.";

/// What a command says to the script that started it.
pub enum Outcome {
    Done,
    Problem,
    Usage(String),
    NoAccount,
}

impl Outcome {
    pub fn code(&self) -> u8 {
        match self {
            Outcome::Done => 0,
            Outcome::Problem => 1,
            Outcome::Usage(_) => 2,
            Outcome::NoAccount => 3,
        }
    }
}

/// The commands that only need to be recognised here; `None` for others.
pub fn is_command(name: &str) -> bool {
    matches!(
        name,
        "reset-link" | "make-admin" | "retention" | "check-data" | "after-restore"
    )
}

/// `--email <address>` and nothing else.
fn email_option(args: &[String]) -> Result<String, String> {
    match args {
        [flag, value] if flag == "--email" => tc_core::validation::normalize_email(value)
            .map_err(|_| format!("`{value}` is not an email address")),
        _ => Err("expected --email <address>".into()),
    }
}

fn no_options(args: &[String]) -> Result<(), String> {
    match args.first() {
        None => Ok(()),
        Some(other) => Err(format!("unexpected `{other}`")),
    }
}

/// `Ok(Err(…))` in the parsing below means the command line was wrong.
pub async fn run(command: &str, args: &[String], config: &Config) -> anyhow::Result<Outcome> {
    // Check the words before touching the database.
    let parsed = match command {
        "reset-link" | "make-admin" => email_option(args).map(Some),
        "after-restore" => match args {
            [] => Ok(None),
            [flag] if flag == "--end-integrations" => Ok(Some(String::new())),
            [other, ..] => Err(format!("unexpected `{other}`")),
        },
        _ => no_options(args).map(|_| None),
    };
    let option = match parsed {
        Ok(option) => option,
        Err(why) => return Ok(Outcome::Usage(format!("{command}: {why}"))),
    };

    let db = Db::connect(&config.database_url, 2)
        .await
        .context("cannot connect to PostgreSQL with TC_DATABASE_URL")?;
    if !db.migrations_applied().await.unwrap_or(false) {
        anyhow::bail!(
            "the database is from an older version; start Kanban Craft once, which updates it"
        );
    }
    match (command, option) {
        ("reset-link", Some(email)) => reset_link(&db, config, &email).await,
        ("make-admin", Some(email)) => make_admin(&db, &email).await,
        ("retention", _) => retention(&db).await,
        ("check-data", _) => check_data(&db, config).await,
        ("after-restore", option) => after_restore(&db, option.is_some()).await,
        _ => Ok(Outcome::Usage(format!("unknown command `{command}`"))),
    }
}

async fn reset_link(db: &Db, config: &Config, email: &str) -> anyhow::Result<Outcome> {
    let Some(link) =
        tc_http::account::administrator_link(db, &config.http_settings()?.public_url, email)
            .await?
    else {
        eprintln!("No account uses that email address.");
        return Ok(Outcome::NoAccount);
    };
    println!("Recovery link (works once, for 30 minutes):\n\n{link}\n");
    println!("Send it only to the person whose account it is, in private: in person, by phone");
    println!("or in a direct message, never in a group. Making another link cancels this one.");
    Ok(Outcome::Done)
}

async fn make_admin(db: &Db, email: &str) -> anyhow::Result<Outcome> {
    Ok(match db.grant_admin(email).await? {
        None => {
            eprintln!("No account uses that email address.");
            Outcome::NoAccount
        }
        Some((_, true)) => {
            println!("Done. This account is now an administrator of this installation.");
            Outcome::Done
        }
        Some((_, false)) => {
            println!("Nothing to do: this account already is an administrator.");
            Outcome::Done
        }
    })
}

async fn retention(db: &Db) -> anyhow::Result<Outcome> {
    let rows = db.retention_overview().await?;
    let days = |d: Option<i32>| d.map_or("kept".to_string(), |d| format!("{d} days"));
    println!(
        "Security log: entries are kept for {} days.",
        db.security_log_days().await?
    );
    if rows.is_empty() {
        println!("No workspace deletes anything automatically.");
        return Ok(Outcome::Done);
    }
    println!("\nWhat would be deleted if it ran now (this command deletes nothing):\n");
    for r in rows {
        println!(
            "{}{}\n  archived items: {}, activity: {}\n  would delete: {} boards, {} lists, {} cards, {} files, {} activity entries\n  next run: {}, last successful run: {}",
            r.workspace_name,
            if r.archived { " (archived: paused)" } else { "" },
            days(r.archived_days),
            days(r.activity_days),
            r.boards,
            r.lists,
            r.cards,
            r.files,
            r.activities,
            r.next_run_at.map_or("-".into(), |t| t.to_string()),
            r.last_success_at.map_or("never".into(), |t| t.to_string()),
        );
    }
    Ok(Outcome::Done)
}

async fn check_data(db: &Db, config: &Config) -> anyhow::Result<Outcome> {
    let found = tc_http::retention::check_files(db, &config.data_dir).await?;
    println!(
        "Attached files: {} expected, {} fine, {} missing, {} changed.",
        found.expected,
        found.expected - found.missing.len() - found.changed.len(),
        found.missing.len(),
        found.changed.len()
    );
    // Numbers only identify a file inside the data folder; names stay private.
    for (what, ids) in [("missing", &found.missing), ("changed", &found.changed)] {
        for path in ids.iter().take(20) {
            println!("  {what}: {path}");
        }
        if ids.len() > 20 {
            println!("  … and {} more {what}", ids.len() - 20);
        }
    }
    Ok(if found.missing.is_empty() && found.changed.is_empty() {
        Outcome::Done
    } else {
        Outcome::Problem
    })
}

async fn after_restore(db: &Db, integrations: bool) -> anyhow::Result<Outcome> {
    let (sessions, tokens) = db.secure_after_restore(integrations).await?;
    println!("Signed out {sessions} browser session(s) and cancelled open recovery links.");
    println!("Personal ChatGPT connections in the backup were ended; their owners connect again.");
    if integrations {
        println!("Ended {tokens} access token(s) and connected app(s).");
    } else {
        println!("Access tokens and connected apps from the backup keep working. If one was ended after the backup was made, end it again, or run this command with --end-integrations.");
    }
    Ok(Outcome::Done)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(s: &str) -> Vec<String> {
        s.split_whitespace().map(String::from).collect()
    }

    #[test]
    fn options_are_strict() {
        assert_eq!(
            email_option(&words("--email Ada@Example.com")).unwrap(),
            "ada@example.com"
        );
        for wrong in [
            "",
            "--email",
            "ada@example.com",
            "--email nobody",
            "--email a@b.c --force",
        ] {
            assert!(email_option(&words(wrong)).is_err(), "{wrong}");
        }
        assert!(no_options(&words("--now")).is_err());
    }

    #[test]
    fn every_command_is_in_the_help() {
        for c in [
            "reset-link",
            "make-admin",
            "retention",
            "check-data",
            "after-restore",
        ] {
            assert!(is_command(c) && HELP.contains(c), "{c}");
        }
        assert!(!is_command("serve"));
    }
}
