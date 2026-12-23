// Mirrors tc-core `permissions` so the interface only offers what will work.
// The server re-checks every request; these helpers never grant anything.
import type { BoardRole, Role } from "./api";

export const WORKSPACE_ROLES: Role[] = ["owner", "admin", "member", "viewer"];
/** Roles that can be given by invitation or role change (owner only by transfer). */
export const ASSIGNABLE_ROLES: Exclude<Role, "owner">[] = ["admin", "member", "viewer"];
export const BOARD_ROLES: BoardRole[] = ["admin", "editor", "viewer"];
export const INVITATION_DAYS = [1, 3, 7, 14, 30] as const;

export function isManager(role: Role): boolean {
  return role === "owner" || role === "admin";
}

export function canChangeRole(actor: Role, from: Role, to: Role): boolean {
  if (to === "owner") return false;
  if (actor === "owner") return true;
  if (actor === "admin") return from !== "owner";
  return false;
}

export function canRemoveMember(actor: Role, target: Role, isSelf: boolean): boolean {
  if (isSelf) return true;
  if (actor === "owner") return true;
  if (actor === "admin") return target !== "owner";
  return false;
}

/** Workspace viewers are read-only everywhere: board viewer is all they can be. */
export function boardRolesFor(workspaceRole: Role): BoardRole[] {
  return workspaceRole === "viewer" ? ["viewer"] : BOARD_ROLES;
}

/** The shareable link for an invitation token (hash route: never sent to servers). */
export function invitationLink(token: string, base: string = document.baseURI): string {
  const url = new URL(base);
  url.hash = `/invite/${token}`;
  return url.toString();
}
