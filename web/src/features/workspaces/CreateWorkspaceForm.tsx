import "@/lib/i18n-extra";
import { lazy, Suspense, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/FormField";
import { api, type Workspace } from "@/lib/api";
import { keys } from "@/app/queries";
import { errorMessage } from "@/app/errors";

const ImportWorkspaceDialog = lazy(() => import("@/features/import/ImportWorkspace"));

/** `onImport`: the window that holds the form shows the import itself. */
export function CreateWorkspaceForm({ onDone, onImport }: { onDone?: () => void; onImport?: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string>();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const ws = await api.createWorkspace(name);
      qc.setQueryData<Workspace[]>(keys.workspaces, (old) => [...(old ?? []), ws]);
      setName("");
      onDone?.();
      navigate(`/w/${ws.id}`);
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="grid gap-4" onSubmit={submit}>
      <FormField
        label={t("workspace.name")}
        placeholder={t("workspace.namePlaceholder")}
        value={name}
        maxLength={100}
        required
        autoFocus
        onChange={(e) => setName(e.target.value)}
        error={error}
      />
      <Button type="submit" className="h-10" disabled={busy || name.trim() === ""}>
        {t("workspace.create")}
      </Button>
      <Button type="button" variant="ghost" className="h-10 text-muted-foreground" onClick={onImport ?? (() => setImporting(true))} data-testid="import-workspace">
        {t("workspace.import")}
      </Button>
      {importing && (
        <Suspense fallback={null}>
          <ImportWorkspaceDialog onClose={() => setImporting(false)} onDone={onDone} />
        </Suspense>
      )}
    </form>
  );
}
