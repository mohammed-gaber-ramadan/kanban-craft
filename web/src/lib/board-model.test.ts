import { describe, expect, it } from "vitest";
import type { BoardDetail } from "./api";
import { appendCard, applyMove, moveInColumns, neighbours, toColumns } from "./board-model";

const board: BoardDetail = {
  id: "b",
  workspace_id: "w",
  title: "Launch",
  lists: [
    { id: "todo", title: "To do", position: "V", version: 1 },
    { id: "doing", title: "Doing", position: "k", version: 1 },
  ],
  cards: [
    { id: "c2", list_id: "todo", title: "Draft", position: "k", version: 1 },
    { id: "c1", list_id: "todo", title: "Brief", position: "V", version: 1 },
    { id: "c3", list_id: "todo", title: "Review", position: "s", version: 1 },
  ],
};

describe("board model", () => {
  it("orders cards by position per list", () => {
    expect(toColumns(board)).toEqual({ todo: ["c1", "c2", "c3"], doing: [] });
  });

  it("moves between columns and reports neighbours", () => {
    const cols = moveInColumns(toColumns(board), "c2", "doing", 0);
    expect(cols).toEqual({ todo: ["c1", "c3"], doing: ["c2"] });
    expect(neighbours(cols, "doing", "c2")).toEqual({ prev_card_id: null, next_card_id: null });
    const within = moveInColumns(toColumns(board), "c3", "todo", 0);
    expect(within.todo).toEqual(["c3", "c1", "c2"]);
    expect(neighbours(within, "todo", "c3")).toEqual({ prev_card_id: null, next_card_id: "c1" });
    expect(neighbours(within, "todo", "c1")).toEqual({ prev_card_id: "c3", next_card_id: "c2" });
  });

  it("applies an optimistic move with a provisional position", () => {
    const moved = applyMove(board, "c3", "todo", null, "c1");
    expect(toColumns(moved).todo).toEqual(["c3", "c1", "c2"]);
    const across = applyMove(board, "c1", "doing", null, null);
    expect(toColumns(across)).toEqual({ todo: ["c2", "c3"], doing: ["c1"] });
    const between = applyMove(board, "c3", "todo", "c1", "c2");
    expect(toColumns(between).todo).toEqual(["c1", "c3", "c2"]);
    // The original board object is untouched (rollback relies on it).
    expect(toColumns(board).todo).toEqual(["c1", "c2", "c3"]);
  });

  it("appends optimistic cards at the end", () => {
    const next = appendCard(board, { id: "temp-1", list_id: "todo", title: "New", version: 0 });
    expect(toColumns(next).todo).toEqual(["c1", "c2", "c3", "temp-1"]);
  });
});
