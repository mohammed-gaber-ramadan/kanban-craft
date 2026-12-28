import "@/lib/i18n-extra";
// Permanent board deletion (decision D4): only archived boards, only after the
// exact title is typed. Visually distinct (destructive) from reversible archiving.
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/FormField";
import { api, type BoardSummary } from "@/lib/api";
import { keys } from "@/app/queries";
import { errorMessage } from "@/app/errors";

export default function DeleteBoardDialog({ workspaceId, board, onClose }: { workspaceId: string; board: BoardSummary; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await api.deleteBoard(workspaceId, board.id, typed);
      void qc.invalidateQueries({ queryKey: keys.boardsAll(workspaceId) });
      qc.removeQueries({ queryKey: keys.board(workspaceId, board.id) });
      toast.success(t("workspace.boardDeleted", { title: board.title }));
      onClose();
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid="delete-board-dialog">
        <DialogHeader>
          <DialogTitle className="text-destructive">{t("board.deleteTitle")}</DialogTitle>
          <DialogDescription>{t("board.deleteBody", { title: board.title })}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={submit}>
          <FormField
            label={t("board.deleteConfirmLabel")}
            value={typed}
            autoComplete="off"
            onChange={(e) => setTyped(e.target.value)}
            error={error}
            placeholder={board.title}
          />
          <Button type="submit" variant="destructive" className="h-10" disabled={busy || typed !== board.title}>
            <Trash2Icon aria-hidden="true" />
            {t("board.deleteConfirm")}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
