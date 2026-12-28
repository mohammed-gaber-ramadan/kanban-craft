// Workspace members (FR-WS-02/03): roles, removal, leaving, ownership transfer
// and shareable invitation links (single use, expiring, revocable; no email
// service needed). Controls follow the approved matrix (lib/roles.ts mirrors
// tc-core); the server re-checks every request.
import { HelpLink } from "@/features/help/HelpLink";
import "@/lib/i18n-extra";
import { lazy, Suspense, useEffect, useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import {
  ChevronLeftIcon,
  CopyIcon,
  CrownIcon,
  LinkIcon,
  Loader2Icon,
  LogOutIcon,
  MailIcon,
  UserMinusIcon,
  UsersIcon,
  XCircleIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Avatar } from "@/components/Avatar";
import { FormField } from "@/components/FormField";
import { api, ApiError, type Invitation, type Member, type MembersData, type Role } from "@/lib/api";
import { Link, Navigate, useNavigate, useParams } from "@/lib/router";
import { ASSIGNABLE_ROLES, canChangeRole, canRemoveMember, INVITATION_DAYS, invitationLink } from "@/lib/roles";
import { formatDate } from "@/lib/i18n";
import { copyText } from "@/lib/clipboard";
import { keys, useMembers } from "@/app/queries";
import { errorMessage } from "@/app/errors";
import { cn } from "@/lib/utils";

const TransferOwnershipDialog = lazy(() => import("./TransferOwnershipDialog"));

export function MembersPage() {
  const { t } = useTranslation();
  const { workspaceId = "" } = useParams();
  const query = useMembers(workspaceId);
  const [tab, setTab] = useState<"members" | "invitations">("members");
  const [transferOpen, setTransferOpen] = useState(false);
  const data = query.data;

  useEffect(() => {
    if (data) document.title = t("page.members", { workspace: data.workspace.name });
  }, [data, t]);

  if (query.error instanceof ApiError && query.error.status === 404) return <Navigate to="/" replace />;

  const manage = !!data?.permissions.manage_members;
  const pending = data?.invitations.filter((i) => i.status === "pending").length ?? 0;

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link
            to={`/w/${workspaceId}`}
            className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "-ms-2 mb-1 h-9 gap-1 text-muted-foreground")}
          >
            <ChevronLeftIcon className="rtl:rotate-180" aria-hidden="true" />
            {t("members.back")}
          </Link>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <UsersIcon className="size-6 text-muted-foreground" aria-hidden="true" />
            {t("members.title")}
          </h1>
          {data && (
            <p className="mt-1 text-sm text-muted-foreground" dir="auto">
              {t("members.intro", { workspace: data.workspace.name })}
            </p>
          )}
          <HelpLink to="members-and-roles" about={t("members.title")} className="-ms-2.5 w-fit" />
        </div>
        {data?.permissions.transfer_ownership && (
          <Button variant="outline" className="h-10" onClick={() => setTransferOpen(true)} data-testid="open-transfer">
            <CrownIcon aria-hidden="true" />
            {t("members.transfer")}
          </Button>
        )}
      </div>

      {data?.workspace.archived && (
        <p role="status" className="rounded-xl border border-amber/40 bg-amber/10 px-4 py-3 text-sm">
          {t("members.archivedReadOnly")}
        </p>
      )}

      {query.error && !data && (
        <p role="alert" className="text-sm text-destructive">
          {t("members.loadFailed")} {errorMessage(t, query.error)}
        </p>
      )}
      {!data && !query.error && (
        <div className="grid gap-3">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-16" />
          <Skeleton className="h-16" />
        </div>
      )}

      {data && (
        <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)} className="gap-4">
          {manage && (
            <TabsList className="h-10 w-full sm:w-auto">
              <TabsTrigger value="members" data-testid="tab-members">
                {t("members.tabMembers")}
                <Badge variant="secondary" className="ms-1">
                  {data.members.length}
                </Badge>
              </TabsTrigger>
              <TabsTrigger value="invitations" data-testid="tab-invitations">
                {t("members.tabInvitations")}
                <Badge variant="secondary" className="ms-1">
                  {pending}
                </Badge>
              </TabsTrigger>
            </TabsList>
          )}
          <TabsContent value="members" className="grid gap-4">
            {!manage && <p className="text-sm text-muted-foreground">{t("members.readOnly")}</p>}
            <MemberList data={data} workspaceId={workspaceId} />
          </TabsContent>
          {manage && (
            <TabsContent value="invitations" className="grid gap-6">
              <InviteForm workspaceId={workspaceId} />
              <InvitationList workspaceId={workspaceId} invitations={data.invitations} />
            </TabsContent>
          )}
        </Tabs>
      )}

      <Suspense fallback={null}>
        {transferOpen && data && (
          <TransferOwnershipDialog workspaceId={workspaceId} data={data} onClose={() => setTransferOpen(false)} />
        )}
      </Suspense>
    </div>
  );
}

function MemberList({ data, workspaceId }: { data: MembersData; workspaceId: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Member | null>(null);
  const writable = !data.workspace.archived;
  const roleOptions = (current: Role) =>
    (current === "owner" ? (["owner", ...ASSIGNABLE_ROLES] as Role[]) : ASSIGNABLE_ROLES).map((r) => ({
      value: r,
      label: t(`workspace.role_${r}`),
    }));

  async function changeRole(m: Member, role: Role) {
    if (role === m.role) return;
    setBusy(m.user_id);
    try {
      await api.changeRole(workspaceId, m.user_id, role);
      toast.success(t("members.roleChanged", { name: m.display_name, role: t(`workspace.role_${role}`) }));
      void qc.invalidateQueries({ queryKey: keys.members(workspaceId) });
      void qc.invalidateQueries({ queryKey: keys.workspaces });
      if (m.user_id === data.me) void qc.invalidateQueries({ queryKey: keys.boardsAll(workspaceId) });
    } catch (err) {
      toast.error(errorMessage(t, err));
      void qc.invalidateQueries({ queryKey: keys.members(workspaceId) });
    } finally {
      setBusy(null);
    }
  }

  async function remove(m: Member) {
    const self = m.user_id === data.me;
    try {
      await api.removeMember(workspaceId, m.user_id);
      setRemoving(null);
      if (self) {
        toast.success(t("members.left"));
        void qc.invalidateQueries({ queryKey: keys.workspaces });
        qc.removeQueries({ queryKey: keys.members(workspaceId) });
        qc.removeQueries({ queryKey: keys.boardsAll(workspaceId) });
        navigate("/", { replace: true });
        return;
      }
      toast.success(t("members.removed", { name: m.display_name }));
      void qc.invalidateQueries({ queryKey: keys.members(workspaceId) });
    } catch (err) {
      toast.error(errorMessage(t, err));
    }
  }

  return (
    <>
      <ul className="divide-y overflow-hidden rounded-xl border bg-card" data-testid="member-list">
        {data.members.map((m) => {
          const self = m.user_id === data.me;
          const editable = writable && m.role !== "owner" && ASSIGNABLE_ROLES.some((r) => r !== m.role && canChangeRole(data.role, m.role, r));
          const ownerDemotable = writable && m.role === "owner" && data.role === "owner" && data.members.filter((x) => x.role === "owner").length > 1;
          const soleOwner = m.role === "owner" && data.members.filter((x) => x.role === "owner").length <= 1;
          // The only owner can't leave or be removed: ownership is transferred first.
          const removable = writable && !soleOwner && canRemoveMember(data.role, m.role, self);
          return (
            <li key={m.user_id} className="flex flex-wrap items-center gap-3 p-3 sm:flex-nowrap" data-testid="member-row" data-email={m.email}>
              <Avatar name={m.display_name} avatar={m.avatar} />
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 truncate font-medium" dir="auto">
                  {m.display_name}
                  {self && <Badge variant="outline">{t("members.you")}</Badge>}
                </p>
                <p className="truncate text-xs text-muted-foreground" dir="ltr">
                  {m.email}
                </p>
                <p className="text-xs text-muted-foreground">{t("members.joined", { date: formatDate(m.joined_at) })}</p>
              </div>
              <div className="flex w-full items-center gap-2 sm:w-auto">
                {editable || ownerDemotable ? (
                  <RoleSelect
                    label={t("members.roleFor", { name: m.display_name })}
                    value={m.role}
                    options={roleOptions(m.role)}
                    disabled={busy === m.user_id}
                    onChange={(r) => void changeRole(m, r as Role)}
                  />
                ) : (
                  <Badge variant={m.role === "owner" ? "default" : "secondary"} className="h-7 px-2.5" title={t(`members.roleHelp.${m.role}`)}>
                    {m.role === "owner" && <CrownIcon aria-hidden="true" />}
                    {t(`workspace.role_${m.role}`)}
                  </Badge>
                )}
                {removable && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-9 text-muted-foreground hover:text-destructive"
                    aria-label={self ? t("members.leave") : t("members.removeFor", { name: m.display_name })}
                    onClick={() => setRemoving(m)}
                    data-testid={self ? "leave-workspace" : "remove-member"}
                  >
                    {self ? <LogOutIcon aria-hidden="true" /> : <UserMinusIcon aria-hidden="true" />}
                    <span className="hidden sm:inline">{self ? t("members.leave") : t("members.remove")}</span>
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <dl className="grid gap-2 rounded-xl border border-dashed p-4 text-xs text-muted-foreground sm:grid-cols-2">
        {(["owner", "admin", "member", "viewer"] as const).map((r) => (
          <div key={r}>
            <dt className="font-medium text-foreground">{t(`workspace.role_${r}`)}</dt>
            <dd>{t(`members.roleHelp.${r}`)}</dd>
          </div>
        ))}
      </dl>
      {removing && (
        <ConfirmRemove
          member={removing}
          self={removing.user_id === data.me}
          workspace={data.workspace.name}
          onCancel={() => setRemoving(null)}
          onConfirm={() => remove(removing)}
        />
      )}
    </>
  );
}

function RoleSelect({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  disabled?: boolean;
  onChange: (v: string) => void;
}) {
  const id = useId();
  return (
    <div className="min-w-36 flex-1 sm:flex-none">
      <Label htmlFor={id} className="sr-only">
        {label}
      </Label>
      <SelectField id={id} value={value} options={options} onValueChange={onChange} disabled={disabled} data-testid="role-select" />
    </div>
  );
}

function ConfirmRemove({
  member,
  self,
  workspace,
  onCancel,
  onConfirm,
}: {
  member: Member;
  self: boolean;
  workspace: string;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent data-testid="confirm-remove">
        <DialogHeader>
          <DialogTitle>{self ? t("members.leaveTitle", { workspace }) : t("members.removeTitle", { name: member.display_name })}</DialogTitle>
          <DialogDescription>{self ? t("members.leaveBody") : t("members.removeBody", { name: member.display_name })}</DialogDescription>
        </DialogHeader>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onCancel} disabled={busy}>
            {t("board.cancel")}
          </Button>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
              } finally {
                setBusy(false);
              }
            }}
            data-testid="confirm-remove-button"
          >
            {busy && <Loader2Icon className="animate-spin" aria-hidden="true" />}
            {self ? t("members.confirmLeave") : t("members.confirmRemove")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function InviteForm({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<(typeof ASSIGNABLE_ROLES)[number]>("member");
  const [days, setDays] = useState("7");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [link, setLink] = useState<string | null>(null);
  const roleId = useId();
  const daysId = useId();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const r = await api.invite(workspaceId, { role, email: email.trim() || undefined, expires_in_days: Number(days) });
      setLink(invitationLink(r.token));
      setEmail("");
      void qc.invalidateQueries({ queryKey: keys.members(workspaceId) });
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="invite-heading" className="grid gap-4 rounded-xl border bg-card p-4 sm:p-5">
      <div>
        <h2 id="invite-heading" className="flex items-center gap-2 font-semibold">
          <LinkIcon className="size-4 text-muted-foreground" aria-hidden="true" />
          {t("members.invite")}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">{t("members.inviteIntro")}</p>
      </div>
      <form className="grid gap-4 sm:grid-cols-[1fr_10rem_9rem] sm:items-start" onSubmit={submit} data-testid="invite-form">
        <FormField
          label={t("members.inviteEmail")}
          type="email"
          inputMode="email"
          dir="ltr"
          autoComplete="off"
          value={email}
          maxLength={254}
          onChange={(e) => setEmail(e.target.value)}
          hint={t("members.inviteEmailHint")}
          error={error}
        />
        <div className="grid gap-1.5">
          <Label htmlFor={roleId}>{t("members.inviteRole")}</Label>
          <SelectField
            id={roleId}
            value={role}
            className="data-[size=default]:h-10"
            options={ASSIGNABLE_ROLES.map((r) => ({ value: r, label: t(`workspace.role_${r}`) }))}
            onValueChange={(v) => setRole(v as typeof role)}
            data-testid="invite-role"
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={daysId}>{t("members.inviteExpiry")}</Label>
          <SelectField
            id={daysId}
            value={days}
            className="data-[size=default]:h-10"
            options={INVITATION_DAYS.map((d) => ({ value: String(d), label: t("members.days", { count: d }) }))}
            onValueChange={setDays}
          />
        </div>
        <Button type="submit" className="h-10 sm:col-span-3 sm:justify-self-start" disabled={busy} data-testid="create-invite">
          {busy ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : <LinkIcon aria-hidden="true" />}
          {t("members.createLink")}
        </Button>
      </form>
      {link && <LinkDialog link={link} onClose={() => setLink(null)} />}
    </section>
  );
}

function LinkDialog({ link, onClose }: { link: string; onClose: () => void }) {
  const { t } = useTranslation();
  const id = useId();
  async function copy() {
    if (await copyText(link)) toast.success(t("members.copied"));
    else toast.error(t("members.copyFailed"));
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid="invite-link-dialog">
        <DialogHeader>
          <DialogTitle>{t("members.linkReady")}</DialogTitle>
          <DialogDescription>{t("members.linkOnce")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor={id}>{t("members.linkLabel")}</Label>
          <Input id={id} readOnly value={link} dir="ltr" className="h-10 font-mono text-xs" onFocus={(e) => e.currentTarget.select()} data-testid="invite-link" />
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t("members.done")}
          </Button>
          <Button onClick={() => void copy()} data-testid="copy-invite">
            <CopyIcon aria-hidden="true" />
            {t("members.copy")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

const STATUS_STYLE: Record<Invitation["status"], string> = {
  pending: "bg-primary/12 text-primary",
  accepted: "bg-moss/15 text-emerald-900 dark:text-emerald-200",
  revoked: "bg-muted text-muted-foreground",
  expired: "bg-amber/15 text-amber",
};

function InvitationList({ workspaceId, invitations }: { workspaceId: string; invitations: Invitation[] }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);

  async function revoke(i: Invitation) {
    setBusy(i.id);
    try {
      await api.revokeInvitation(workspaceId, i.id);
      toast.success(t("members.revoked"));
    } catch (err) {
      toast.error(errorMessage(t, err));
    } finally {
      setBusy(null);
      void qc.invalidateQueries({ queryKey: keys.members(workspaceId) });
    }
  }

  if (invitations.length === 0) {
    return (
      <div className="grid place-items-center gap-1 rounded-xl border border-dashed p-8 text-center" data-testid="no-invitations">
        <MailIcon className="size-6 text-muted-foreground" aria-hidden="true" />
        <p className="font-medium">{t("members.noInvitations")}</p>
        <p className="text-sm text-muted-foreground">{t("members.noInvitationsHint")}</p>
      </div>
    );
  }

  return (
    <ul className="divide-y overflow-hidden rounded-xl border bg-card" data-testid="invitation-list">
      {invitations.map((i) => {
        const who = i.email ?? t("members.anyone");
        return (
          <li key={i.id} className="flex flex-wrap items-center gap-3 p-3" data-testid="invitation-row" data-status={i.status}>
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium" dir={i.email ? "ltr" : "auto"}>
                {who}
              </p>
              <p className="text-xs text-muted-foreground">
                {t(`workspace.role_${i.role}`)} · {t("members.invitedBy", { name: i.invited_by_name })} ·{" "}
                {i.status === "accepted" && i.accepted_by_name
                  ? t("members.acceptedBy", { name: i.accepted_by_name })
                  : i.status === "expired"
                    ? t("members.expired", { date: formatDate(i.expires_at) })
                    : t("members.expires", { date: formatDate(i.expires_at) })}
              </p>
            </div>
            <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium", STATUS_STYLE[i.status])}>{t(`members.status.${i.status}`)}</span>
            {i.status === "pending" && (
              <Button
                variant="ghost"
                size="sm"
                className="h-9 text-muted-foreground hover:text-destructive"
                disabled={busy === i.id}
                aria-label={t("members.revokeFor", { who })}
                onClick={() => void revoke(i)}
                data-testid="revoke-invite"
              >
                <XCircleIcon aria-hidden="true" />
                {t("members.revoke")}
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export default MembersPage;
