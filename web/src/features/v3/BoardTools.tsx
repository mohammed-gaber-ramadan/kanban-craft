// The v0.3.0 board tools in one on-demand module (keeps the first board load
// small): custom fields, automation, extensions and card templates.
import "@/lib/i18n-extra";
import type { BoardDetail } from "@/lib/api";
import AutomationSheet from "./AutomationSheet";
import ExtensionsSheet from "./ExtensionsSheet";
import FieldsSheet from "./FieldsSheet";
import TemplatesDialog from "./TemplatesDialog";

export type BoardTool = "fields" | "automation" | "extensions" | "templates";

interface Props {
  tool: BoardTool;
  workspaceId: string;
  board: BoardDetail;
  canEdit: boolean;
  draft: unknown;
  listId: string | null;
  onChanged: () => void;
  onCreatedCard: (id: string) => void;
  onClose: () => void;
}

export default function BoardTools({ tool, workspaceId, board, canEdit, draft, listId, onChanged, onCreatedCard, onClose }: Props) {
  switch (tool) {
    case "fields":
      return <FieldsSheet workspaceId={workspaceId} board={board} canEdit={canEdit} onChanged={onChanged} onClose={onClose} />;
    case "automation":
      return <AutomationSheet workspaceId={workspaceId} board={board} draft={draft} onChanged={onChanged} onClose={onClose} />;
    case "extensions":
      return <ExtensionsSheet workspaceId={workspaceId} board={board} onChanged={onChanged} onClose={onClose} />;
    case "templates":
      return <TemplatesDialog workspaceId={workspaceId} board={board} listId={listId} canEdit={canEdit} onCreatedCard={onCreatedCard} onClose={onClose} />;
  }
}
