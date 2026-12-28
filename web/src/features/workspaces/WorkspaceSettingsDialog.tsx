import "@/lib/i18n-extra";
// Workspace settings: name, description, appearance, export, archive / restore (owner).
import { useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { ArchiveIcon, ArchiveRestoreIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { FormField } from "@/components/FormField";
import { api, ApiError, type Workspace, type WorkspacePermissions } from "@/lib/api";
import { keys } from "@/app/queries";
import { errorMessage, fieldOf } from "@/app/errors";
import WorkspaceAppearance from "@/features/v3/WorkspaceAppearance";
import ImportedFrom from "./ImportedFrom";
import Retention from "./Retention";
import WorkspaceExport from "./WorkspaceExport";

interface Props {
  workspace: Workspace;
  permissions: WorkspacePermissions;
  onClose: () => void;
}

export default function WorkspaceSettingsDialog({ workspace, permissions, onClose }: Props) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [name, setName] = useState(workspace.name);
  const [description, setDescription] = useState(workspace.description);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const descId = useId();

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: keys.workspaces });
    void qc.invalidateQueries({ queryKey: keys.boardsAll(workspace.id) });
    void qc.invalidateQueries({ queryKey: ["board", workspace.id] });
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.updateWorkspace(workspace.id, { name, description, expected_version: workspace.version });
      invalidate();
      toast.success(t("workspace.saved"));
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.code === "version_conflict") invalidate();
      setError({ message: errorMessage(t, err), field: fieldOf(err) });
    } finally {
      setBusy(false);
    }
  }

  async function setArchived(archived: boolean) {
    setBusy(true);
    try {
      if (archived) await api.archiveWorkspace(workspace.id);
      else await api.restoreWorkspace(workspace.id);
      invalidate();
      toast.success(archived ? t("workspace.archived") : t("workspace.restored"));
      onClose();
    } catch (err) {
      setError({ message: errorMessage(t, err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" data-testid="workspace-settings">
        <DialogHeader>
          <DialogTitle>{t("workspace.settings")}</DialogTitle>
          <DialogDescription>{t("workspace.settingsIntro")}</DialogDescription>
        </DialogHeader>
        {permissions.edit_workspace && (
          <form className="grid gap-4" onSubmit={save}>
            <FormField
              label={t("workspace.name")}
              value={name}
              maxLength={100}
              required
              onChange={(e) => setName(e.target.value)}
              error={error?.field === "name" ? error.message : undefined}
            />
            <div className="grid gap-1.5">
              <Label htmlFor={descId}>{t("workspace.description")}</Label>
              <Textarea
                id={descId}
                rows={3}
                maxLength={1000}
                dir="auto"
                placeholder={t("workspace.descriptionPlaceholder")}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
            <Button type="submit" className="h-10" disabled={busy || name.trim() === ""}>
              {t("workspace.save")}
            </Button>
          </form>
        )}
        {permissions.edit_workspace && !workspace.archived && (
          <>
            <Separator />
            <WorkspaceAppearance workspace={workspace} />
          </>
        )}
        {error && !error.field && (
          <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error.message}
          </p>
        )}
        {permissions.export_workspace && (
          <>
            <Separator />
            <WorkspaceExport workspaceId={workspace.id} />
          </>
        )}
        {/* For the same people: owners and admins. */}
        {permissions.export_workspace && (
          <>
            <Separator />
            <Retention workspaceId={workspace.id} />
            <ImportedFrom workspaceId={workspace.id} />
          </>
        )}
        {permissions.archive_workspace && (
          <>
            <Separator />
            <div className="grid gap-2">
              <p className="text-xs text-muted-foreground">{t("workspace.archiveHint")}</p>
              {workspace.archived ? (
                <Button variant="outline" className="justify-self-start" disabled={busy} onClick={() => void setArchived(false)}>
                  <ArchiveRestoreIcon aria-hidden="true" />
                  {t("workspace.restore")}
                </Button>
              ) : (
                <Button variant="outline" className="justify-self-start" disabled={busy} onClick={() => void setArchived(true)}>
                  <ArchiveIcon aria-hidden="true" />
                  {t("workspace.archive")}
                </Button>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
