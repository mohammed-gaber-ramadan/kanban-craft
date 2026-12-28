// Board access (FR-BRD-02): visibility (workspace or private) and board members
// with their board roles. Everyone who can see the board sees who has access;
// board admins and workspace owners/admins change it. Workspace viewers can
// only be board viewers (they are read-only everywhere).
import { HelpLink } from "@/features/help/HelpLink";
import "@/lib/i18n-extra";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { GlobeIcon, LinkIcon, Loader2Icon, LockIcon, LogOutIcon, UserMinusIcon, UserPlusIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { api, type BoardDetail, type BoardMember, type BoardRole, type Visibility } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { boardAddress } from "@/lib/links";
import { boardRolesFor, isManager } from "@/lib/roles";
import { navigate } from "@/lib/router";
import { keys, useBoardMembers, useMe } from "@/app/queries";
import { errorMessage } from "@/app/errors";
import { Avatar } from "@/components/Avatar";
import { cn } from "@/lib/utils";

interface Props {
  workspaceId: string;
  board: BoardDetail;
  onClose: () => void;
}

export default function BoardAccessSheet({ workspaceId, board, onClose }: Props) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const me = useMe().data;
  const query = useBoardMembers(workspaceId, board.id);
  const data = query.data;
  const manage = !!data?.board.can_manage;
  const rtl = document.documentElement.dir === "rtl";
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: keys.boardMembers(workspaceId, board.id) });
    void qc.invalidateQueries({ queryKey: keys.board(workspaceId, board.id) });
    void qc.invalidateQueries({ queryKey: keys.boardsAll(workspaceId) });
  };

  async function run(key: string, action: () => Promise<unknown>, success: string) {
    setBusy(key);
    try {
      await action();
      toast.success(success);
    } catch (err) {
      toast.error(errorMessage(t, err));
    } finally {
      setBusy(null);
      refresh();
    }
  }

  async function setVisibility(v: Visibility) {
    const current = data?.board;
    if (!current || (current.visibility ?? "workspace") === v) return;
    await run("visibility", () => api.updateBoard(workspaceId, board.id, { visibility: v, expected_version: current.version }), t("access.visibilitySaved"));
  }

  async function leave(m: BoardMember) {
    setBusy(m.user_id);
    try {
      await api.removeBoardMember(workspaceId, board.id, m.user_id);
      toast.success(t("access.left"));
      onClose();
      refresh();
      // A private board disappears for someone who leaves it.
      if ((data?.board.visibility ?? "workspace") === "private" && !isManager(data?.role ?? "viewer")) navigate(`/w/${workspaceId}`, { replace: true });
    } catch (err) {
      toast.error(errorMessage(t, err));
      setBusy(null);
    }
  }

  async function copyLink() {
    if (await copyText(boardAddress(workspaceId, board.id))) toast.success(t("v3.links.boardCopied", { defaultValue: "Link to this board copied." }));
    else toast.error(t("v3.links.copyFailed", { defaultValue: "The browser didn't allow copying. Copy the address from the address bar instead." }));
  }

  const visibility = data?.board.visibility ?? board.visibility ?? "workspace";
  const memberIds = new Set(data?.members.map((m) => m.user_id));
  const candidates = (data?.candidates ?? []).filter((c) => !memberIds.has(c.user_id));
  const recovery = manage && data && isManager(data.role) && !data.board.board_role;

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side={rtl ? "left" : "right"}
        className="w-full gap-0 data-[side=left]:w-full data-[side=right]:w-full sm:max-w-md data-[side=left]:sm:max-w-md data-[side=right]:sm:max-w-md"
        data-testid="board-access"
      >
        <SheetHeader className="border-b pe-12">
          <SheetTitle>{t("access.title")}</SheetTitle>
          <SheetDescription dir="auto">{t("access.intro", { board: board.title })}</SheetDescription>
          <HelpLink to="private-boards" about={t("access.title")} className="-ms-2.5 w-fit" />
        </SheetHeader>
        <div className="grid min-h-0 flex-1 content-start gap-6 overflow-y-auto p-4">
          {!data && !query.error && (
            <div className="grid gap-2">
              <Skeleton className="h-16" />
              <Skeleton className="h-12" />
              <Skeleton className="h-12" />
            </div>
          )}
          {query.error && !data && (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage(t, query.error)}
            </p>
          )}
          {data && (
            <>
              <div className="grid justify-items-start gap-1.5">
                <Button variant="outline" className="pointer-coarse:h-11" onClick={() => void copyLink()} data-testid="copy-board-link">
                  <LinkIcon aria-hidden="true" />
                  {t("v3.links.copyBoard", { defaultValue: "Copy board link" })}
                </Button>
                <p className="text-xs text-muted-foreground">{t("v3.links.boardHint", { defaultValue: "The link opens the board only for people who may see it, after they sign in." })}</p>
              </div>
              <section aria-labelledby="visibility-heading" className="grid gap-2">
                <h3 id="visibility-heading" className="text-sm font-medium">
                  {t("access.visibility")}
                </h3>
                <div role="radiogroup" aria-labelledby="visibility-heading" className="grid gap-2">
                  {(["workspace", "private"] as const).map((v) => {
                    const checked = visibility === v;
                    const Icon = v === "private" ? LockIcon : GlobeIcon;
                    return (
                      <button
                        key={v}
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        disabled={!manage || busy === "visibility"}
                        onClick={() => void setVisibility(v)}
                        data-testid={`visibility-${v}`}
                        className={cn(
                          "flex items-start gap-3 rounded-lg border p-3 text-start transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default",
                          checked ? "border-primary bg-primary/8" : "hover:bg-muted/60 disabled:hover:bg-transparent",
                          !manage && !checked && "opacity-60",
                        )}
                      >
                        <Icon className={cn("mt-0.5 size-4 shrink-0", checked ? "text-primary" : "text-muted-foreground")} aria-hidden="true" />
                        <span className="grid gap-0.5">
                          <span className="text-sm font-medium">{t(`access.${v}`)}</span>
                          <span className="text-xs text-muted-foreground">{t(`access.${v}Hint`)}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
                {!manage && <p className="text-xs text-muted-foreground">{t("access.readOnly")}</p>}
                {recovery && <p className="text-xs text-muted-foreground">{t("access.recovery", { role: t(`workspace.role_${data.role}`) })}</p>}
              </section>

              <section aria-labelledby="board-members-heading" className="grid gap-2">
                <h3 id="board-members-heading" className="text-sm font-medium">
                  {t("access.members")}
                </h3>
                {data.members.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("access.noMembers")}</p>
                ) : (
                  <ul className="divide-y overflow-hidden rounded-lg border" data-testid="board-member-list">
                    {data.members.map((m) => (
                      <MemberRow
                        key={m.user_id}
                        member={m}
                        self={m.user_id === me?.id}
                        manage={manage}
                        busy={busy === m.user_id}
                        onRole={(role) =>
                          void run(
                            m.user_id,
                            () => api.setBoardMember(workspaceId, board.id, m.user_id, role),
                            t("access.updated", { name: m.display_name, role: t(`access.role.${role}`) }),
                          )
                        }
                        onRemove={() =>
                          m.user_id === me?.id
                            ? void leave(m)
                            : void run(m.user_id, () => api.removeBoardMember(workspaceId, board.id, m.user_id), t("access.removed", { name: m.display_name }))
                        }
                      />
                    ))}
                  </ul>
                )}
              </section>

              {manage && (
                <AddMember
                  candidates={candidates}
                  busy={busy === "add"}
                  onAdd={(userId, role) => {
                    const who = candidates.find((c) => c.user_id === userId);
                    void run("add", () => api.setBoardMember(workspaceId, board.id, userId, role), t("access.added", { name: who?.display_name ?? "" }));
                  }}
                />
              )}

              <dl className="grid gap-1.5 rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
                {(["admin", "editor", "viewer"] as const).map((r) => (
                  <div key={r} className="flex gap-1.5">
                    <dt className="font-medium text-foreground">{t(`access.role.${r}`)}:</dt>
                    <dd>{t(`access.roleHelp.${r}`)}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function MemberRow({
  member: m,
  self,
  manage,
  busy,
  onRole,
  onRemove,
}: {
  member: BoardMember;
  self: boolean;
  manage: boolean;
  busy: boolean;
  onRole: (role: BoardRole) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const roles = boardRolesFor(m.workspace_role);
  return (
    <li className="flex flex-wrap items-center gap-2.5 p-2.5" data-testid="board-member-row" data-email={m.email}>
      <Avatar name={m.display_name} avatar={m.avatar} className="size-8" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium" dir="auto">
          {m.display_name}
        </p>
        <p className="truncate text-xs text-muted-foreground" dir="ltr">
          {m.email}
        </p>
        {m.workspace_role === "viewer" && <p className="text-xs text-muted-foreground">{t("access.workspaceViewerNote")}</p>}
      </div>
      {manage && roles.length > 1 ? (
        <div className="w-32">
          <Label htmlFor={id} className="sr-only">
            {t("access.roleFor", { name: m.display_name })}
          </Label>
          <SelectField
            id={id}
            size="sm"
            value={m.role}
            disabled={busy}
            options={roles.map((r) => ({ value: r, label: t(`access.role.${r}`) }))}
            onValueChange={(v) => onRole(v as BoardRole)}
          />
        </div>
      ) : (
        <Badge variant="secondary">{t(`access.role.${m.role}`)}</Badge>
      )}
      {(manage || self) && (
        <Button
          variant="ghost"
          size="icon"
          className="text-muted-foreground hover:text-destructive"
          aria-label={self ? t("access.leave") : t("access.remove", { name: m.display_name })}
          disabled={busy}
          onClick={onRemove}
          data-testid={self ? "leave-board" : "remove-board-member"}
        >
          {busy ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : self ? <LogOutIcon aria-hidden="true" /> : <UserMinusIcon aria-hidden="true" />}
        </Button>
      )}
    </li>
  );
}

function AddMember({
  candidates,
  busy,
  onAdd,
}: {
  candidates: { user_id: string; display_name: string; email: string; role: string }[];
  busy: boolean;
  onAdd: (userId: string, role: BoardRole) => void;
}) {
  const { t } = useTranslation();
  const [userId, setUserId] = useState("");
  const [role, setRole] = useState<BoardRole>("editor");
  const personId = useId();
  const roleId = useId();
  const person = candidates.find((c) => c.user_id === userId);
  const roles = boardRolesFor((person?.role ?? "member") as "member");
  const chosenRole = roles.includes(role) ? role : roles[0]!;

  return (
    <section aria-labelledby="add-member-heading" className="grid gap-3 rounded-lg border bg-muted/30 p-3">
      <h3 id="add-member-heading" className="flex items-center gap-2 text-sm font-medium">
        <UserPlusIcon className="size-4 text-muted-foreground" aria-hidden="true" />
        {t("access.add")}
      </h3>
      {candidates.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("access.everyoneAdded")}</p>
      ) : (
        <form
          className="grid gap-3 sm:grid-cols-[1fr_8rem]"
          onSubmit={(e) => {
            e.preventDefault();
            if (!userId) return;
            onAdd(userId, chosenRole);
            setUserId("");
          }}
          data-testid="add-board-member"
        >
          <div className="grid gap-1.5">
            <Label htmlFor={personId}>{t("access.addPerson")}</Label>
            <SelectField
              id={personId}
              value={userId}
              options={[{ value: "", label: t("access.choose") }, ...candidates.map((c) => ({ value: c.user_id, label: `${c.display_name} · ${c.email}` }))]}
              onValueChange={setUserId}
              data-testid="add-member-person"
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={roleId}>{t("access.addRole")}</Label>
            <SelectField
              id={roleId}
              value={chosenRole}
              options={roles.map((r) => ({ value: r, label: t(`access.role.${r}`) }))}
              onValueChange={(v) => setRole(v as BoardRole)}
            />
          </div>
          <Button type="submit" size="sm" className="justify-self-start sm:col-span-2" disabled={!userId || busy} data-testid="add-member-submit">
            {busy ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : <UserPlusIcon aria-hidden="true" />}
            {t("access.addButton")}
          </Button>
        </form>
      )}
    </section>
  );
}
