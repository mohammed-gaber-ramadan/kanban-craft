import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EVERYTHING, type Place, type Scope } from "@/lib/api-ai";
import "@/lib/i18n";
import { sameScope, ScopePicker } from "./ScopePicker";

afterEach(cleanup);
const board = (id: string, title: string) => ({ id, title, background: "slate", private: id === "b3" });
const places = [
  { id: "w1", name: "Product", archived: false, organization: true, boards: [board("b1", "Website"), board("b2", "Mobile")] },
  { id: "w2", name: "Marketing", archived: false, organization: false, boards: [board("b3", "Campaign")] },
] as unknown as Place[];

function pick(scope: Partial<Scope> = {}) {
  const onChoose = vi.fn<(s: Scope) => void>();
  render(<ScopePicker scope={{ ...EVERYTHING, ...scope }} places={places} organization talking onChoose={onChoose} onBack={() => {}} />);
  const use = () => {
    fireEvent.click(screen.getByTestId("scope-apply"));
    return onChoose.mock.lastCall![0];
  };
  return { use };
}
const tick = (name: RegExp) => fireEvent.click(screen.getByRole("checkbox", { name }));

describe("choosing what Crafty looks at", () => {
  it("takes workspaces and boards, and a whole workspace without one of them", () => {
    const p = pick();
    expect(screen.getByTestId("scope-chosen")).toHaveTextContent("everything you can open");
    tick(/^Website/);
    tick(/^Campaign/);
    expect(p.use()).toMatchObject({ workspaces: [], boards: ["b1", "b3"] });
    tick(/^Product/);
    expect(p.use()).toMatchObject({ workspaces: ["w1"], boards: ["b3"] });
    tick(/^Mobile/);
    expect(p.use()).toMatchObject({ workspaces: [], boards: ["b3", "b1"] });
    fireEvent.click(screen.getByRole("button", { name: "Remove Campaign" }));
    expect(p.use().boards).toEqual(["b1"]);
    fireEvent.click(screen.getByTestId("scope-clear"));
    expect(sameScope(p.use(), EVERYTHING)).toBe(true);
  });

  it("finds, and says where Organization Claude isn't allowed", () => {
    pick();
    expect(screen.getByRole("checkbox", { name: /Marketing/ })).toHaveAccessibleName(/isn’t allowed here/);
    fireEvent.change(screen.getByTestId("scope-find"), { target: { value: "camp" } });
    expect(within(screen.getByTestId("scope-list")).getAllByRole("checkbox")).toHaveLength(2);
    fireEvent.change(screen.getByTestId("scope-find"), { target: { value: "nothing" } });
    expect(screen.getByText(/is called that/)).toBeInTheDocument();
  });

  it("warns that the conversation ends only when something changes", () => {
    pick({ mine: true });
    expect(screen.queryByTestId("scope-anew")).toBeNull();
    fireEvent.click(screen.getByTestId("scope-all"));
    expect(screen.getByTestId("scope-anew")).toBeInTheDocument();
  });

  it("forgets what isn't there any more", () => {
    expect(pick({ workspaces: ["gone", "w2"], boards: ["old"] }).use()).toMatchObject({ workspaces: ["w2"], boards: [] });
  });
});
