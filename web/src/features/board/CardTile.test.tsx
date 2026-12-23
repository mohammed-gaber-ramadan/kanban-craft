import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import "@/lib/i18n";
import type { Card } from "@/lib/api";
import { CardTileView } from "./CardTile";
import { BoardMetaContext } from "./boardMeta";

afterEach(cleanup);

const meta = {
  labels: new Map([["l1", { id: "l1", name: "Urgent", color: "red" }]]),
  people: new Map([
    ["p1", { id: "p1", display_name: "Ada Lovelace", email: "ada@example.com" }],
    ["p2", { id: "p2", display_name: "Bo Diddley", email: "bo@example.com" }],
  ]),
};

function tile(card: Partial<Card>) {
  render(
    <BoardMetaContext.Provider value={meta}>
      <CardTileView card={{ id: "c", list_id: "l", title: "Task", position: "V", version: 1, ...card }} />
    </BoardMetaContext.Provider>,
  );
}

describe("card tile badges", () => {
  it("shows labels, due state, counts and assignees", () => {
    tile({
      labels: ["l1", "missing"],
      assignees: ["p1", "p2"],
      due_at: "2000-01-01T10:00:00Z",
      due_complete: false,
      checklist_total: 4,
      checklist_done: 1,
      comments: 3,
      attachments: 2,
      has_description: true,
    });
    expect(screen.getByTitle("Urgent (red)")).toBeInTheDocument();
    expect(screen.getByTestId("tile-due")).toHaveAttribute("data-due", "overdue");
    expect(screen.getByText("Overdue")).toBeInTheDocument();
    expect(screen.getByTestId("tile-checklist")).toHaveTextContent("1/4");
    expect(screen.getByText("3 comments")).toBeInTheDocument();
    expect(screen.getByText("2 attachments")).toBeInTheDocument();
    expect(screen.getByTestId("tile-assignees")).toHaveTextContent("AL");
    expect(screen.getByTestId("tile-assignees")).toHaveTextContent("BD");
  });

  it("stays a plain title without badges", () => {
    tile({});
    expect(screen.getByText("Task")).toBeInTheDocument();
    expect(screen.queryByTestId("tile-due")).toBeNull();
    expect(screen.queryByTestId("tile-assignees")).toBeNull();
  });
});
