// List actions (loaded the first time any list menu opens): add card, rename,
// copy, move, move all cards, sort, pin, watch, archive the list or all its
// cards. Actions that need a destination open a dialog (ListActionDialog).
import "@/lib/i18n-extra";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  ArchiveIcon,
  ArchiveXIcon,
  ArrowDownAZIcon,
  ArrowRightLeftIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  FolderInputIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { api, type List, type SortBy } from "@/lib/api";
import { errorMessage } from "@/app/errors";

const ListActionDialog = lazy(() => import("./ListActionDialog"));

export type ListDialog = "copy" | "move" | "move-cards" | "archive-cards";

interface Props {
  list: List;
  workspaceId: string;
  boardId: string;
  cardCount: number;
  defaultOpen?: boolean;
  onAddCard: () => void;
  onRename: () => void;
  onArchive: () => void;
  onRefresh: () => void;
}

export default function ListMenu({ list, workspaceId, boardId, cardCount, defaultOpen, onAddCard, onRename, onArchive, onRefresh }: Props) {
  const { t } = useTranslation();
  const [dialog, setDialog] = useState<ListDialog | null>(null);

  async function run(action: () => Promise<unknown>, success: string) {
    try {
      await action();
      toast.success(success);
      onRefresh();
    } catch (err) {
      toast.error(errorMessage(t, err));
    }
  }

  const sort = (by: SortBy) => run(() => api.sortList(workspaceId, boardId, list.id, by), t("listMenu.sorted"));

  return (
    <>
      <DropdownMenu defaultOpen={defaultOpen}>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size="icon-sm" aria-label={t("list.actions", { list: list.title })} data-testid="list-menu" />}
        >
          <MoreHorizontalIcon aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuItem onClick={onAddCard}>
            <PlusIcon aria-hidden="true" />
            {t("listMenu.addCard")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onRename}>
            <PencilIcon aria-hidden="true" />
            {t("list.rename")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setDialog("copy")} data-testid="list-copy">
            <CopyIcon aria-hidden="true" />
            {t("listMenu.copy")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setDialog("move")} data-testid="list-move">
            <FolderInputIcon aria-hidden="true" />
            {t("listMenu.move")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setDialog("move-cards")} disabled={cardCount === 0} data-testid="list-move-cards">
            <ArrowRightLeftIcon aria-hidden="true" />
            {t("listMenu.moveCards")}
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger data-testid="list-sort">
              <ArrowDownAZIcon aria-hidden="true" />
              {t("listMenu.sortBy")}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-52">
              <DropdownMenuItem onClick={() => void sort("title")} data-testid="sort-title">
                {t("listMenu.sortTitle")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => void sort("newest")}>{t("listMenu.sortNewest")}</DropdownMenuItem>
              <DropdownMenuItem onClick={() => void sort("oldest")}>{t("listMenu.sortOldest")}</DropdownMenuItem>
              <DropdownMenuItem onClick={() => void sort("due")}>{t("listMenu.sortDue")}</DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem
            onClick={() =>
              void run(() => api.pinList(workspaceId, boardId, list.id, !list.pinned), list.pinned ? t("listMenu.unpinned") : t("listMenu.pinned"))
            }
            data-testid="list-pin"
          >
            {list.pinned ? <PinOffIcon aria-hidden="true" /> : <PinIcon aria-hidden="true" />}
            {list.pinned ? t("listMenu.unpin") : t("listMenu.pin")}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() =>
              void run(
                () => api.watchList(workspaceId, boardId, list.id, !list.watching),
                list.watching ? t("listMenu.unwatched") : t("listMenu.watched"),
              )
            }
            data-testid="list-watch"
          >
            {list.watching ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
            {list.watching ? t("listMenu.unwatch") : t("listMenu.watch")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={onArchive}>
            <ArchiveIcon aria-hidden="true" />
            {t("list.archive")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setDialog("archive-cards")} disabled={cardCount === 0} data-testid="list-archive-cards">
            <ArchiveXIcon aria-hidden="true" />
            {t("listMenu.archiveCards")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog && (
        <Suspense fallback={null}>
          <ListActionDialog
            kind={dialog}
            list={list}
            workspaceId={workspaceId}
            boardId={boardId}
            cardCount={cardCount}
            onDone={onRefresh}
            onClose={() => setDialog(null)}
          />
        </Suspense>
      )}
    </>
  );
}
