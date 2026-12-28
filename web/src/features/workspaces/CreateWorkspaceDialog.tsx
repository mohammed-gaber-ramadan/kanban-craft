import "@/lib/i18n-extra";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CreateWorkspaceForm } from "./CreateWorkspaceForm";

const ImportWorkspace = lazy(() => import("@/features/import/ImportWorkspace").then((m) => ({ default: m.ImportWorkspace })));

export default function CreateWorkspaceDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const [importing, setImporting] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className={importing ? "max-h-[90dvh] overflow-y-auto sm:max-w-lg" : undefined} data-testid={importing ? "import-workspace-dialog" : undefined}>
        {importing ? (
          <Suspense fallback={<DialogTitle>{t("workspace.import")}</DialogTitle>}>
            <ImportWorkspace onClose={onClose} onDone={onDone} />
          </Suspense>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t("workspace.createTitle")}</DialogTitle>
              <DialogDescription>{t("workspace.createIntro")}</DialogDescription>
            </DialogHeader>
            <CreateWorkspaceForm onDone={onDone} onImport={() => setImporting(true)} />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
