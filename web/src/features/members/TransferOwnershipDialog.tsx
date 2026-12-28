// Ownership transfer (FR-WS-03) with safeguards: owner only, an existing member
// as the new owner, and the workspace name typed exactly. The former owner
// becomes an admin; the server promotes before it demotes, so the workspace is
// never without an owner.
import "@/lib/i18n-extra";
import { useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { CrownIcon, Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { FormField } from "@/components/FormField";
import { api, type MembersData } from "@/lib/api";
import { keys } from "@/app/queries";
import { errorMessage } from "@/app/errors";

export default function TransferOwnershipDialog({
  workspaceId,
  data,
  onClose,
}: {
  workspaceId: string;
  data: MembersData;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const others = data.members.filter((m) => m.user_id !== data.me);
  const [to, setTo] = useState("");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const selectId = useId();
  const name = data.workspace.name;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!to) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.transferOwnership(workspaceId, to, typed);
      const target = others.find((m) => m.user_id === to);
      toast.success(t("members.transferred", { name: target?.display_name ?? "" }));
      void qc.invalidateQueries({ queryKey: keys.members(workspaceId) });
      void qc.invalidateQueries({ queryKey: keys.workspaces });
      void qc.invalidateQueries({ queryKey: keys.boardsAll(workspaceId) });
      onClose();
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid="transfer-dialog">
        <DialogHeader>
          <DialogTitle>{t("members.transfer")}</DialogTitle>
          <DialogDescription>{t("members.transferIntro")}</DialogDescription>
        </DialogHeader>
        {others.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("members.noOtherMembers")}</p>
        ) : (
          <form className="grid gap-4" onSubmit={submit}>
            <div className="grid gap-1.5">
              <Label htmlFor={selectId}>{t("members.transferTo")}</Label>
              <SelectField
                id={selectId}
                value={to}
                className="data-[size=default]:h-10"
                options={[
                  { value: "", label: t("members.transferChoose") },
                  ...others.map((m) => ({ value: m.user_id, label: `${m.display_name} · ${m.email}` })),
                ]}
                onValueChange={setTo}
                data-testid="transfer-to"
              />
            </div>
            <FormField
              label={t("members.transferConfirmLabel")}
              value={typed}
              autoComplete="off"
              placeholder={name}
              onChange={(e) => setTyped(e.target.value)}
              error={error}
              data-testid="transfer-confirm"
            />
            <Button type="submit" className="h-10" disabled={busy || !to || typed.trim() !== name.trim()} data-testid="transfer-submit">
              {busy ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : <CrownIcon aria-hidden="true" />}
              {t("members.transferConfirm")}
            </Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
