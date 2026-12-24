// Productivity and insights endpoints (v0.2.0), used only by screens that load
// on demand (search, My work, dashboard, activity, saved filters, bulk changes).
import { b, request, type BulkOp, type DashboardData, type FeedEntry, type SavedFilter, type SearchResults, type WorkCard } from "./api";

export const pro = {
  search: (q: string) => request<{ results: SearchResults }>("GET", `search?q=${encodeURIComponent(q)}`).then((r) => r.results),
  myWork: () => request<{ cards: WorkCard[]; me: string }>("GET", "my-work"),
  dashboard: () => request<{ dashboard: DashboardData; me: string }>("GET", "dashboard"),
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
  updateFilter: (ws: string, board: string, id: string, body: { name?: string; query?: string; is_default?: boolean }) =>
    request<{ filter: SavedFilter }>("PATCH", `${b(ws, board)}/filters/${id}`, body).then((r) => r.filter),
  deleteFilter: (ws: string, board: string, id: string) => request<void>("DELETE", `${b(ws, board)}/filters/${id}`),
  setPriority: (ws: string, board: string, card: string, priority: number) =>
    request<void>("PUT", `${b(ws, board)}/cards/${card}/priority`, { priority }),
  bulk: (ws: string, board: string, operations: BulkOp[]) =>
    request<{ changed: number; undo: BulkOp[] }>("POST", `${b(ws, board)}/cards/bulk`, { operations }),
};
