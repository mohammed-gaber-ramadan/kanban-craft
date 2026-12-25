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
  GaugeIcon,
  LayoutTemplateIcon,
  MoreHorizontalIcon,
  ZapIcon,
  ListPlusIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { api, type List, type SortBy } from "@/lib/api";
import { errorMessage } from "@/app/errors";
import { useBoardMeta } from "./boardMeta";
import type { BoardCommand } from "./BoardToolbar";
import { browserZone } from "@/lib/dates";

const ListActionDialog = lazy(() => import("./ListActionDialog"));
const SeveralCards = lazy(() => import("./SeveralCards"));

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
  const [several, setSeveral] = useState(false);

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
  const { extensions } = useBoardMeta();
  // Board tools live on the board page; the menu asks for them by event.
  const board = (detail: BoardCommand) => window.dispatchEvent(new CustomEvent<BoardCommand>("kc:board", { detail }));
  const tz = browserZone();
  const whenAdded = () => ({
    name: t("v3.listMenu.whenAddedName", { defaultValue: "When a card is added to {{list}}", list: list.title }),
    kind: "rule",
    trigger: { type: "card_created", list_id: list.id },
    conditions: { op: "and", items: [] },
    actions: [],
  });
  const sortEvery = (freq: "daily" | "weekly") => ({
    name: t("v3.listMenu.sortName", { defaultValue: "Sort {{list}}", list: list.title }),
    kind: "scheduled",
    trigger: { type: "schedule" },
    schedule: { freq, time: "08:00", weekdays: freq === "weekly" ? [1] : [], tz },
    conditions: { op: "and", items: [] },
    actions: [{ type: "sort_list", list_id: list.id, by: "due" }],
  });
  async function setWip() {
    const raw = window.prompt(
      t("v3.listMenu.wipPrompt", { defaultValue: "Most cards in “{{list}}” (empty for no limit):", list: list.title }),
      list.wip_limit ? String(list.wip_limit) : "",
    );
    if (raw === null) return;
    const limit = raw.trim() === "" ? null : Number(raw);
    if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 999)) {
      toast.error(t("v3.listMenu.wipInvalid", { defaultValue: "Enter a whole number from 1 to 999." }));
      return;
    }
    const { v3 } = await import("@/lib/api-v3");
    await run(() => v3.setWip(workspaceId, boardId, list.id, limit), t("v3.listMenu.wipSaved", { defaultValue: "Limit saved." }));
  }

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
          <DropdownMenuItem onClick={() => setSeveral(true)} data-testid="list-add-several">
            <ListPlusIcon aria-hidden="true" />
            {t("v3.listMenu.addSeveral", { defaultValue: "Add several cards…" })}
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
          {extensions?.["wip-limits"] && (
            <DropdownMenuItem onClick={() => void setWip()} data-testid="list-wip-limit">
              <GaugeIcon aria-hidden="true" />
              {t("v3.listMenu.wip", { defaultValue: "Work-in-progress limit…" })}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={() => board({ action: "templates", listId: list.id })} data-testid="list-from-template">
            <LayoutTemplateIcon aria-hidden="true" />
            {t("v3.listMenu.fromTemplate", { defaultValue: "Add card from template…" })}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>{t("v3.listMenu.automation", { defaultValue: "Automation" })}</DropdownMenuLabel>
            <DropdownMenuItem onClick={() => board({ action: "automation", draft: whenAdded() })} data-testid="list-auto-added">
              <ZapIcon aria-hidden="true" />
              {t("v3.listMenu.whenAdded", { defaultValue: "When a card is added to this list…" })}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => board({ action: "automation", draft: sortEvery("daily") })} data-testid="list-auto-daily">
              <ZapIcon aria-hidden="true" />
              {t("v3.listMenu.everyDay", { defaultValue: "Every day, sort this list by…" })}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => board({ action: "automation", draft: sortEvery("weekly") })} data-testid="list-auto-weekly">
              <ZapIcon aria-hidden="true" />
              {t("v3.listMenu.everyMonday", { defaultValue: "Every Monday, sort this list by…" })}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => board({ action: "automation" })} data-testid="list-auto-rule">
              <ZapIcon aria-hidden="true" />
              {t("v3.listMenu.createRule", { defaultValue: "Create a rule" })}
            </DropdownMenuItem>
          </DropdownMenuGroup>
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
      {several && (
        <Suspense fallback={null}>
          <SeveralCards onAdd={(title) => api.createCard(workspaceId, boardId, list.id, title)} onDone={onRefresh} onClose={() => setSeveral(false)} />
        </Suspense>
      )}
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
