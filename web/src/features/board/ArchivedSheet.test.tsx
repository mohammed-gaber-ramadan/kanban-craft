import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/lib/i18n";
import { api, ApiError, type ArchivedItems, type List } from "@/lib/api";
import ArchivedSheet from "./ArchivedSheet";
import type { BoardActions } from "./useBoardActions";

const lists: List[] = [
  { id: "l-todo", title: "To do", position: "V", version: 1 },
  { id: "l-done", title: "Done", position: "k", version: 1 },
];

const items: ArchivedItems = {
  lists: [{ id: "l-old", title: "Old ideas", card_count: 3, archived_at: "2026-12-22T14:10:00Z" }],
  cards: [
    { id: "c-1", title: "Kept card", list_id: "l-todo", list_title: "To do", list_archived: false, archived_at: "2026-12-22T14:00:00Z" },
    { id: "c-2", title: "Orphan card", list_id: "l-old", list_title: "Old ideas", list_archived: true, archived_at: "2026-12-22T13:00:00Z" },
  ],
};

function actionsMock() {
  return {
    restoreCard: vi.fn(async () => ({ id: "x" })),
    restoreList: vi.fn(async () => true),
  } as unknown as BoardActions & { restoreCard: ReturnType<typeof vi.fn>; restoreList: ReturnType<typeof vi.fn> };
}

function renderSheet(actions = actionsMock(), canEdit = true) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ArchivedSheet workspaceId="w" boardId="b" lists={lists} canEdit={canEdit} actions={actions} onClose={() => {}} />
    </QueryClientProvider>,
  );
  return actions;
}

const tab = (name: RegExp) => screen.getByRole("tab", { name });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ArchivedSheet", () => {
  it("shows a loading state, never a premature empty state", () => {
    vi.spyOn(api, "archived").mockReturnValue(new Promise(() => {}));
    renderSheet();
    expect(screen.getByLabelText("Loading…")).toBeInTheDocument();
    expect(screen.queryByTestId("archived-empty")).toBeNull();
    expect(tab(/Cards/)).toHaveTextContent("…");
  });

  it("lists cards and lists in separate tabs with accurate counts", async () => {
    vi.spyOn(api, "archived").mockResolvedValue(items);
    renderSheet();
    await waitFor(() => expect(screen.getAllByTestId("archived-card")).toHaveLength(2));
    expect(tab(/Cards/)).toHaveTextContent("2");
    expect(tab(/Lists/)).toHaveTextContent("1");
    const kept = screen.getByText("Kept card").closest("li")!;
    expect(within(kept).getByText("To do")).toBeInTheDocument();
    expect(within(kept).getByText("Archived")).toBeInTheDocument();
    expect(kept.querySelector("time")).toHaveAttribute("datetime", "2026-12-22T14:00:00Z");
    // Its own list is active: no destination needed.
    expect(within(kept).queryByLabelText("Restore into")).toBeNull();

    fireEvent.click(tab(/Lists/));
    const row = await screen.findByTestId("archived-list");
    expect(within(row).getByText("Old ideas")).toBeInTheDocument();
    expect(within(row).getByText("3 cards")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Restore list Old ideas" })).toBeEnabled();
  });

  it("asks for a destination when the card's list is archived, and restores into it", async () => {
    vi.spyOn(api, "archived").mockResolvedValue(items);
    const actions = renderSheet();
    const orphan = (await screen.findByText("Orphan card")).closest("li")!;
    expect(within(orphan).getByText("List archived")).toBeInTheDocument();
    const select = within(orphan).getByLabelText("Restore into");
    expect(select).toHaveTextContent("To do");
    fireEvent.click(select);
    const done = await screen.findByRole("option", { name: "Done" });
    fireEvent.pointerDown(done, { pointerType: "mouse" });
    fireEvent.mouseDown(done);
    fireEvent.mouseUp(done);
    fireEvent.click(done, { detail: 1 });
    expect(select).toHaveTextContent("Done");
    fireEvent.click(within(orphan).getByRole("button", { name: "Restore card Orphan card" }));
    await waitFor(() => expect(actions.restoreCard).toHaveBeenCalledWith("c-2", "l-done"));

    const kept = screen.getByText("Kept card").closest("li")!;
    fireEvent.click(within(kept).getByRole("button", { name: "Restore card Kept card" }));
    await waitFor(() => expect(actions.restoreCard).toHaveBeenCalledWith("c-1", undefined));
  });

  it("ignores a second click while a restore is in progress", async () => {
    // After the restore the server no longer lists it.
    vi.spyOn(api, "archived").mockResolvedValueOnce(items).mockResolvedValue({ lists: [], cards: items.cards });
    let finish: (v: boolean) => void = () => {};
    const actions = actionsMock();
    actions.restoreList.mockReturnValue(new Promise<boolean>((r) => (finish = r)));
    renderSheet(actions);
    fireEvent.click(await screen.findByRole("tab", { name: /Lists/ }));
    const button = await screen.findByRole("button", { name: "Restore list Old ideas" });
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    expect(button).toHaveTextContent("Restoring…");
    fireEvent.click(button);
    expect(actions.restoreList).toHaveBeenCalledTimes(1);
    finish(true);
    await waitFor(() => expect(screen.queryByTestId("archived-list")).toBeNull());
  });

  it("shows an empty state only for the category that is really empty", async () => {
    vi.spyOn(api, "archived").mockResolvedValue({ lists: [], cards: items.cards });
    renderSheet();
    await screen.findAllByTestId("archived-card");
    expect(screen.queryByTestId("archived-empty")).toBeNull();
    fireEvent.click(tab(/Lists/));
    expect(await screen.findByText("No archived lists")).toBeInTheDocument();
    expect(tab(/Lists/)).toHaveTextContent("0");
  });

  it("shows an error with a retry instead of an empty list", async () => {
    const spy = vi.spyOn(api, "archived").mockRejectedValueOnce(new ApiError(500, "generic"));
    renderSheet();
    expect(await screen.findByText("Archived items couldn't be loaded.")).toBeInTheDocument();
    expect(screen.queryByTestId("archived-empty")).toBeNull();
    spy.mockResolvedValueOnce(items);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getAllByTestId("archived-card")).toHaveLength(2));
  });

  it("hides restore controls for read-only members", async () => {
    vi.spyOn(api, "archived").mockResolvedValue(items);
    renderSheet(actionsMock(), false);
    await screen.findAllByTestId("archived-card");
    expect(screen.queryByRole("button", { name: /Restore/ })).toBeNull();
  });
});
