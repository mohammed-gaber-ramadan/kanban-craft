// What an AI client asks its person: approving something, and imports it has
// prepared (ADR-0040). Only a signed-in browser can answer.
import { ApiError, request, url } from "./api";

export interface Approval {
  id: string;
  client: string;
  tool: string;
  summary: { title: string; where: string; url: string; effects: string[] };
  status: "pending" | "approved" | "declined" | "running" | "used" | "stale";
  created_at: string;
  expires_at: string;
  expired: boolean;
}

export const approvals = {
  waiting: () => request<{ approvals: Approval[] }>("GET", "me/approvals").then((r) => r.approvals),
  get: (id: string) => request<{ approval: Approval }>("GET", `me/approvals/${id}`).then((r) => r.approval),
  answer: (id: string, yes: boolean) => request<{ approval: Approval }>("POST", `me/approvals/${id}/${yes ? "approve" : "decline"}`, {}).then((r) => r.approval),
};

export interface Handoff {
  id: string;
  kind: "cards" | "workspace";
  /** The client that prepared it. */
  via: string;
  workspace_id: string | null;
  board_id: string | null;
  list_id: string | null;
  file: { name: string; bytes: number } | null;
  import_id: string | null;
  ended: "imported" | "declined" | null;
  expires_at: string;
}

export const handoffs = {
  get: (id: string) => request<{ handoff: Handoff }>("GET", `me/handoffs/${id}`).then((r) => r.handoff),
  /** The CSV file, as if it had been chosen here. */
  file: async (id: string, name: string) => {
    const res = await fetch(url(`me/handoffs/${id}/file`), { credentials: "same-origin", headers: { "X-TC-Request": "1" } });
    if (!res.ok) throw new ApiError(res.status, "not_found");
    return new File([await res.blob()], name, { type: "text/csv" });
  },
  attach: (id: string, importId: string) => request<void>("PUT", `me/handoffs/${id}/import`, { import_id: importId }),
  decline: (id: string) => request<void>("DELETE", `me/handoffs/${id}`),
};
