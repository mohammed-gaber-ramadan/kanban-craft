// Productivity and insights endpoints (v0.2.0), used only by screens that load
// on demand (search, My work, dashboard, activity, saved filters, bulk changes).
import { b, request, type BulkOp, type DashboardData, type FeedEntry, type SavedFilter, type SearchResults, type WorkCard, type WorkItem } from "./api";

export const pro = {
  search: (q: string) => request<{ results: SearchResults }>("GET", `search?q=${encodeURIComponent(q)}`).then((r) => r.results),
  myWork: () => request<{ cards: WorkCard[]; items: WorkItem[]; me: string }>("GET", "my-work"),
  dashboard: () => request<{ dashboard: DashboardData; items?: WorkItem[]; me: string }>("GET", "dashboard"),
  /** Open checklist items of a board with a deadline before a moment, soonest first. */
  boardItems: (ws: string, board: string, before: string) =>
    request<{ items: WorkItem[] }>("GET", `workspaces/${ws}/checklist-items?${new URLSearchParams({ board_id: board, due_before: before, limit: "500" })}`).then((r) => r.items),
  /** Moves a card to the end of a list of another board of the workspace. */
  transferCard: (ws: string, board: string, card: string, to_board_id: string, to_list_id: string) =>
    request<{ board_id: string; list_id: string }>("POST", `${b(ws, board)}/cards/${card}/transfer`, { to_board_id, to_list_id }),
  boardActivity: (ws: string, board: string, opts: { before?: FeedEntry; filter?: string }) => {
    const p = new URLSearchParams({ limit: "30" });
    if (opts.filter && opts.filter !== "all") p.set("filter", opts.filter);
    if (opts.before) {
      p.set("before", opts.before.created_at);
      p.set("before_id", opts.before.id);
    }
    return request<{ entries: FeedEntry[]; more: boolean }>("GET", `${b(ws, board)}/activity?${p}`);
  },
  savedFilters: (ws: string, board: string) =>
    request<{ filters: SavedFilter[] }>("GET", `${b(ws, board)}/filters`).then((r) => r.filters),
  createFilter: (ws: string, board: string, body: { name: string; query: string; is_default?: boolean }) =>
    request<{ filter: SavedFilter }>("POST", `${b(ws, board)}/filters`, body).then((r) => r.filter),
  updateFilter: (ws: string, board: string, id: string, body: { name?: string; query?: string; is_default?: boolean; shared?: boolean }) =>
    request<{ filter: SavedFilter }>("PATCH", `${b(ws, board)}/filters/${id}`, body).then((r) => r.filter),
  deleteFilter: (ws: string, board: string, id: string) => request<void>("DELETE", `${b(ws, board)}/filters/${id}`),
  setPriority: (ws: string, board: string, card: string, priority: number) =>
    request<void>("PUT", `${b(ws, board)}/cards/${card}/priority`, { priority }),
  bulk: (ws: string, board: string, operations: BulkOp[]) =>
    request<{ changed: number; undo: BulkOp[] }>("POST", `${b(ws, board)}/cards/bulk`, { operations }),
};
