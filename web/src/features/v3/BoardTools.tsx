// The v0.3.0 board tools in one on-demand module (keeps the first board load
// small): custom fields, automation, extensions and card templates.
import "@/lib/i18n-extra";
import { lazy, Suspense, type RefObject } from "react";
import type { BoardDetail } from "@/lib/api";
import AutomationSheet from "./AutomationSheet";
import ExtensionsSheet from "./ExtensionsSheet";
import FieldsSheet from "./FieldsSheet";
import SaveTemplateDialog from "./SaveTemplateDialog";
import TemplatesDialog from "./TemplatesDialog";

const ImportCsvDialog = lazy(() => import("@/features/import/ImportCsvDialog"));

export type BoardTool = "fields" | "automation" | "extensions" | "templates" | "save-template" | "import-csv";

interface Props {
  boardMenuTrigger: RefObject<HTMLButtonElement | null>;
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

export default function BoardTools({ tool, boardMenuTrigger, workspaceId, board, canEdit, draft, listId, onChanged, onCreatedCard, onClose }: Props) {
  switch (tool) {
    case "fields":
      return <FieldsSheet workspaceId={workspaceId} board={board} canEdit={canEdit} onChanged={onChanged} onClose={onClose} />;
    case "automation":
      return <AutomationSheet workspaceId={workspaceId} board={board} draft={draft} onChanged={onChanged} onClose={onClose} />;
    case "extensions":
      return <ExtensionsSheet workspaceId={workspaceId} board={board} onChanged={onChanged} onClose={onClose} />;
    case "save-template":
      return <SaveTemplateDialog workspaceId={workspaceId} board={board} finalFocus={boardMenuTrigger} onClose={onClose} />;
    case "import-csv":
      return (
        <Suspense fallback={null}>
          <ImportCsvDialog workspaceId={workspaceId} board={board} onClose={onClose} />
        </Suspense>
      );
    case "templates":
      return <TemplatesDialog workspaceId={workspaceId} board={board} listId={listId} canEdit={canEdit} onCreatedCard={onCreatedCard} onClose={onClose} />;
  }
}
