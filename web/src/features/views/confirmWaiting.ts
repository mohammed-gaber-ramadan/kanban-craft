import "@/lib/i18n-extra";
import type { BoardDetail } from "@/lib/api";
import type { useText } from "@/features/v3/text";

/** Asks before completing cards that still wait for others, as Card Details does. */
export function confirmWaiting(board: BoardDetail, ids: string[], tt: ReturnType<typeof useText>["tt"]): boolean {
  const dependencies = board.extensions?.["dependencies"];
  if (!dependencies || dependencies.warn_on_complete === false) return true;
  const count = board.cards.filter((c) => ids.includes(c.id) && !c.due_complete && (c.blockers ?? 0) > 0).length;
  if (!count) return true;
  return window.confirm(
    ids.length === 1
      ? tt("rel.confirmCompleteOne", "This card still waits for other cards. Mark it complete anyway?")
      : tt("rel.confirmCompleteMany", "Selected cards that still wait for others: {{n}}. Mark all of them complete anyway?", { n: count }),
  );
}
