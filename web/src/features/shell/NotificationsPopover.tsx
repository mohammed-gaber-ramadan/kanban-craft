// The notification list (loaded the first time the bell is opened).
import "@/lib/i18n-extra";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { BellIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { api, type Notification } from "@/lib/api";
import { formatDateTime } from "@/lib/i18n";
import { goToCard } from "@/lib/links";
import { cn } from "@/lib/utils";
import { keys, useNotifications } from "@/app/queries";
import { errorMessage } from "@/app/errors";

export function notificationText(t: TFunction, n: Notification): string {
  const d = n.data as Record<string, string | undefined>;
  const due = d.due_at ? formatDateTime(d.due_at) : "";
  const said = { actor: n.actor_name ?? t("activity.formerMember"), card: d.card ?? "", to_list: d.to_list ?? "", item: d.item ?? "", due };
  if (n.kind === "blocker_done") {
    // The blocker has no name here when it is on a board this person can't see.
    const left = Number(n.data.remaining) || 0;
    const what = `notifications.kinds.blocker${left ? "Some" : "All"}${d.blocker ? "" : "Unnamed"}`;
    return t(what, { ...said, blocker: d.blocker, count: left });
  }
  const key = `notifications.kinds.${n.kind}`;
  const msg = t(key, said);
  return msg === key ? t("notifications.kinds.generic") : msg;
}

/** Where a checklist item is, and when it is due unless the sentence says so. */
function itemPlace(t: TFunction, n: Notification): string | null {
  if (!n.kind.startsWith("item_")) return null;
  const { board, due_at } = n.data as Record<string, string | undefined>;
  const due = due_at && n.kind !== "item_due_soon" ? t("notifications.itemDue", { due: formatDateTime(due_at) }) : null;
  return [board, due].filter(Boolean).join(" · ") || null;
}

export default function NotificationsPopover({ label, unread }: { label: string; unread: number }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const query = useNotifications();
  const [open, setOpen] = useState(true);
  const list = query.data?.notifications ?? [];
  const aboutItems = query.data?.preferences?.checklist;

  async function setAboutItems(checklist: boolean) {
    qc.setQueryData<typeof query.data>(keys.notifications, (old) => old && { ...old, preferences: { checklist } });
    try {
      await api.setNotificationPreferences({ checklist });
    } catch (err) {
      toast.error(errorMessage(t, err));
    }
    void qc.invalidateQueries({ queryKey: keys.notifications });
  }

  async function openOne(n: Notification) {
    setOpen(false);
    if (!n.read) {
      void api.markRead([n.id]).then(() => qc.invalidateQueries({ queryKey: keys.notifications }));
    }
    if (!n.card_id) return;
    try {
      const board = await api.locateCard(n.workspace_id, n.card_id);
      const item = n.data.item_id;
      goToCard(n.workspace_id, board, n.card_id, typeof item === "string" ? `item:${item}` : undefined);
    } catch (err) {
      toast.error(errorMessage(t, err));
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button variant="ghost" size="icon-lg" className="relative" aria-label={label} data-testid="notification-bell">
            <BellIcon aria-hidden="true" />
            {unread > 0 && (
              <span className="absolute -end-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-destructive px-1 text-[10px] font-bold text-white" aria-hidden="true">
                {unread > 99 ? "99+" : unread}
              </span>
            )}
          </Button>
        }
      />
      <PopoverContent title={t("notifications.title")} align="end" className="w-96" data-testid="notifications">
        {unread > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="justify-self-end"
            onClick={async () => {
              await api.markRead();
              void qc.invalidateQueries({ queryKey: keys.notifications });
            }}
            data-testid="notifications-read-all"
          >
            {t("notifications.markAll")}
          </Button>
        )}
        {list.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{query.isPending ? t("app.loading") : t("notifications.none")}</p>
        ) : (
          <ul className="grid gap-1">
            {list.map((n) => (
              <li key={n.id}>
                <button
                  type="button"
                  className={cn(
                    "grid w-full gap-0.5 rounded-lg p-2 text-start text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
                    !n.read && "bg-primary/8",
                  )}
                  onClick={() => void openOne(n)}
                  data-testid="notification"
                  data-kind={n.kind}
                >
                  <span className="flex items-start gap-2">
                    {!n.read && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-primary" aria-label={t("notifications.unread")} />}
                    <span dir="auto">{notificationText(t, n)}</span>
                  </span>
                  {itemPlace(t, n) && (
                    <span className="text-xs wrap-anywhere text-muted-foreground" dir="auto">
                      {itemPlace(t, n)}
                    </span>
                  )}
                  {typeof n.data.excerpt === "string" && n.data.excerpt && (
                    <span className="line-clamp-2 text-xs text-muted-foreground" dir="auto">
                      {String(n.data.excerpt).replace(/@\[([^\]]+)\]\(user:[^)]+\)/g, "@$1")}
                    </span>
                  )}
                  <time className="text-xs text-muted-foreground" dateTime={n.created_at}>
                    {formatDateTime(n.created_at)}
                  </time>
                </button>
              </li>
            ))}
          </ul>
        )}
        {aboutItems !== undefined && (
          <label className="flex min-h-8 items-center gap-2 border-t pt-2 text-xs text-muted-foreground pointer-coarse:min-h-11">
            <input type="checkbox" className="size-4 accent-primary" checked={aboutItems} onChange={(e) => void setAboutItems(e.target.checked)} data-testid="notify-items" />
            {t("notifications.aboutItems")}
          </label>
        )}
      </PopoverContent>
    </Popover>
  );
}
