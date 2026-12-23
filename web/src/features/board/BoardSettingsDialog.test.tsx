import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import "@/lib/i18n";
import { api, ApiError, type BoardDetail } from "@/lib/api";
import BoardSettingsDialog from "./BoardSettingsDialog";

const board: BoardDetail = {
  id: "b", workspace_id: "w", title: "Board", description: "", background: "classic-blue",
  favorite: false, created_by: "u", archived: false, version: 1, created_at: "", updated_at: "",
  can_manage: true, lists: [], cards: [],
};

function setup() {
  const close = vi.fn();
  const preview = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><BoardSettingsDialog workspaceId="w" board={board} onClose={close} onPreview={preview} /></QueryClientProvider>);
  return { close, preview };
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("shows saving and prevents duplicate requests until a successful save closes the panel", async () => {
  let finish!: (value: BoardDetail) => void;
  const update = vi.spyOn(api, "updateBoard").mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const { close } = setup();
  const save = screen.getByTestId("board-settings-save");
  fireEvent.click(save);
  expect(save).toBeDisabled();
  expect(save).toHaveTextContent("Saving");
  fireEvent.click(save);
  expect(update).toHaveBeenCalledTimes(1);
  finish(board);
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
});

it("shows an error and keeps the chosen background when saving fails", async () => {
  vi.spyOn(api, "updateBoard").mockRejectedValue(new ApiError(400, "invalid_background"));
  const { close, preview } = setup();
  fireEvent.click(screen.getByRole("tab", { name: "Abstract" }));
  const radio = screen.getAllByRole("radio")[0]!;
  fireEvent.click(radio);
  expect(radio).toHaveAttribute("aria-checked", "true");
  expect(preview).toHaveBeenCalled();
  fireEvent.click(screen.getByTestId("board-settings-save"));
  expect(await screen.findByTestId("board-settings-error")).toHaveTextContent("Restart Kanban Craft");
  expect(radio).toHaveAttribute("aria-checked", "true");
  expect(close).not.toHaveBeenCalled();
});
