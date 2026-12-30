//! What the backup pages need to know from the database. The backups themselves are
//! made and loaded by the scripts that come with Kanban Craft.

use crate::{Db, StoreError};
use time::OffsetDateTime;

impl Db {
    pub async fn known_timezone(&self, name: &str) -> Result<bool, StoreError> {
        Ok(
            sqlx::query_scalar("select exists (select 1 from pg_timezone_names where name = $1)")
                .bind(name)
                .fetch_one(&self.pool)
                .await?,
        )
    }

    /// The last and the next time it is `minute` minutes after midnight in a time
    /// zone, every day or on one day of the week (1 is Monday).
    pub async fn around(
        &self,
        timezone: &str,
        weekday: Option<i32>,
        minute: i32,
    ) -> Result<(OffsetDateTime, OffsetDateTime), StoreError> {
        Ok(sqlx::query_as(
            "with n as (select now() at time zone $1 as t),
                  d as (select t, date_trunc('day', t) + make_interval(mins => $3)
                          - case when $2::int is null then interval '0'
                                 else make_interval(days => (extract(isodow from t)::int - $2::int + 7) % 7) end as s,
                          case when $2::int is null then interval '1 day' else interval '7 days' end as step
                         from n),
                  l as (select case when s > t then s - step else s end as s, step from d)
             select s at time zone $1, (s + step) at time zone $1 from l",
        )
        .bind(timezone)
        .bind(weekday)
        .bind(minute)
        .fetch_one(&self.pool)
        .await?)
    }

    /// Copies of the data that earlier restores kept aside, newest first.
    pub async fn kept_by_restores(&self) -> Result<Vec<String>, StoreError> {
        Ok(sqlx::query_scalar(
            "select datname::text from pg_database
              where starts_with(datname, current_database() || '_before_restore_')
                 or starts_with(datname, current_database() || '_restored_')
              order by datname desc",
        )
        .fetch_all(&self.pool)
        .await?)
    }
}
