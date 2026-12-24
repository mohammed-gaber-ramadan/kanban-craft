import "@/lib/i18n-extra";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CreateWorkspaceForm } from "./CreateWorkspaceForm";

export default function CreateWorkspaceDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("workspace.createTitle")}</DialogTitle>
          <DialogDescription>{t("workspace.createIntro")}</DialogDescription>
        </DialogHeader>
        <CreateWorkspaceForm onDone={onDone} />
      </DialogContent>
    </Dialog>
  );
}
