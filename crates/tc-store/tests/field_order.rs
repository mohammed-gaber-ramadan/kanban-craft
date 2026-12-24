//! Custom fields keep one order whatever collation the database uses: position
//! keys compare bytewise (ADR-0008), and fields that share a key follow their
//! immutable id. Every test runs on a `C` and on an `en_US.UTF-8` database;
//! English collation sorts `k` before `V`, bytewise order the other way round.

use serde_json::json;
use sqlx::postgres::PgPoolOptions;
use tc_store::fields::{CustomField, FieldInput};
use tc_store::identity::NewUser;
use tc_store::testing::TestDb;
use tc_store::{Db, WorkspaceTx};
use uuid::Uuid;

const LOCALES: [&str; 2] = ["C", "en_US.UTF-8"];

struct Fixture {
    t: TestDb,
    user: Uuid,
    ws: Uuid,
    board: Uuid,
    card: Uuid,
}

impl Fixture {
    async fn new(locale: &str, up_to: Option<usize>) -> Self {
        let t = TestDb::with_locale(locale, up_to).await;
        assert_eq!(database_collation(&t).await, locale);
        let user =
            t.db.register_user(NewUser {
                email: "owner@example.com",
                display_name: "Owner",
                password_hash: "$argon2id$x",
            })
            .await
            .unwrap()
            .id;
        let ws =
            t.db.create_workspace(user, "Northwind", "")
                .await
                .unwrap()
                .id;
        let mut tx = t.db.begin_workspace(user, ws).await.unwrap();
        let board = tx.create_board("Roadmap", "", "graphite").await.unwrap().id;
        let list = tx.create_list(board, "Todo").await.unwrap().id;
        let card = tx.create_card(board, list, "Pricing").await.unwrap().id;
        tx.commit().await.unwrap();
        Self {
            t,
            user,
            ws,
            board,
            card,
        }
    }

    async fn tx(&self) -> WorkspaceTx {
        self.t.db.begin_workspace(self.user, self.ws).await.unwrap()
    }

    /// Fresh connections, as after an upgrade: the server migrates while it
    /// starts, before it serves anything (statements prepared against the old
    /// column can't be reused).
    async fn reconnect(&mut self) {
        self.t.db.pool.close().await;
        self.t.db = Db::from_pool(
            PgPoolOptions::new()
                .max_connections(2)
                .connect_with(self.t.app_options.clone())
                .await
                .unwrap(),
        );
    }

    /// Creates a text field the way the application does and fills it on the card.
    async fn add_field(&self, name: &str) -> Uuid {
        let mut tx = self.tx().await;
        let input = FieldInput {
            name: Some(name.into()),
            kind: Some("text".into()),
            ..FieldInput::default()
        };
        let id = tx.create_field(self.board, &input).await.unwrap().id;
        tx.set_field_value(self.board, self.card, id, &json!(format!("{name} value")))
            .await
            .unwrap();
        tx.commit().await.unwrap();
        id
    }

    async fn set_position(&self, field: Uuid, position: &str) {
        let mut tx = self.tx().await;
        let done = sqlx::query("update custom_fields set position = $2 where id = $1")
            .bind(field)
            .bind(position)
            .execute(&mut *tx.tx)
            .await
            .unwrap();
        assert_eq!(done.rows_affected(), 1);
        tx.commit().await.unwrap();
    }

    /// (name, position) in the order every reader gets: the fields panel, the
    /// board (card badges, table, filters), and both kinds of template.
    async fn order(&self) -> Vec<(String, String)> {
        let mut tx = self.tx().await;
        let pairs = |f: Vec<CustomField>| -> Vec<(String, String)> {
            f.into_iter().map(|f| (f.name, f.position)).collect()
        };
        let panel = pairs(tx.board_fields(self.board).await.unwrap());
        let board = pairs(tx.board_detail(self.board).await.unwrap().fields);
        assert_eq!(board, panel, "the board follows the fields panel");
        let names: Vec<&str> = panel.iter().map(|(n, _)| n.as_str()).collect();
        let card = tx.card_as_template(self.board, self.card).await.unwrap();
        let from_card: Vec<&str> = card.fields.iter().map(|f| f.field.name.as_str()).collect();
        assert_eq!(from_card, names, "a card template follows the fields panel");
        let whole = tx.board_as_template(self.board, false).await.unwrap();
        let from_board: Vec<&str> = whole.fields.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(from_board, names, "a board template keeps the order");
        tx.commit().await.unwrap();
        panel
    }

    async fn names(&self) -> Vec<String> {
        self.order().await.into_iter().map(|(n, _)| n).collect()
    }

    /// Stored values and definitions, by field id (independent of any ordering).
    async fn stored(&self) -> Vec<(Uuid, String, String, serde_json::Value)> {
        let mut tx = self.tx().await;
        let rows = sqlx::query_as(
            "select f.id, f.name, f.position, v.value from custom_fields f
             join card_field_values v on v.field_id = f.id where f.board_id = $1 order by f.id",
        )
        .bind(self.board)
        .fetch_all(&mut *tx.tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
        rows
    }
}

async fn database_collation(t: &TestDb) -> String {
    sqlx::query_scalar(
        "select datcollate::text from pg_database where datname = current_database()",
    )
    .fetch_one(&t.owner)
    .await
    .unwrap()
}

/// The collation name of a `custom_fields` column (`default` is the database's own).
async fn column_collation(t: &TestDb, column: &str) -> String {
    sqlx::query_scalar(
        "select c.collname::text from pg_attribute a join pg_collation c on c.oid = a.attcollation
         where a.attrelid = 'custom_fields'::regclass and a.attname = $1",
    )
    .bind(column)
    .fetch_one(&t.owner)
    .await
    .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn created_and_reordered_fields_keep_their_order_on_every_collation() {
    let mut results = Vec::new();
    for locale in LOCALES {
        let f = Fixture::new(locale, None).await;
        let mut ids = Vec::new();
        for name in ["Effort", "Stage", "Region", "Owner team"] {
            ids.push(f.add_field(name).await);
        }
        let created = f.order().await;
        let names: Vec<&str> = created.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(
            names,
            ["Effort", "Stage", "Region", "Owner team"],
            "{locale}"
        );
        assert!(
            created.windows(2).all(|w| w[0].1 < w[1].1),
            "{locale}: every new field gets its own, later position: {created:?}"
        );
        let keys: String = created.iter().map(|(_, p)| p.as_str()).collect();
        assert!(
            keys.bytes().any(|b| b.is_ascii_uppercase())
                && keys.bytes().any(|b| b.is_ascii_lowercase()),
            "{locale}: the keys mix upper and lower case: {keys}"
        );

        // Reorder, then add one more: it goes last.
        let mut tx = f.tx().await;
        tx.reorder_fields(f.board, &[ids[2], ids[0], ids[3], ids[1]])
            .await
            .unwrap();
        tx.commit().await.unwrap();
        assert_eq!(
            f.names().await,
            ["Region", "Effort", "Owner team", "Stage"],
            "{locale}"
        );
        f.add_field("Added last").await;
        let after = f.order().await;
        assert_eq!(after.last().unwrap().0, "Added last", "{locale}");
        assert!(
            after.windows(2).all(|w| w[0].1 < w[1].1),
            "{locale}: {after:?}"
        );
        results.push((created, after));
        f.t.cleanup().await;
    }
    assert_eq!(results[0], results[1], "both collations agree");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn fields_sharing_a_position_follow_their_id_on_every_collation() {
    let mut results = Vec::new();
    for locale in LOCALES {
        let f = Fixture::new(locale, None).await;
        // Positions run against creation order; the two `k` fields tie.
        for (name, position) in [
            ("Older twin", "k"),
            ("Lower a", "a"),
            ("Newer twin", "k"),
            ("Upper Z", "Z"),
            ("Upper V", "V"),
        ] {
            let id = f.add_field(name).await;
            f.set_position(id, position).await;
        }
        let expected = ["Upper V", "Upper Z", "Lower a", "Older twin", "Newer twin"];
        assert_eq!(f.names().await, expected, "{locale}");

        f.add_field("Added last").await;
        let after = f.order().await;
        assert_eq!(after[5].0, "Added last", "{locale}");
        assert!(after[4].1 < after[5].1, "{locale}: its own position");

        // Moving one twin separates them for good.
        let ids: Vec<Uuid> = {
            let mut tx = f.tx().await;
            let fields = tx.board_fields(f.board).await.unwrap();
            tx.commit().await.unwrap();
            fields.iter().map(|f| f.id).collect()
        };
        let mut tx = f.tx().await;
        tx.reorder_fields(f.board, &[ids[4], ids[3]]).await.unwrap();
        tx.commit().await.unwrap();
        let moved = f.order().await;
        assert_eq!(
            (moved[0].0.as_str(), moved[1].0.as_str()),
            ("Newer twin", "Older twin"),
            "{locale}"
        );
        assert!(moved.windows(2).all(|w| w[0].1 < w[1].1), "{locale}");
        results.push((after, moved));
        f.t.cleanup().await;
    }
    assert_eq!(results[0], results[1], "both collations agree");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn upgrading_keeps_values_and_positions_and_settles_the_order() {
    let mut results = Vec::new();
    for locale in LOCALES {
        // A v0.3.0 database (migration 8) with mixed-case and duplicate positions.
        let mut f = Fixture::new(locale, Some(8)).await;
        for (name, position) in [
            ("Effort", "V"),
            ("Stage", "k"),
            ("Region", "k"),
            ("Owner team", "Zz"),
        ] {
            let id = f.add_field(name).await;
            f.set_position(id, position).await;
        }
        let before = f.stored().await;
        assert_eq!(before.len(), 4);
        assert_eq!(column_collation(&f.t, "position").await, "default");

        f.t.migrate_all().await;
        f.reconnect().await;

        assert_eq!(f.stored().await, before, "{locale}: nothing stored changed");
        let order = f.order().await;
        let names: Vec<&str> = order.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(
            names,
            ["Effort", "Owner team", "Stage", "Region"],
            "{locale}"
        );
        // Only the position key is bytewise: names still sort by the database's language.
        assert_eq!(column_collation(&f.t, "position").await, "C");
        assert_eq!(column_collation(&f.t, "name").await, "default");
        assert_eq!(database_collation(&f.t).await, locale);
        let sorted: String = sqlx::query_scalar(
            "select string_agg(x, '' order by x) from (values ('b'), ('A'), ('a'), ('B')) v(x)",
        )
        .fetch_one(&f.t.owner)
        .await
        .unwrap();
        assert_eq!(sorted, if locale == "C" { "ABab" } else { "aAbB" });

        f.add_field("Added last").await;
        let after = f.order().await;
        assert_eq!(after[4].0, "Added last", "{locale}");
        assert!(after[3].1 < after[4].1, "{locale}");
        results.push(after);
        f.t.cleanup().await;
    }
    assert_eq!(results[0], results[1], "both collations agree");
}
