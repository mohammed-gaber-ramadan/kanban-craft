// Dialogs for list actions that need a destination or a confirmation: copy the
// list (to this or another board of the workspace), move it to another board,
// move all its cards to another list (of any board you can edit), and archive
// all its cards. The server re-checks edit rights on both boards.
import "@/lib/i18n-extra";
import { useId, useMemo, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { FormField } from "@/components/FormField";
import { api, type List } from "@/lib/api";
import { navigate } from "@/lib/router";
import { errorMessage } from "@/app/errors";
import type { ListDialog } from "./ListMenu";

interface Props {
  kind: ListDialog;
  list: List;
  workspaceId: string;
  boardId: string;
  cardCount: number;
  onDone: () => void;
  onClose: () => void;
}

export default function ListActionDialog({ kind, list, workspaceId, boardId, cardCount, onDone, onClose }: Props) {
  const { t } = useTranslation();
  const [title, setTitle] = useState(list.title);
  const [toBoard, setToBoard] = useState(kind === "move" ? "" : boardId);
  const [toList, setToList] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const boardSelect = useId();
  const listSelect = useId();

  const boards = useQuery({
    queryKey: ["boards", workspaceId, false, "", "editable"],
    queryFn: () => api.boards(workspaceId),
    enabled: kind !== "archive-cards",
  });
  const target = useQuery({
    queryKey: ["board", workspaceId, toBoard],
    queryFn: () => api.board(workspaceId, toBoard),
    enabled: kind === "move-cards" && !!toBoard,
  });
  const boardOptions = useMemo(
    () =>
      (boards.data?.boards ?? [])
        .filter((b) => b.can_edit !== false && (kind !== "move" || b.id !== boardId))
        .map((b) => ({ value: b.id, label: b.id === boardId ? t("listMenu.thisBoard", { board: b.title }) : b.title })),
    [boards.data, kind, boardId, t],
  );
  const listOptions = useMemo(
    () =>
      [...(target.data?.board.lists ?? [])]
        .filter((l) => l.id !== list.id)
        .sort((a, b) => (a.position < b.position ? -1 : 1))
        .map((l) => ({ value: l.id, label: l.title })),
    [target.data, list.id],
  );

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      if (kind === "copy") {
        await api.copyList(workspaceId, boardId, list.id, title.trim(), toBoard);
        toast.success(t("listMenu.copied"));
      } else if (kind === "move") {
        await api.transferList(workspaceId, boardId, list.id, toBoard);
        toast.success(t("listMenu.movedList"), {
          action: { label: t("listMenu.openBoard"), onClick: () => navigate(`/w/${workspaceId}/b/${toBoard}`) },
        });
      } else if (kind === "move-cards") {
        const r = await api.moveAllCards(workspaceId, boardId, list.id, toBoard, toList);
        toast.success(t("listMenu.movedCards", { count: r.moved }));
      } else {
        const r = await api.archiveAllCards(workspaceId, boardId, list.id);
        toast.success(t("listMenu.archivedCards", { count: r.archived }));
      }
      onDone();
      onClose();
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  const titles: Record<ListDialog, string> = {
    copy: t("listMenu.copy"),
    move: t("listMenu.move"),
    "move-cards": t("listMenu.moveCards"),
    "archive-cards": t("listMenu.archiveCards"),
  };
  const intros: Record<ListDialog, string> = {
    copy: t("listMenu.copyIntro"),
    move: t("listMenu.moveIntro"),
    "move-cards": t("listMenu.moveCardsIntro", { count: cardCount }),
    "archive-cards": t("listMenu.archiveCardsIntro", { count: cardCount, list: list.title }),
  };
  const ready =
    kind === "archive-cards" ||
    (kind === "copy" && title.trim() !== "" && !!toBoard) ||
    (kind === "move" && !!toBoard) ||
    (kind === "move-cards" && !!toBoard && !!toList);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid="list-action-dialog">
        <DialogHeader>
          <DialogTitle>{titles[kind]}</DialogTitle>
          <DialogDescription>{intros[kind]}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={submit}>
          {kind === "copy" && (
            <FormField label={t("listMenu.newName")} value={title} maxLength={120} required onChange={(e) => setTitle(e.target.value)} />
          )}
          {kind !== "archive-cards" && (
            <div className="grid gap-1.5">
              <Label htmlFor={boardSelect}>{t("listMenu.board")}</Label>
              <SelectField
                id={boardSelect}
                value={toBoard}
                className="data-[size=default]:h-10"
                options={[...(kind === "move" ? [{ value: "", label: t("listMenu.chooseBoard") }] : []), ...boardOptions]}
                onValueChange={(v) => {
                  setToBoard(v);
                  setToList("");
                }}
                data-testid="list-action-board"
              />
              {kind === "move" && boardOptions.length === 0 && boards.data && (
                <p className="text-xs text-muted-foreground">{t("listMenu.noOtherBoards")}</p>
              )}
            </div>
          )}
          {kind === "move-cards" && (
            <div className="grid gap-1.5">
              <Label htmlFor={listSelect}>{t("listMenu.list")}</Label>
              <SelectField
                id={listSelect}
                value={toList}
                className="data-[size=default]:h-10"
                options={[{ value: "", label: t("listMenu.chooseList") }, ...listOptions]}
                onValueChange={setToList}
                disabled={!target.data}
                data-testid="list-action-list"
              />
            </div>
          )}
          {error && (
            <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t("board.cancel")}
            </Button>
            <Button
              type="submit"
              variant={kind === "archive-cards" ? "destructive" : "default"}
              disabled={busy || !ready}
              data-testid="list-action-submit"
            >
              {busy && <Loader2Icon className="animate-spin" aria-hidden="true" />}
              {titles[kind]}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
