// In-app notifications (FR-COL-04): a bell with the unread count in the top bar.
// The count refreshes every minute and immediately when the server pushes a
// "notification" event; the list itself loads when the bell is first opened.
import { lazy, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { BellIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { realtime } from "@/lib/realtime";
import { keys, useNotifications } from "@/app/queries";

const NotificationsPopover = lazy(() => import("./NotificationsPopover"));

export function NotificationBell() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const query = useNotifications();
  const unread = query.data?.unread ?? 0;
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (import.meta.env.MODE === "test") return;
    realtime.start();
    return realtime.on((m) => {
      if ((m.type === "event" && m.kind === "notification") || m.type === "reconnected") {
        void qc.invalidateQueries({ queryKey: keys.notifications });
      }
    });
  }, [qc]);

  const label = unread ? t("notifications.bellUnread", { count: unread }) : t("notifications.bell");
  const button = (
    <Button variant="ghost" size="icon-lg" className="relative" aria-label={label} onClick={() => setLoaded(true)} data-testid="notification-bell">
      <BellIcon aria-hidden="true" />
      {unread > 0 && (
        <span className="absolute -end-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-destructive px-1 text-[10px] font-bold text-white" aria-hidden="true">
          {unread > 99 ? "99+" : unread}
        </span>
      )}
    </Button>
  );
  if (!loaded) return button;
  return (
    <Suspense fallback={button}>
      <NotificationsPopover label={label} unread={unread} />
    </Suspense>
  );
}
