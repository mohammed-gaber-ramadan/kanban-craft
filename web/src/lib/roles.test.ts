import { describe, expect, it } from "vitest";
import { boardRolesFor, canChangeRole, canRemoveMember, invitationLink, isManager } from "./roles";

describe("role rules (mirror of tc-core)", () => {
  it("never grants owner by a role change", () => {
    for (const actor of ["owner", "admin", "member", "viewer"] as const) {
      expect(canChangeRole(actor, "member", "owner")).toBe(false);
    }
  });

  it("lets admins manage everyone except owners", () => {
    expect(canChangeRole("admin", "member", "viewer")).toBe(true);
    expect(canChangeRole("admin", "owner", "member")).toBe(false);
    expect(canRemoveMember("admin", "owner", false)).toBe(false);
    expect(canRemoveMember("admin", "admin", false)).toBe(true);
  });

  it("gives members and viewers no management rights but lets anyone leave", () => {
    expect(canChangeRole("member", "viewer", "member")).toBe(false);
    expect(canRemoveMember("viewer", "member", false)).toBe(false);
    expect(canRemoveMember("viewer", "viewer", true)).toBe(true);
    expect(isManager("member")).toBe(false);
    expect(isManager("owner")).toBe(true);
  });

  it("keeps workspace viewers read-only on boards", () => {
    expect(boardRolesFor("viewer")).toEqual(["viewer"]);
    expect(boardRolesFor("member")).toEqual(["admin", "editor", "viewer"]);
  });

  it("builds invitation links on the hash route", () => {
    expect(invitationLink("abc_DEF-123", "http://localhost:8787/")).toBe("http://localhost:8787/#/invite/abc_DEF-123");
    expect(invitationLink("tok", "http://host/app/index.html#/w/1")).toBe("http://host/app/index.html#/invite/tok");
  });
});
