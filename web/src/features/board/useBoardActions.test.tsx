import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/lib/i18n";
import { api, ApiError, type BoardDetail, type Role } from "@/lib/api";
import { keys } from "@/app/queries";
import { toColumns } from "@/lib/board-model";
import { useBoardActions } from "./useBoardActions";

vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn() } }));

const board: BoardDetail = {
  id: "b",
  workspace_id: "w",
  title: "Launch",
  lists: [
    { id: "todo", title: "To do", position: "V", version: 1 },
    { id: "doing", title: "Doing", position: "k", version: 1 },
  ],
  cards: [
    { id: "c1", list_id: "todo", title: "Brief", position: "V", version: 1 },
    { id: "c2", list_id: "todo", title: "Draft", position: "k", version: 1 },
  ],
};

function setup() {
  const qc = new QueryClient();
  qc.setQueryData<{ board: BoardDetail; role: Role }>(keys.board("w", "b"), { board, role: "owner" });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useBoardActions("w", "b"), { wrapper });
  const columns = () => toColumns(qc.getQueryData<{ board: BoardDetail }>(keys.board("w", "b"))!.board);
  return { result, columns };
}

afterEach(() => vi.restoreAllMocks());

describe("optimistic card moves", () => {
  it("applies immediately and keeps the server's position on success", async () => {
    let resolve!: (v: Awaited<ReturnType<typeof api.moveCard>>) => void;
    vi.spyOn(api, "moveCard").mockImplementation(() => new Promise((r) => (resolve = r)));
    const { result, columns } = setup();
    act(() => result.current.moveCard({ cardId: "c2", toListId: "doing", prevId: null, nextId: null }));
    expect(columns()).toEqual({ todo: ["c1"], doing: ["c2"] }); // before the server answers
    await act(async () => resolve({ id: "c2", list_id: "doing", title: "Draft", position: "V", version: 2 }));
    expect(columns()).toEqual({ todo: ["c1"], doing: ["c2"] });
  });

  it("rolls back when the server rejects the move", async () => {
    vi.spyOn(api, "moveCard").mockRejectedValue(new ApiError(500, "internal_error"));
    const { toast } = await import("@/lib/toast");
    const { result, columns } = setup();
    act(() => result.current.moveCard({ cardId: "c2", toListId: "doing", prevId: null, nextId: null }));
    expect(columns()).toEqual({ todo: ["c1"], doing: ["c2"] });
    await waitFor(() => expect(columns()).toEqual({ todo: ["c1", "c2"], doing: [] }));
    expect(toast.error).toHaveBeenCalled();
  });

  it("removes an optimistic card when creation fails", async () => {
    vi.spyOn(api, "createCard").mockRejectedValue(new ApiError(422, "too_long"));
    const { result, columns } = setup();
    await act(async () => {
      await result.current.createCard("todo", "x").catch(() => undefined);
    });
    expect(columns().todo).toEqual(["c1", "c2"]);
  });
});
