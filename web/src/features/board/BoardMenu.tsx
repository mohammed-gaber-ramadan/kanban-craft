// The board's own menu ("…" beside its settings): what is done with a whole
// board now and then. On phones it also holds the archive.
import "@/lib/i18n-extra";
import { useTranslation } from "react-i18next";
import type { RefObject } from "react";
import { ArchiveIcon, BookmarkPlusIcon, EllipsisIcon, FileUpIcon, SparklesIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useText } from "@/features/v3/text";

const ITEM = "pointer-coarse:min-h-11";

interface Props {
  triggerRef: RefObject<HTMLButtonElement | null>;
  canEdit: boolean;
  onArchived: () => void;
  onSaveTemplate: () => void;
  onImportCsv: () => void;
  onAgent: () => void;
}

export default function BoardMenu({ triggerRef, canEdit, onArchived, onSaveTemplate, onImportCsv, onAgent }: Props) {
  const { t } = useTranslation();
  const { tt } = useText();
  return (
    <DropdownMenu defaultOpen>
      <DropdownMenuTrigger ref={triggerRef} render={<Button variant="ghost" size="icon" className="size-9" aria-label={t("board.more")} data-testid="board-menu" />}>
        <EllipsisIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {canEdit && (
          <>
            <DropdownMenuItem className={ITEM} onClick={onSaveTemplate} data-testid="board-save-template">
              <BookmarkPlusIcon aria-hidden="true" />
              {tt("boardMenu.saveTemplate", "Save as template…")}
            </DropdownMenuItem>
            <DropdownMenuItem className={ITEM} onClick={onImportCsv} data-testid="board-import-csv">
              <FileUpIcon aria-hidden="true" />
              {tt("boardMenu.importCsv", "Import CSV…")}
            </DropdownMenuItem>
            <DropdownMenuItem className={`${ITEM} sm:hidden`} onClick={onArchived} data-testid="board-menu-archived">
              <ArchiveIcon aria-hidden="true" />
              {t("board.archivedItems")}
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuItem className={ITEM} onClick={onAgent} data-testid="board-agent">
          <SparklesIcon aria-hidden="true" />
          {tt("agent.launch", "Ask Crafty")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
