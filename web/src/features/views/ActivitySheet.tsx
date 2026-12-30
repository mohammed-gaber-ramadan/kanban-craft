// The board's history, newest first: who did what, when, on which card or list.
// Paged ("Show more") and filterable by kind of change. Only recorded events
// appear; nothing before history was introduced is invented.
import { Imported } from "@/features/import/Imported";
import "@/lib/i18n-extra";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Loader2Icon } from "lucide-react";
import { Avatar } from "@/components/Avatar";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { type Activity, type FeedEntry } from "@/lib/api";
import { pro } from "@/lib/api-productivity";
import { formatDateTime } from "@/lib/i18n";
import { errorMessage } from "@/app/errors";
import { keys } from "@/app/queries";
import { activityText } from "@/features/card/CardActivity";

const FILTERS = ["all", "cards", "moves", "members", "labels", "dates", "comments", "attachments", "checklists", "lists", "archive"] as const;

interface Props {
  workspaceId: string;
  boardId: string;
  onOpenCard: (cardId: string) => void;
  onClose: () => void;
}

/** One line of history (shared by the dashboard). */
export function FeedLine({ entry, onOpenCard, showBoard }: { entry: FeedEntry; onOpenCard?: (e: FeedEntry) => void; showBoard?: boolean }) {
  const { t } = useTranslation();
  const asActivity: Activity = { id: entry.id, actor_id: entry.actor_id, actor_name: entry.actor_name, kind: entry.kind, data: entry.data, created_at: entry.created_at };
  const who = entry.automation_name
    ? t("v3.activity.who", { defaultValue: "{{who}} (automation “{{name}}”)", who: entry.actor_name ?? t("activity.formerMember"), name: entry.automation_name })
    : (entry.actor_name ?? t("activity.formerMember"));
  const where = entry.card_title ?? entry.list_title;
  return (
    <li className="flex gap-3" data-testid="feed-entry" data-kind={entry.kind}>
      <Avatar name={who} avatar={entry.actor_avatar} className="size-8 text-xs" />
      <div className="min-w-0 flex-1 text-sm">
        <p>
          <span className="font-medium">{who}</span> <Imported id={entry.actor_id} name={entry.actor_name} /> {activityText(t, asActivity)}
        </p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
          {where &&
            (entry.card_id && onOpenCard ? (
              <button type="button" className="max-w-56 truncate rounded font-medium text-primary underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" onClick={() => onOpenCard(entry)}>
                {entry.card_title ?? where}
              </button>
            ) : (
              <span className="max-w-56 truncate">{where}</span>
            ))}
          {entry.card_title && entry.list_title && <span>· {entry.list_title}</span>}
          {showBoard && <span>· {entry.board_title}</span>}
          {entry.via && <span data-testid="via-client">· {t("v3.activity.viaClient", { defaultValue: "via {{name}}", name: entry.via })}</span>}
          <span>· {formatDateTime(entry.created_at)}</span>
        </p>
      </div>
    </li>
  );
}

export default function ActivitySheet({ workspaceId, boardId, onOpenCard, onClose }: Props) {
  const filterId = useId();
  const { t } = useTranslation();
  const rtl = document.documentElement.dir === "rtl";
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("all");
  const feed = useInfiniteQuery({
    queryKey: keys.boardActivity(workspaceId, boardId, filter),
    queryFn: ({ pageParam }) => pro.boardActivity(workspaceId, boardId, { before: pageParam, filter }),
    initialPageParam: undefined as FeedEntry | undefined,
    getNextPageParam: (last) => (last.more ? last.entries[last.entries.length - 1] : undefined),
    staleTime: 0,
  });
  const entries = feed.data?.pages.flatMap((p) => p.entries) ?? [];

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side={rtl ? "left" : "right"}
        className="w-full gap-0 overflow-y-auto data-[side=left]:w-full data-[side=right]:w-full sm:max-w-md data-[side=left]:sm:max-w-md data-[side=right]:sm:max-w-md"
        data-testid="activity-sheet"
      >
        <SheetHeader className="border-b">
          <SheetTitle>{t("boardActivity.title")}</SheetTitle>
          <SheetDescription>{t("boardActivity.intro")}</SheetDescription>
          <div className="mt-2 flex items-center gap-2 text-sm">
            <label htmlFor={filterId}>{t("boardActivity.show")}</label>
            <SelectField
              id={filterId}
              size="sm"
              className="w-48"
              value={filter}
              onValueChange={(v) => setFilter(v as (typeof FILTERS)[number])}
              options={FILTERS.map((f) => ({ value: f, label: t(`boardActivity.filter.${f}`) }))}
              data-testid="activity-filter"
            />
          </div>
        </SheetHeader>
        <div className="p-4">
          {feed.isPending && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
              <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
              {t("app.loading")}
            </p>
          )}
          {feed.error && (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage(t, feed.error)}
            </p>
          )}
          {feed.data && entries.length === 0 && <p className="text-sm text-muted-foreground">{t("boardActivity.empty")}</p>}
          <ol className="grid gap-4" data-testid="activity-feed-list">
            {entries.map((e) => (
              <FeedLine
                key={e.id}
                entry={e}
                onOpenCard={(x) => {
                  onClose();
                  onOpenCard(x.card_id!);
                }}
              />
            ))}
          </ol>
          {feed.hasNextPage && (
            <Button variant="outline" size="sm" className="mt-4 w-full" disabled={feed.isFetchingNextPage} onClick={() => void feed.fetchNextPage()} data-testid="activity-more">
              {feed.isFetchingNextPage && <Loader2Icon className="animate-spin" aria-hidden="true" />}
              {t("boardActivity.more")}
            </Button>
          )}
          <p className="mt-6 text-xs text-muted-foreground">{t("activity.historyNote")}</p>
        </div>
      </SheetContent>
    </Sheet>
  );
}
