import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/lib/i18n";
import { api, type MembersData, type Role } from "@/lib/api";
import { ParamsProvider } from "@/lib/router";
import { MembersPage } from "./MembersPage";

const people = [
  { user_id: "u-owner", display_name: "Olive Owner", email: "olive@example.com", role: "owner" as Role, joined_at: "2026-12-01T10:00:00Z" },
  { user_id: "u-admin", display_name: "Adam Admin", email: "adam@example.com", role: "admin" as Role, joined_at: "2026-12-02T10:00:00Z" },
  { user_id: "u-member", display_name: "Mia Member", email: "mia@example.com", role: "member" as Role, joined_at: "2026-12-03T10:00:00Z" },
  { user_id: "u-viewer", display_name: "Vic Viewer", email: "vic@example.com", role: "viewer" as Role, joined_at: "2026-12-04T10:00:00Z" },
];

function data(role: Role, me: string): MembersData {
  const manager = role === "owner" || role === "admin";
  return {
    workspace: { id: "w", name: "Studio", description: "", role, archived: false, version: 1, created_at: "2026-12-01T10:00:00Z" },
    role,
    me,
    permissions: {
      edit_workspace: manager,
      archive_workspace: role === "owner",
      create_board: role !== "viewer",
      edit_content: role !== "viewer",
      view_members: true,
      manage_members: manager,
      transfer_ownership: role === "owner",
    },
    members: people,
    invitations: manager
      ? [
          {
            id: "i-1",
            email: null,
            role: "member",
            status: "pending",
            invited_by_name: "Olive Owner",
            accepted_by_name: null,
            created_at: "2026-12-20T10:00:00Z",
            expires_at: "2026-12-27T10:00:00Z",
            accepted_at: null,
            revoked_at: null,
          },
        ]
      : [],
  };
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ParamsProvider params={{ workspaceId: "w" }}>
        <MembersPage />
      </ParamsProvider>
    </QueryClientProvider>,
  );
}

const row = (email: string) => screen.getAllByTestId("member-row").find((r) => r.dataset.email === email)!;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("MembersPage", () => {
  it("gives members a read-only list: no role controls, no invitations, only Leave for themselves", async () => {
    vi.spyOn(api, "members").mockResolvedValue(data("member", "u-member"));
    renderPage();
    await waitFor(() => expect(screen.getAllByTestId("member-row")).toHaveLength(4));
    expect(screen.queryAllByTestId("role-select")).toHaveLength(0);
    expect(screen.queryByTestId("tab-invitations")).toBeNull();
    expect(screen.queryByTestId("open-transfer")).toBeNull();
    expect(screen.queryAllByTestId("remove-member")).toHaveLength(0);
    expect(within(row("mia@example.com")).getByTestId("leave-workspace")).toBeInTheDocument();
  });

  it("lets admins manage everyone except the owner", async () => {
    vi.spyOn(api, "members").mockResolvedValue(data("admin", "u-admin"));
    renderPage();
    await waitFor(() => expect(screen.getAllByTestId("member-row")).toHaveLength(4));
    expect(within(row("olive@example.com")).queryByTestId("role-select")).toBeNull();
    expect(within(row("olive@example.com")).queryByTestId("remove-member")).toBeNull();
    expect(within(row("mia@example.com")).getByTestId("role-select")).toBeInTheDocument();
    expect(within(row("vic@example.com")).getByTestId("remove-member")).toBeInTheDocument();
    expect(screen.getByTestId("tab-invitations")).toBeInTheDocument();
    expect(screen.queryByTestId("open-transfer")).toBeNull();
  });

  it("offers ownership transfer to owners and shows the invitation link once", async () => {
    vi.spyOn(api, "members").mockResolvedValue(data("owner", "u-owner"));
    const invite = vi.spyOn(api, "invite").mockResolvedValue({
      invitation: data("owner", "u-owner").invitations[0]!,
      token: "T".repeat(43),
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("open-transfer")).toBeInTheDocument());
    // The sole owner can't demote themselves here (transfer instead).
    expect(within(row("olive@example.com")).queryByTestId("role-select")).toBeNull();

    fireEvent.click(screen.getByTestId("tab-invitations"));
    await waitFor(() => expect(screen.getByTestId("invitation-list")).toBeInTheDocument());
    fireEvent.submit(screen.getByTestId("invite-form"));
    await waitFor(() => expect(screen.getByTestId("invite-link")).toBeInTheDocument());
    expect(invite).toHaveBeenCalledWith("w", { role: "member", email: undefined, expires_in_days: 7 });
    expect((screen.getByTestId("invite-link") as HTMLInputElement).value).toMatch(/#\/invite\/T{43}$/);
  });
});
