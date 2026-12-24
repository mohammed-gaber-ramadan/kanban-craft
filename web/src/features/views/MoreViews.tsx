// The v0.3.0 board views (timeline, dashboard, map) in one on-demand module.
import "@/lib/i18n-extra";
import type { BoardDetail } from "@/lib/api";
import type { BoardViewState } from "@/lib/view-state";
import DashboardView from "./DashboardView";
import MapView from "./MapView";
import TimelineView from "./TimelineView";

interface Props {
  view: "timeline" | "dashboard" | "map";
  workspaceId: string;
  board: BoardDetail;
  canEdit: boolean;
  me: string | null;
  onOpenCard: (cardId: string) => void;
  onRefresh: () => void;
  onFilter: (next: Partial<BoardViewState>) => void;
}

export default function MoreViews({ view, workspaceId, board, canEdit, me, onOpenCard, onRefresh, onFilter }: Props) {
  if (view === "timeline") return <TimelineView workspaceId={workspaceId} board={board} canEdit={canEdit} onOpenCard={onOpenCard} onRefresh={onRefresh} />;
  if (view === "dashboard") return <DashboardView workspaceId={workspaceId} board={board} me={me} onFilter={onFilter} />;
  return <MapView workspaceId={workspaceId} board={board} canEdit={canEdit} onOpenCard={onOpenCard} onRefresh={onRefresh} />;
}
