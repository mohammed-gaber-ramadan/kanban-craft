// Changes several selected cards at once. Every change is all or nothing (the
// server refuses the whole change if any card can't take it) and offers Undo.
import "@/lib/i18n-extra";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArchiveIcon, CheckIcon, Loader2Icon, RotateCcwIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { type BoardDetail, type BulkAction, type BulkOp } from "@/lib/api";
import { pro } from "@/lib/api-productivity";
import { PRIORITY_KEY, PRIORITY_LEVELS } from "@/lib/priority";
import { errorMessage } from "@/app/errors";
import { keys } from "@/app/queries";
import { selectClass } from "./shared";

interface Props {
  workspaceId: string;
  board: BoardDetail;
  selected: Set<string>;
  onSelectAll: () => void;
  onClear: () => void;
  onClose: () => void;
  onDone: () => void;
}

/** A date input value ("2026-12-31") as that day at 17:00 local time. */
export const endOfWorkday = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y!, m! - 1, d!, 17, 0, 0).toISOString();
};

export default function BulkBar({ workspaceId, board, selected, onSelectAll, onClear, onClose, onDone }: Props) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [person, setPerson] = useState("");
  const [label, setLabel] = useState("");
  const [day, setDay] = useState("");
  const ids = [...selected];
  const count = ids.length;
  const lists = [...board.lists].sort((a, b) => (a.position < b.position ? -1 : 1));

  async function send(ops: BulkOp[], message: (n: number) => string, undoable = true) {
    if (busy) return;
    setBusy(true);
    try {
      const r = await pro.bulk(workspaceId, board.id, ops);
      onDone();
      void qc.invalidateQueries({ queryKey: keys.board(workspaceId, board.id) });
      toast.success(message(r.changed), {
        action:
          undoable && r.undo.length > 0
            ? {
                label: t("bulk.undo"),
                onClick: () => {
                  pro
                    .bulk(workspaceId, board.id, r.undo)
                    .then(() => {
                      onDone();
                      toast.success(t("bulk.undone"));
                    })
                    .catch((err) => toast.error(errorMessage(t, err)));
                },
              }
            : undefined,
      });
    } catch (err) {
      toast.error(t("bulk.failed", { reason: errorMessage(t, err) }));
    } finally {
      setBusy(false);
    }
  }

  const act = (action: BulkAction, msg: string) => void send([{ card_ids: ids, action }], (n) => t(msg, { count: n }));
  const none = count === 0 || busy;

  return (
    <div
      role="region"
      aria-label={t("bulk.region")}
      className="fixed inset-x-2 bottom-2 z-40 mx-auto max-w-5xl rounded-xl border bg-popover p-2 text-popover-foreground shadow-lifted sm:inset-x-4"
      data-testid="bulk-bar"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="px-1 text-sm font-semibold" role="status" aria-live="polite" data-testid="bulk-count">
          {t("bulk.selected", { count })}
        </span>
        <Button variant="ghost" size="sm" onClick={onSelectAll} data-testid="bulk-select-all">
          {t("bulk.selectAll")}
        </Button>
        <Button variant="ghost" size="sm" onClick={onClear} disabled={count === 0}>
          {t("bulk.clear")}
        </Button>
        {busy && <Loader2Icon className="size-4 animate-spin text-muted-foreground" aria-label={t("app.loading")} />}
        <Button variant="ghost" size="icon-sm" className="ms-auto" onClick={onClose} aria-label={t("bulk.done")} data-testid="bulk-close">
          <XIcon aria-hidden="true" />
        </Button>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-2 border-t pt-2">
        <select
          className={selectClass}
          aria-label={t("bulk.moveTo")}
          value=""
          disabled={none}
          onChange={(e) => e.target.value && act({ type: "move", list_id: e.target.value }, "bulk.moved")}
          data-testid="bulk-move"
        >
          <option value="">{t("bulk.moveTo")}</option>
          {lists.map((l) => (
            <option key={l.id} value={l.id}>
              {l.title}
            </option>
          ))}
        </select>
        <select
          className={selectClass}
          aria-label={t("bulk.priority")}
          value=""
          disabled={none}
          onChange={(e) => e.target.value !== "" && act({ type: "priority", priority: Number(e.target.value) }, "bulk.prioritised")}
          data-testid="bulk-priority"
        >
          <option value="">{t("bulk.priority")}</option>
          {PRIORITY_LEVELS.map((p) => (
            <option key={p} value={p}>
              {t(`priority.${PRIORITY_KEY[p]}`)}
            </option>
          ))}
        </select>
        <span className="inline-flex items-center gap-1">
          <select className={selectClass} aria-label={t("bulk.person")} value={person} onChange={(e) => setPerson(e.target.value)} data-testid="bulk-person">
            <option value="">{t("bulk.person")}</option>
            {(board.people ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.display_name}
              </option>
            ))}
          </select>
          <Button variant="outline" size="sm" disabled={none || !person} onClick={() => act({ type: "assign", user_id: person, on: true }, "bulk.assigned")} data-testid="bulk-assign">
            {t("bulk.assign")}
          </Button>
          <Button variant="outline" size="sm" disabled={none || !person} onClick={() => act({ type: "assign", user_id: person, on: false }, "bulk.unassigned")}>
            {t("bulk.unassign")}
          </Button>
        </span>
        {(board.labels ?? []).length > 0 && (
          <span className="inline-flex items-center gap-1">
            <select className={selectClass} aria-label={t("bulk.label")} value={label} onChange={(e) => setLabel(e.target.value)} data-testid="bulk-label">
              <option value="">{t("bulk.label")}</option>
              {(board.labels ?? []).map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name || t(`labels.color.${l.color}`)}
                </option>
              ))}
            </select>
            <Button variant="outline" size="sm" disabled={none || !label} onClick={() => act({ type: "label", label_id: label, on: true }, "bulk.labelled")} data-testid="bulk-label-add">
              {t("bulk.apply")}
            </Button>
            <Button variant="outline" size="sm" disabled={none || !label} onClick={() => act({ type: "label", label_id: label, on: false }, "bulk.unlabelled")}>
              {t("bulk.remove")}
            </Button>
          </span>
        )}
        <span className="inline-flex items-center gap-1">
          <input type="date" className={selectClass} aria-label={t("bulk.dueDate")} value={day} onChange={(e) => setDay(e.target.value)} data-testid="bulk-due" />
          <Button variant="outline" size="sm" disabled={none || !day} onClick={() => act({ type: "due", due_at: endOfWorkday(day) }, "bulk.dated")} data-testid="bulk-due-set">
            {t("bulk.setDue")}
          </Button>
          <Button variant="outline" size="sm" disabled={none} onClick={() => act({ type: "due", due_at: null }, "bulk.undated")}>
            {t("bulk.clearDue")}
          </Button>
        </span>
        <Button variant="outline" size="sm" disabled={none} onClick={() => act({ type: "complete", done: true }, "bulk.completed")} data-testid="bulk-complete">
          <CheckIcon aria-hidden="true" />
          {t("bulk.complete")}
        </Button>
        <Button variant="outline" size="sm" disabled={none} onClick={() => act({ type: "complete", done: false }, "bulk.reopened")}>
          <RotateCcwIcon aria-hidden="true" />
          {t("bulk.incomplete")}
        </Button>
        {confirmArchive ? (
          <span className="inline-flex items-center gap-1 rounded-md bg-destructive/10 px-2 py-1 text-sm" role="alert">
            {t("bulk.confirmArchive", { count })}
            <Button
              variant="destructive"
              size="sm"
              disabled={none}
              onClick={() => {
                setConfirmArchive(false);
                act({ type: "archive" }, "bulk.archived");
              }}
              data-testid="bulk-archive-confirm"
            >
              {t("bulk.archive")}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirmArchive(false)}>
              {t("bulk.cancel")}
            </Button>
          </span>
        ) : (
          <Button variant="outline" size="sm" disabled={none} onClick={() => setConfirmArchive(true)} data-testid="bulk-archive">
            <ArchiveIcon aria-hidden="true" />
            {t("bulk.archive")}
          </Button>
        )}
      </div>
    </div>
  );
}
