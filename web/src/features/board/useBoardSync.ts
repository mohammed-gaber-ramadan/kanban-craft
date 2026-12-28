// Keeps an open board in sync with other people and tabs (FR-COL-01).
//
// Server events only name what changed; this hook refetches the affected
// queries (board, open card, archived items, access) shortly after, batching
// bursts. Changes made by this tab are skipped (already applied optimistically
// and confirmed). While a drag is in progress, refreshes wait until it ends so
// the card under the pointer never jumps. After a reconnect or a "resync"
// everything is reloaded; if access is revoked, the person is taken back to the
// workspace.
import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "@/lib/toast";
import { CLIENT_ID } from "@/lib/api";
import { navigate } from "@/lib/router";
import { realtime, type RealtimeMessage } from "@/lib/realtime";
import { keys } from "@/app/queries";

export function useBoardSync(workspaceId: string, boardId: string, openCardId: string | undefined) {
  const qc = useQueryClient();
  const { t } = useTranslation();
  const openCard = useRef(openCardId);
  openCard.current = openCardId;

  useEffect(() => {
    if (!workspaceId || !boardId) return;
    let timer: number | undefined;
    let cards = new Set<string>();
    let all = false;
    let access = false;

    const flush = () => {
      if (document.querySelector('[data-dnd-state="dragging"]')) {
        timer = window.setTimeout(flush, 400);
        return;
      }
      timer = undefined;
      void qc.invalidateQueries({ queryKey: keys.board(workspaceId, boardId) });
      void qc.invalidateQueries({ queryKey: keys.archived(workspaceId, boardId) });
      void qc.invalidateQueries({ queryKey: ["boardSearch", workspaceId, boardId] });
      void qc.invalidateQueries({ queryKey: ["boardActivity", workspaceId, boardId] });
      const open = openCard.current;
      if (open && (all || cards.has(open) || cards.has("*"))) {
        void qc.invalidateQueries({ queryKey: keys.card(workspaceId, boardId, open) });
      }
      if (access || all) void qc.invalidateQueries({ queryKey: keys.boardMembers(workspaceId, boardId) });
      cards = new Set();
      all = false;
      access = false;
    };
    const schedule = () => {
      if (timer === undefined) timer = window.setTimeout(flush, 120);
    };

    const off = realtime.on((m: RealtimeMessage) => {
      if (m.type === "reconnected" || m.type === "resync") {
        all = true;
        schedule();
        return;
      }
      if (m.type === "revoked" && m.board_id === boardId) {
        toast.info(t("realtime.revoked"));
        navigate(`/w/${workspaceId}`, { replace: true });
        return;
      }
      if (m.type !== "event") return;
      if (m.kind === "access" && (m.board_id === boardId || m.workspace_id === workspaceId)) {
        access = true;
        cards.add("*");
        schedule();
        return;
      }
      if (m.board_id !== boardId || (m.client && m.client === CLIENT_ID)) return;
      // Board-level changes (labels, lists, settings) can affect the open card too.
      cards.add(m.card_id ?? "*");
      schedule();
    });
    realtime.watchBoard(workspaceId, boardId);
    return () => {
      off();
      window.clearTimeout(timer);
      realtime.unwatchBoard(boardId);
    };
  }, [qc, workspaceId, boardId, t]);
}
