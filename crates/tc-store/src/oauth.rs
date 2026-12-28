//! OAuth 2.1 connections (ADR-0031): clients that registered themselves, the
//! approvals people give them, and the changing secrets of a connection.
//!
//! The connection itself is a row of `access_tokens`, so everything about
//! rights, workspaces, expiry, listing and revoking is shared with personal
//! access tokens. Secrets are only ever stored as SHA-256 hashes.

use crate::agents::MAX_TOKENS;
use crate::{Db, StoreError};
use sqlx::{FromRow, Postgres, Transaction};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

/// Registered clients nobody has connected yet; more are refused.
const MAX_IDLE_CLIENTS: i64 = 200;
/// How long an access secret works before the client renews it.
pub const ACCESS_LIFETIME: Duration = Duration::hours(1);
/// A client that stays away longer than this has to be approved again.
const REFRESH_LIFETIME: Duration = Duration::days(90);
const CODE_LIFETIME: Duration = Duration::minutes(10);
/// An answer can get lost on the way: the same refresh secret works again
/// within this many seconds. Later use means someone copied it.
const REPLAY_SECONDS: f64 = 60.0;

#[derive(Debug, Clone, FromRow)]
pub struct OauthClient {
    pub id: Uuid,
    pub name: String,
    pub redirect_uris: Vec<String>,
}

pub struct NewCode<'a> {
    pub code_hash: &'a [u8],
    pub client_id: Uuid,
    pub user_id: Uuid,
    pub redirect_uri: &'a str,
    pub code_challenge: &'a str,
    pub name: &'a str,
    pub scopes: &'a [String],
    pub workspace_ids: Option<&'a [Uuid]>,
    pub token_expires_at: Option<OffsetDateTime>,
}

/// Hashes of the secrets a successful exchange or renewal hands out.
pub struct NewSecrets<'a> {
    pub access: &'a [u8],
    pub refresh: &'a [u8],
}

#[derive(Debug, Clone)]
pub struct Grant {
    pub token_id: Uuid,
    pub scopes: Vec<String>,
}

#[derive(FromRow)]
struct CodeRow {
    client_id: Uuid,
    user_id: Uuid,
    redirect_uri: String,
    code_challenge: String,
    name: String,
    scopes: Vec<String>,
    workspace_ids: Option<Vec<Uuid>>,
    token_expires_at: Option<OffsetDateTime>,
    token_id: Option<Uuid>,
    over: bool,
}

async fn add_secrets(
    tx: &mut Transaction<'_, Postgres>,
    token_id: Uuid,
    new: &NewSecrets<'_>,
) -> Result<(), StoreError> {
    let now = OffsetDateTime::now_utc();
    for (hash, kind, life) in [
        (new.access, "access", ACCESS_LIFETIME),
        (new.refresh, "refresh", REFRESH_LIFETIME),
    ] {
        sqlx::query(
            "insert into oauth_secrets (secret_hash, token_id, kind, expires_at) values ($1, $2, $3, $4)",
        )
        .bind(hash)
        .bind(token_id)
        .bind(kind)
        .bind(now + life)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

async fn revoke(tx: &mut Transaction<'_, Postgres>, token_id: Uuid) -> Result<(), StoreError> {
    sqlx::query("update access_tokens set revoked_at = coalesce(revoked_at, now()) where id = $1")
        .bind(token_id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

impl Db {
    pub async fn create_oauth_client(
        &self,
        name: &str,
        redirect_uris: &[String],
    ) -> Result<OauthClient, StoreError> {
        let idle: i64 = sqlx::query_scalar(
            "select count(*) from oauth_clients c
             where not exists (select 1 from access_tokens t where t.oauth_client_id = c.id)",
        )
        .fetch_one(&self.pool)
        .await?;
        if idle >= MAX_IDLE_CLIENTS {
            return Err(StoreError::Conflict("too_many_clients"));
        }
        Ok(sqlx::query_as(
            "insert into oauth_clients (id, name, redirect_uris) values ($1, $2, $3)
             returning id, name, redirect_uris",
        )
        .bind(Uuid::new_v4())
        .bind(name)
        .bind(redirect_uris)
        .fetch_one(&self.pool)
        .await?)
    }

    pub async fn oauth_client(&self, id: Uuid) -> Result<Option<OauthClient>, StoreError> {
        Ok(sqlx::query_as(
            "update oauth_clients set last_used_at = now() where id = $1
             returning id, name, redirect_uris",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await?)
    }

    /// Remembers a person's approval until the client exchanges it.
    pub async fn create_oauth_code(&self, new: NewCode<'_>) -> Result<(), StoreError> {
        // A connection of the same client is replaced, so it doesn't count.
        let active: i64 = sqlx::query_scalar(
            "select count(*) from access_tokens
             where user_id = $1 and revoked_at is null and (expires_at is null or expires_at > now())
               and oauth_client_id is distinct from $2",
        )
        .bind(new.user_id)
        .bind(new.client_id)
        .fetch_one(&self.pool)
        .await?;
        if active >= MAX_TOKENS {
            return Err(StoreError::Conflict("too_many_tokens"));
        }
        sqlx::query(
            "insert into oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, name,
                                      scopes, workspace_ids, token_expires_at, expires_at)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
        )
        .bind(new.code_hash)
        .bind(new.client_id)
        .bind(new.user_id)
        .bind(new.redirect_uri)
        .bind(new.code_challenge)
        .bind(new.name)
        .bind(new.scopes)
        .bind(new.workspace_ids)
        .bind(new.token_expires_at)
        .bind(OffsetDateTime::now_utc() + CODE_LIFETIME)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Turns an approval into a connection. `None` when the code is unknown,
    /// expired or used, or was given to another client, address or verifier.
    /// A second try with the same code also ends the connection it made.
    pub async fn exchange_oauth_code(
        &self,
        code_hash: &[u8],
        client_id: Uuid,
        redirect_uri: &str,
        code_challenge: &str,
        new: NewSecrets<'_>,
    ) -> Result<Option<Grant>, StoreError> {
        let mut tx = self.pool.begin().await?;
        let row: Option<CodeRow> = sqlx::query_as(
            "select client_id, user_id, redirect_uri, code_challenge, name, scopes, workspace_ids,
                    token_expires_at, token_id,
                    expires_at <= now() or coalesce(token_expires_at <= now(), false) as over
             from oauth_codes where code_hash = $1 for update",
        )
        .bind(code_hash)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(code) = row else { return Ok(None) };
        if let Some(token_id) = code.token_id {
            revoke(&mut tx, token_id).await?;
            tx.commit().await?;
            return Ok(None);
        }
        if code.over
            || code.client_id != client_id
            || code.redirect_uri != redirect_uri
            || code.code_challenge != code_challenge
        {
            return Ok(None);
        }
        // Connecting again replaces this person's earlier connection.
        sqlx::query(
            "update access_tokens set revoked_at = now()
             where user_id = $1 and oauth_client_id = $2 and revoked_at is null",
        )
        .bind(code.user_id)
        .bind(client_id)
        .execute(&mut *tx)
        .await?;
        let token_id = Uuid::now_v7();
        // `token_hash` is of random bytes nobody has: only `oauth_secrets` opens it.
        sqlx::query(
            "insert into access_tokens (id, user_id, name, token_hash, token_prefix, scopes, workspace_ids,
                                        expires_at, oauth_client_id)
             values ($1, $2, $3, sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())),
                     'OAuth', $4, $5, $6, $7)",
        )
        .bind(token_id)
        .bind(code.user_id)
        .bind(&code.name)
        .bind(&code.scopes)
        .bind(&code.workspace_ids)
        .bind(code.token_expires_at)
        .bind(client_id)
        .execute(&mut *tx)
        .await?;
        sqlx::query("update oauth_codes set token_id = $2 where code_hash = $1")
            .bind(code_hash)
            .bind(token_id)
            .execute(&mut *tx)
            .await?;
        add_secrets(&mut tx, token_id, &new).await?;
        tx.commit().await?;
        Ok(Some(Grant {
            token_id,
            scopes: code.scopes,
        }))
    }

    /// New secrets for a connection. A refresh secret works once; using an old
    /// one again ends the connection, because someone else may have it.
    pub async fn refresh_oauth(
        &self,
        refresh_hash: &[u8],
        client_id: Uuid,
        new: NewSecrets<'_>,
    ) -> Result<Option<Grant>, StoreError> {
        type Row = (Uuid, Vec<String>, bool, bool);
        let mut tx = self.pool.begin().await?;
        let row: Option<Row> = sqlx::query_as(
            "select t.id, t.scopes,
                    t.revoked_at is null and (t.expires_at is null or t.expires_at > now())
                        and s.expires_at > now(),
                    coalesce(s.replaced_at < now() - make_interval(secs => $3), false)
             from oauth_secrets s join access_tokens t on t.id = s.token_id
             where s.secret_hash = $1 and s.kind = 'refresh' and t.oauth_client_id = $2
             for update of s, t",
        )
        .bind(refresh_hash)
        .bind(client_id)
        .bind(REPLAY_SECONDS)
        .fetch_optional(&mut *tx)
        .await?;
        let Some((token_id, scopes, usable, reused)) = row else {
            return Ok(None);
        };
        if reused {
            revoke(&mut tx, token_id).await?;
            tx.commit().await?;
            return Ok(None);
        }
        if !usable {
            return Ok(None);
        }
        sqlx::query(
            "update oauth_secrets set replaced_at = coalesce(replaced_at, now()) where secret_hash = $1",
        )
        .bind(refresh_hash)
        .execute(&mut *tx)
        .await?;
        add_secrets(&mut tx, token_id, &new).await?;
        tx.commit().await?;
        Ok(Some(Grant { token_id, scopes }))
    }

    /// The client gives a connection up (RFC 7009): any of its secrets ends it.
    /// Returns whose it was and its name, if it was still working.
    pub async fn revoke_oauth(
        &self,
        secret_hash: &[u8],
        client_id: Uuid,
    ) -> Result<Option<(Uuid, String)>, StoreError> {
        Ok(sqlx::query_as(
            "update access_tokens t set revoked_at = now()
             from oauth_secrets s
             where s.secret_hash = $1 and s.token_id = t.id and t.oauth_client_id = $2
               and t.revoked_at is null
             returning t.user_id, t.name",
        )
        .bind(secret_hash)
        .bind(client_id)
        .fetch_optional(&self.pool)
        .await?)
    }

    /// Housekeeping: approvals and secrets that no longer open anything, and
    /// clients nobody connected within a day.
    pub(crate) async fn prune_oauth(&self) -> Result<u64, StoreError> {
        let mut n = 0;
        for sql in [
            "delete from oauth_codes where expires_at < now() - interval '1 day'",
            "delete from oauth_secrets where expires_at < now() - interval '1 day'",
            "delete from oauth_clients c where last_used_at < now() - interval '1 day'
             and not exists (select 1 from access_tokens t where t.oauth_client_id = c.id)",
        ] {
            n += sqlx::query(sql).execute(&self.pool).await?.rows_affected();
        }
        Ok(n)
    }
}
