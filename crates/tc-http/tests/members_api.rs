//! Phase 1C over HTTP: workspace members and roles, invitations (single use,
//! expiry, revocation, email binding, invite-only registration), ownership
//! transfer, private boards and board membership, plus the row-level security
//! backing them (the real router, restricted `tc_app` role).

mod common;

use axum::http::{header, Method, StatusCode};
use common::*;
use serde_json::{json, Value};
use uuid::Uuid;

fn ws_path(ws: &str) -> String {
    format!("/api/workspaces/{ws}")
}

async fn new_workspace(h: &Harness, cookie: &str, name: &str) -> String {
    let r = h
        .post("/api/workspaces", json!({ "name": name }), cookie)
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    r.body["workspace"]["id"].as_str().unwrap().to_string()
}

async fn invite(h: &Harness, cookie: &str, ws: &str, body: Value) -> (Resp, String) {
    let r = h
        .post(&format!("{}/invitations", ws_path(ws)), body, cookie)
        .await;
    let token = r.body["token"].as_str().unwrap_or("").to_string();
    (r, token)
}

/// Registers through an invitation (registration stays closed otherwise).
async fn register_invited(h: &Harness, email: &str, token: &str) -> Resp {
    h.call(
        Method::POST,
        "/api/auth/register",
        Some(json!({"email": email, "display_name": "Invitee", "password": "correct horse battery", "invite_token": token})),
        None,
    )
    .await
}

fn cookie_of(r: &Resp) -> String {
    r.headers
        .get(header::SET_COOKIE)
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string()
}

async fn delete(h: &Harness, path: &str, cookie: &str) -> Resp {
    h.call(Method::DELETE, path, None, Some(cookie)).await
}

async fn put(h: &Harness, path: &str, body: Value, cookie: &str) -> Resp {
    h.call(Method::PUT, path, Some(body), Some(cookie)).await
}

async fn role_in(h: &Harness, cookie: &str, ws: &str) -> Option<String> {
    let r = h.get("/api/workspaces", cookie).await;
    r.body["workspaces"]
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["id"] == ws)
        .map(|w| w["role"].as_str().unwrap().to_string())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn invitations_are_single_use_expiring_and_revocable() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let ws = new_workspace(&h, &owner, "Northwind Test").await;

    // A shareable link; the token is returned once and only its hash is stored.
    let (r, token) = invite(&h, &owner, &ws, json!({"role": "member"})).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    assert_eq!(token.len(), 43);
    assert_eq!(r.body["invitation"]["status"], "pending");
    assert_eq!(r.body["invitation"]["role"], "member");
    assert!(r.body["invitation"].get("token_hash").is_none());

    // The invitee sees what they are invited to, without signing in.
    let p = h
        .call(
            Method::POST,
            "/api/invitations/preview",
            Some(json!({ "token": token })),
            None,
        )
        .await;
    assert_eq!(p.status, StatusCode::OK, "{}", p.body);
    assert_eq!(p.body["invitation"]["workspace_name"], "Northwind Test");
    assert_eq!(p.body["invitation"]["status"], "pending");

    // Registration is invite-only by default, but works with a valid invitation
    // and joins the workspace in the same step.
    let closed = h
        .call(
            Method::POST,
            "/api/auth/register",
            Some(json!({"email": "x@example.com", "display_name": "X", "password": "correct horse battery"})),
            None,
        )
        .await;
    assert_eq!(
        (closed.status, closed.code()),
        (StatusCode::FORBIDDEN, "registration_closed")
    );
    let r = register_invited(&h, "ada@example.com", &token).await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    assert_eq!(r.body["workspace"]["id"], ws);
    let ada = cookie_of(&r);
    assert_eq!(role_in(&h, &ada, &ws).await.as_deref(), Some("member"));

    // Single use: a second registration with the same link fails and leaves no account.
    let r = register_invited(&h, "eve@example.com", &token).await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::CONFLICT, "invitation_used")
    );
    let r = h
        .call(
            Method::POST,
            "/api/auth/sign-in",
            Some(json!({"email": "eve@example.com", "password": "correct horse battery"})),
            None,
        )
        .await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    let p = h
        .call(
            Method::POST,
            "/api/invitations/preview",
            Some(json!({ "token": token })),
            None,
        )
        .await;
    assert_eq!(p.body["invitation"]["status"], "accepted");

    // Revocation.
    let (_, revoked) = invite(&h, &owner, &ws, json!({"role": "viewer"})).await;
    let list = h.get(&format!("{}/members", ws_path(&ws)), &owner).await;
    let pending: Vec<&Value> = list.body["invitations"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["status"] == "pending")
        .collect();
    assert_eq!(pending.len(), 1);
    let id = pending[0]["id"].as_str().unwrap();
    let r = h
        .post(
            &format!("{}/invitations/{id}/revoke", ws_path(&ws)),
            json!({}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["invitation"]["status"], "revoked");
    let r = h
        .post(
            &format!("{}/invitations/{id}/revoke", ws_path(&ws)),
            json!({}),
            &owner,
        )
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::CONFLICT, "invitation_not_pending")
    );
    let r = register_invited(&h, "bob@example.com", &revoked).await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::CONFLICT, "invitation_revoked")
    );

    // Expiry.
    let (_, expiring) = invite(
        &h,
        &owner,
        &ws,
        json!({"role": "member", "expires_in_days": 1}),
    )
    .await;
    h.t.expire_invitations(ws.parse().unwrap()).await;
    let r = register_invited(&h, "late@example.com", &expiring).await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::CONFLICT, "invitation_expired")
    );
    let p = h
        .call(
            Method::POST,
            "/api/invitations/preview",
            Some(json!({ "token": expiring })),
            None,
        )
        .await;
    assert_eq!(p.body["invitation"]["status"], "expired");

    // Unknown and malformed tokens look the same: 404.
    for bad in ["A".repeat(43), "short".to_string(), "../../etc".to_string()] {
        let p = h
            .call(
                Method::POST,
                "/api/invitations/preview",
                Some(json!({ "token": bad })),
                None,
            )
            .await;
        assert_eq!(p.status, StatusCode::NOT_FOUND, "{bad}");
    }
    // Invalid input.
    let (r, _) = invite(
        &h,
        &owner,
        &ws,
        json!({"role": "member", "expires_in_days": 400}),
    )
    .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::UNPROCESSABLE_ENTITY, "invalid_expiry")
    );
    let (r, _) = invite(&h, &owner, &ws, json!({"role": "superuser"})).await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::UNPROCESSABLE_ENTITY, "invalid_role")
    );
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn email_bound_invitations_and_signed_in_acceptance() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let ws = new_workspace(&h, &owner, "Studio").await;
    let (bo, _) = h.user("bo@example.com", Some(&owner)).await;
    let (carol, _) = h.user("carol@example.com", None).await;

    let (r, token) = invite(
        &h,
        &owner,
        &ws,
        json!({"role": "admin", "email": " Bo@Example.com "}),
    )
    .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    assert_eq!(r.body["invitation"]["email"], "bo@example.com");

    // Someone else holding the link can't use it.
    let r = h
        .post("/api/invitations/accept", json!({ "token": token }), &carol)
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::CONFLICT, "invitation_email_mismatch")
    );
    assert_eq!(role_in(&h, &carol, &ws).await, None);

    // Accepting needs a session.
    let r = h
        .call(
            Method::POST,
            "/api/invitations/accept",
            Some(json!({ "token": token })),
            None,
        )
        .await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);

    let r = h
        .post("/api/invitations/accept", json!({ "token": token }), &bo)
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["workspace"]["role"], "admin");
    assert_eq!(role_in(&h, &bo, &ws).await.as_deref(), Some("admin"));

    // Existing members aren't invited again, and can't use another link twice.
    let (r, _) = invite(
        &h,
        &owner,
        &ws,
        json!({"role": "member", "email": "bo@example.com"}),
    )
    .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::CONFLICT, "already_member")
    );
    let (_, open) = invite(&h, &owner, &ws, json!({"role": "member"})).await;
    let r = h
        .post("/api/invitations/accept", json!({ "token": open }), &bo)
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::CONFLICT, "already_member")
    );
    // ...and the link is still usable by someone new.
    let r = h
        .post("/api/invitations/accept", json!({ "token": open }), &carol)
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn role_matrix_for_member_management() {
    let h = Harness::new().await;
    let (owner, owner_id) = h.user("owner@example.com", None).await;
    let ws = new_workspace(&h, &owner, "Matrix").await;
    let ws_id: Uuid = ws.parse().unwrap();
    let (admin, admin_id) = h.user("admin@example.com", Some(&owner)).await;
    let (member, member_id) = h.user("member@example.com", None).await;
    let (viewer, viewer_id) = h.user("viewer@example.com", None).await;
    let (_admin2, admin2_id) = h.user("admin2@example.com", None).await;
    h.t.add_member(ws_id, admin_id, "admin").await;
    h.t.add_member(ws_id, member_id, "member").await;
    h.t.add_member(ws_id, viewer_id, "viewer").await;
    h.t.add_member(ws_id, admin2_id, "admin").await;
    let members = format!("{}/members", ws_path(&ws));

    // Everyone sees the member list; only managers see invitations.
    for c in [&owner, &admin, &member, &viewer] {
        let r = h.get(&members, c).await;
        assert_eq!(r.status, StatusCode::OK);
        assert_eq!(r.body["members"].as_array().unwrap().len(), 5);
    }
    let r = h.get(&members, &member).await;
    assert_eq!(r.body["permissions"]["manage_members"], false);
    assert!(r.body["invitations"].as_array().unwrap().is_empty());
    let r = h.get(&members, &admin).await;
    assert_eq!(r.body["permissions"]["manage_members"], true);
    assert_eq!(r.body["permissions"]["transfer_ownership"], false);

    // Inviting: owners and admins, never as owner.
    for (c, role, expected) in [
        (&member, "viewer", StatusCode::FORBIDDEN),
        (&viewer, "viewer", StatusCode::FORBIDDEN),
        (&admin, "owner", StatusCode::FORBIDDEN),
        (&owner, "owner", StatusCode::FORBIDDEN),
        (&admin, "admin", StatusCode::CREATED),
        (&owner, "viewer", StatusCode::CREATED),
    ] {
        let (r, _) = invite(&h, c, &ws, json!({ "role": role })).await;
        assert_eq!(r.status, expected, "invite {role}: {}", r.body);
    }

    let patch_role = |target: Uuid, role: &'static str| {
        let path = format!("{members}/{target}");
        async move { (path, json!({ "role": role })) }
    };

    // Members and viewers change nobody.
    for c in [&member, &viewer] {
        let (p, b) = patch_role(admin2_id, "viewer").await;
        assert_eq!(h.patch(&p, b, c).await.status, StatusCode::FORBIDDEN);
    }
    // No privilege escalation to owner by role change, not even for oneself.
    let (p, b) = patch_role(admin_id, "owner").await;
    let r = h.patch(&p, b, &admin).await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::FORBIDDEN, "use_transfer")
    );
    let (p, b) = patch_role(member_id, "owner").await;
    assert_eq!(h.patch(&p, b, &owner).await.status, StatusCode::FORBIDDEN);
    // Admins can't touch owners.
    let (p, b) = patch_role(owner_id, "member").await;
    assert_eq!(h.patch(&p, b, &admin).await.status, StatusCode::FORBIDDEN);
    assert_eq!(
        delete(&h, &format!("{members}/{owner_id}"), &admin)
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    // Admins manage non-owners.
    let (p, b) = patch_role(member_id, "viewer").await;
    let r = h.patch(&p, b, &admin).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["member"]["role"], "viewer");
    assert_eq!(role_in(&h, &member, &ws).await.as_deref(), Some("viewer"));
    // The demoted member is read-only now.
    let r = h
        .post(
            &format!("{}/boards", ws_path(&ws)),
            json!({"title": "x"}),
            &member,
        )
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let (p, b) = patch_role(member_id, "member").await;
    assert_eq!(h.patch(&p, b, &owner).await.status, StatusCode::OK);
    let (p, b) = patch_role(admin2_id, "member").await;
    assert_eq!(h.patch(&p, b, &admin).await.status, StatusCode::OK);

    // The last owner can neither be demoted nor leave.
    let (p, b) = patch_role(owner_id, "admin").await;
    let r = h.patch(&p, b, &owner).await;
    assert_eq!((r.status, r.code()), (StatusCode::CONFLICT, "last_owner"));
    let r = delete(&h, &format!("{members}/{owner_id}"), &owner).await;
    assert_eq!((r.status, r.code()), (StatusCode::CONFLICT, "last_owner"));

    // Removal: a removed member loses access at once (404, like any stranger).
    assert_eq!(
        delete(&h, &format!("{members}/{viewer_id}"), &member)
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        delete(&h, &format!("{members}/{viewer_id}"), &admin)
            .await
            .status,
        StatusCode::NO_CONTENT
    );
    let r = h.get(&ws_path(&ws), &viewer).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    // Anyone can leave.
    assert_eq!(
        delete(&h, &format!("{members}/{member_id}"), &member)
            .await
            .status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(role_in(&h, &member, &ws).await, None);
    // Unknown members: 404.
    let (p, b) = patch_role(Uuid::now_v7(), "member").await;
    assert_eq!(h.patch(&p, b, &owner).await.status, StatusCode::NOT_FOUND);
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ownership_transfer_with_safeguards() {
    let h = Harness::new().await;
    let (owner, owner_id) = h.user("owner@example.com", None).await;
    let ws = new_workspace(&h, &owner, "Handover").await;
    let ws_id: Uuid = ws.parse().unwrap();
    let (admin, admin_id) = h.user("admin@example.com", Some(&owner)).await;
    h.t.add_member(ws_id, admin_id, "admin").await;
    let transfer = format!("{}/transfer-ownership", ws_path(&ws));

    // Only an owner transfers.
    let r = h
        .post(
            &transfer,
            json!({"user_id": owner_id, "confirm_name": "Handover"}),
            &admin,
        )
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    // The workspace name must be typed exactly.
    let r = h
        .post(
            &transfer,
            json!({"user_id": admin_id, "confirm_name": "handover"}),
            &owner,
        )
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::UNPROCESSABLE_ENTITY, "confirmation_mismatch")
    );
    // Not to oneself, not to strangers.
    let r = h
        .post(
            &transfer,
            json!({"user_id": owner_id, "confirm_name": "Handover"}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY);
    let r = h
        .post(
            &transfer,
            json!({"user_id": Uuid::now_v7(), "confirm_name": "Handover"}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);

    let r = h
        .post(
            &transfer,
            json!({"user_id": admin_id, "confirm_name": "Handover"}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(role_in(&h, &admin, &ws).await.as_deref(), Some("owner"));
    assert_eq!(role_in(&h, &owner, &ws).await.as_deref(), Some("admin"));
    // The new owner has the owner-only rights; the former owner no longer does.
    let r = h
        .post(&format!("{}/archive", ws_path(&ws)), json!({}), &owner)
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = h
        .post(
            &transfer,
            json!({"user_id": owner_id, "confirm_name": "Handover"}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = h
        .post(&format!("{}/archive", ws_path(&ws)), json!({}), &admin)
        .await;
    assert_eq!(r.status, StatusCode::OK);

    // Archived workspaces are read-only for membership too.
    let r = h
        .patch(
            &format!("{}/members/{owner_id}", ws_path(&ws)),
            json!({"role": "member"}),
            &admin,
        )
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::FORBIDDEN, "workspace_archived")
    );
    let (r, _) = invite(&h, &admin, &ws, json!({"role": "member"})).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    h.t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn private_boards_and_board_membership() {
    let h = Harness::new().await;
    let (owner, _) = h.user("owner@example.com", None).await;
    let ws = new_workspace(&h, &owner, "Private").await;
    let ws_id: Uuid = ws.parse().unwrap();
    let (admin, admin_id) = h.user("admin@example.com", Some(&owner)).await;
    let (member, member_id) = h.user("member@example.com", None).await;
    let (viewer, viewer_id) = h.user("viewer@example.com", None).await;
    let (_, stranger_id) = h.user("stranger@example.com", None).await;
    h.t.add_member(ws_id, admin_id, "admin").await;
    h.t.add_member(ws_id, member_id, "member").await;
    h.t.add_member(ws_id, viewer_id, "viewer").await;

    let r = h
        .post(
            &format!("{}/boards", ws_path(&ws)),
            json!({"title": "Secret", "visibility": "private"}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.body);
    assert_eq!(r.body["board"]["visibility"], "private");
    assert_eq!(r.body["board"]["board_role"], "admin");
    let board = r.body["board"]["id"].as_str().unwrap().to_string();
    let base = format!("{}/boards/{board}", ws_path(&ws));
    let r = h
        .post(&format!("{base}/lists"), json!({"title": "Todo"}), &owner)
        .await;
    let list = r.body["list"]["id"].as_str().unwrap().to_string();
    let r = h
        .post(
            &format!("{base}/lists/{list}/cards"),
            json!({"title": "Hidden"}),
            &owner,
        )
        .await;
    let card = r.body["card"]["id"].as_str().unwrap().to_string();

    // Not a board member: the board does not exist for them (404), and it is not listed.
    for c in [&member, &viewer] {
        let r = h.get(&format!("{}/boards", ws_path(&ws)), c).await;
        assert!(r.body["boards"]
            .as_array()
            .unwrap()
            .iter()
            .all(|b| b["id"] != board.as_str()));
        for (m, p, body) in [
            (Method::GET, base.clone(), None),
            (Method::GET, format!("{base}/cards/{card}"), None),
            (Method::GET, format!("{base}/archived"), None),
            (Method::GET, format!("{base}/members"), None),
            (Method::PUT, format!("{base}/favorite"), None),
            (
                Method::POST,
                format!("{base}/lists"),
                Some(json!({"title": "x"})),
            ),
            (
                Method::PATCH,
                format!("{base}/cards/{card}"),
                Some(json!({"title": "x", "expected_version": 1})),
            ),
        ] {
            let r = h.call(m.clone(), &p, body, Some(c)).await;
            assert_eq!(r.status, StatusCode::NOT_FOUND, "{m} {p}");
        }
    }
    // Workspace admins keep recovery access.
    let r = h.get(&base, &admin).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.body["board"]["can_manage"], true);

    // Board membership: editor writes, viewer reads, workspace viewers stay read-only.
    let r = put(
        &h,
        &format!("{base}/members/{member_id}"),
        json!({"role": "editor"}),
        &owner,
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = put(
        &h,
        &format!("{base}/members/{viewer_id}"),
        json!({"role": "editor"}),
        &owner,
    )
    .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::UNPROCESSABLE_ENTITY, "viewer_read_only")
    );
    let r = put(
        &h,
        &format!("{base}/members/{viewer_id}"),
        json!({"role": "viewer"}),
        &owner,
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    // Only workspace members can be added.
    let r = put(
        &h,
        &format!("{base}/members/{stranger_id}"),
        json!({"role": "viewer"}),
        &owner,
    )
    .await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);

    let r = h.get(&base, &member).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.body["board"]["can_edit"], true);
    assert_eq!(r.body["board"]["can_manage"], false);
    let r = h
        .post(
            &format!("{base}/lists"),
            json!({"title": "By member"}),
            &member,
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED);
    let r = h
        .patch(&base, json!({"title": "x", "expected_version": 1}), &member)
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = put(
        &h,
        &format!("{base}/members/{viewer_id}"),
        json!({"role": "viewer"}),
        &member,
    )
    .await;
    assert_eq!(
        r.status,
        StatusCode::FORBIDDEN,
        "editors don't manage members"
    );

    let r = h.get(&base, &viewer).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.body["board"]["can_edit"], false);
    let r = h
        .post(&format!("{base}/lists"), json!({"title": "x"}), &viewer)
        .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);

    // A board admin (member) manages settings and membership.
    let r = put(
        &h,
        &format!("{base}/members/{member_id}"),
        json!({"role": "admin"}),
        &owner,
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    let r = h.get(&base, &member).await;
    let version = r.body["board"]["version"].clone();
    let r = h
        .patch(
            &base,
            json!({"title": "Secret v2", "expected_version": version}),
            &member,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = h.get(&format!("{base}/members"), &member).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.body["members"].as_array().unwrap().len(), 3);
    assert_eq!(r.body["candidates"].as_array().unwrap().len(), 4);

    // Leaving the board, then the workspace, removes access.
    assert_eq!(
        delete(&h, &format!("{base}/members/{viewer_id}"), &viewer)
            .await
            .status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(h.get(&base, &viewer).await.status, StatusCode::NOT_FOUND);
    assert_eq!(
        delete(&h, &format!("{}/members/{member_id}", ws_path(&ws)), &owner)
            .await
            .status,
        StatusCode::NO_CONTENT
    );
    let r = h.get(&format!("{base}/members"), &owner).await;
    assert_eq!(
        r.body["members"].as_array().unwrap().len(),
        1,
        "workspace removal also removes board membership"
    );

    // Making a workspace board private hides it from non-members.
    let open = h
        .post(
            &format!("{}/boards", ws_path(&ws)),
            json!({"title": "Open"}),
            &owner,
        )
        .await;
    assert_eq!(open.body["board"]["visibility"], "workspace");
    let open_id = open.body["board"]["id"].as_str().unwrap();
    let open_base = format!("{}/boards/{open_id}", ws_path(&ws));
    assert_eq!(h.get(&open_base, &viewer).await.status, StatusCode::OK);
    let r = h
        .patch(
            &open_base,
            json!({"visibility": "private", "expected_version": 1}),
            &owner,
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(
        h.get(&open_base, &viewer).await.status,
        StatusCode::NOT_FOUND
    );
    let r = h
        .patch(
            &open_base,
            json!({"visibility": "public", "expected_version": 2}),
            &owner,
        )
        .await;
    assert_eq!(
        (r.status, r.code()),
        (StatusCode::UNPROCESSABLE_ENTITY, "invalid_visibility")
    );
    h.t.cleanup().await;
}

/// The database itself enforces the new rules, independently of the handlers.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn row_level_security_backs_the_new_rules() {
    let h = Harness::new().await;
    let (owner, owner_id) = h.user("owner@example.com", None).await;
    let ws = new_workspace(&h, &owner, "Rls").await;
    let ws_id: Uuid = ws.parse().unwrap();
    let (_, member_id) = h.user("member@example.com", Some(&owner)).await;
    h.t.add_member(ws_id, member_id, "member").await;
    let (_, _token) = invite(&h, &owner, &ws, json!({"role": "viewer"})).await;
    let r = h
        .post(
            &format!("{}/boards", ws_path(&ws)),
            json!({"title": "Secret", "visibility": "private"}),
            &owner,
        )
        .await;
    let board: Uuid = r.body["board"]["id"].as_str().unwrap().parse().unwrap();

    let pool = &h.t.db.pool;
    // No context: no rows in the new tables.
    for table in ["board_members", "workspace_invitations"] {
        let n: i64 = sqlx::query_scalar(&format!("select count(*) from {table}"))
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(n, 0, "{table} without context");
    }

    async fn in_context(
        pool: &sqlx::PgPool,
        user: Uuid,
        ws: Uuid,
    ) -> sqlx::Transaction<'static, sqlx::Postgres> {
        let mut tx = pool.begin().await.unwrap();
        sqlx::query(
            "select set_config('app.user_id', $1, true), set_config('app.workspace_id', $2, true)",
        )
        .bind(user.to_string())
        .bind(ws.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
        tx
    }

    // A member sees neither the private board nor the invitations.
    let mut tx = in_context(pool, member_id, ws_id).await;
    let n: i64 = sqlx::query_scalar("select count(*) from boards where id = $1")
        .bind(board)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(n, 0, "private board hidden by RLS");
    let n: i64 = sqlx::query_scalar("select count(*) from workspace_invitations")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(n, 0, "invitations hidden from members");
    // A member can't promote themselves or anyone else.
    let r = sqlx::query("update workspace_members set role = 'admin' where user_id = $1")
        .bind(member_id)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(r.rows_affected(), 0, "members can't change roles");
    // ...nor add themselves to the private board.
    let err = sqlx::query(
        "insert into board_members (board_id, workspace_id, user_id, role) values ($1, $2, $3, 'admin')",
    )
    .bind(board)
    .bind(ws_id)
    .bind(member_id)
    .execute(&mut *tx)
    .await
    .unwrap_err();
    assert_eq!(
        err.as_database_error().and_then(|e| e.code()).as_deref(),
        Some("42501")
    );
    tx.rollback().await.unwrap();

    // The owner can't remove the last owner, even with direct SQL.
    let mut tx = in_context(pool, owner_id, ws_id).await;
    let err = sqlx::query("update workspace_members set role = 'admin' where user_id = $1")
        .bind(owner_id)
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(
        err.as_database_error().and_then(|e| e.code()).as_deref(),
        Some("TC001")
    );
    tx.rollback().await.unwrap();
    // An owner can't hand out the owner role through an invitation.
    let mut tx = in_context(pool, owner_id, ws_id).await;
    let err = sqlx::query(
        "insert into workspace_invitations (id, workspace_id, role, token_hash, invited_by, expires_at)
         values ($1, $2, 'owner', $3, $4, now() + interval '1 day')",
    )
    .bind(Uuid::now_v7())
    .bind(ws_id)
    .bind(vec![7u8; 32])
    .bind(owner_id)
    .execute(&mut *tx)
    .await
    .unwrap_err();
    assert_eq!(
        err.as_database_error().and_then(|e| e.code()).as_deref(),
        Some("23514")
    );
    tx.rollback().await.unwrap();
    h.t.cleanup().await;
}
