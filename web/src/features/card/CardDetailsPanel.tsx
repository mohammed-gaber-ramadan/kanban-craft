// Card details (FR-CRD-02…12): a side panel on desktop and tablet, full screen
// on phones; loaded the first time a card is opened.
//
// Layout: title (with a "complete" toggle) and the "Add to card" bar (Members,
// Labels, Dates, Checklist, Attachment); then members, labels and dates, the
// rich-text description, checklists, attachments and the card actions (move,
// duplicate, archive); "Comments and activity" sits beside them on wide screens.
// Every change is saved at once, the board and this panel refresh, and other
// people see it live.
import "@/lib/i18n-extra";
import { useEffect, useId, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowRightLeftIcon,
  CheckIcon,
  CheckSquareIcon,
  ClockIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  PaperclipIcon,
  PencilIcon,
  PlusIcon,
  TagIcon,
  UserPlusIcon,
} from "lucide-react";
import { Avatar } from "@/components/Avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SelectField } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError, type Attachment, type BoardDetail, type CardData, type CardDates } from "@/lib/api";
import { pro } from "@/lib/api-productivity";
import { dueState } from "@/lib/dates";
import { Markdown } from "@/lib/markdown";
import { formatDateTime } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { PRIORITY_KEY, PRIORITY_LEVELS, PriorityIcon, priorityOf } from "@/lib/priority";
import { keys, useCard } from "@/app/queries";
import { errorMessage } from "@/app/errors";
import type { BoardActions } from "@/features/board/useBoardActions";
import CardMore from "@/features/v3/CardMore";
import { CardActivity } from "./CardActivity";
import { AttachmentPopover, ChecklistPopover, DatesPopover, LabelChip, LabelsPopover, MembersPopover, type PanelKind } from "./CardPopovers";
import { AttachmentsSection, ChecklistSection, isImage } from "./CardSections";
import { RichTextEditor, type EditorImage } from "./RichTextEditor";

interface Props {
  workspaceId: string;
  boardId: string;
  cardId: string;
  board: BoardDetail;
  canEdit: boolean;
  actions: BoardActions;
  onClose: () => void;
}

const MAX_UPLOAD_MB = 25;

const DUE_STYLE = {
  complete: "bg-moss/15 text-emerald-900 dark:text-emerald-200",
  overdue: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200",
  soon: "bg-amber/20",
  later: "bg-muted",
} as const;

export default function CardDetailsPanel({ workspaceId, boardId, cardId, board, canEdit, actions, onClose }: Props) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const query = useCard(workspaceId, boardId, cardId);
  const data = query.data;
  const card = data?.card;
  const extras = data?.extras;
  const rtl = document.documentElement.dir === "rtl";
  const lists = [...board.lists].sort((a, b) => (a.position < b.position ? -1 : 1));
  const editable = canEdit && (data?.can_edit ?? true) && !!card && !card.archived;
  const key = keys.card(workspaceId, boardId, cardId);

  const [panel, setPanel] = useState<PanelKind | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const [editingDesc, setEditingDesc] = useState(false);
  const [saving, setSaving] = useState(false);
  const [moveList, setMoveList] = useState("");
  const [movePos, setMovePos] = useState<"top" | "bottom">("bottom");
  const [dupTitle, setDupTitle] = useState("");
  const [dupList, setDupList] = useState("");
  const [dupTitleEdited, setDupTitleEdited] = useState(false);
  const ids = { title: useId(), move: useId(), pos: useId(), dupTitle: useId(), dupList: useId() };

  useEffect(() => {
    if (card) {
      setMoveList((v) => v || card.list_id);
      setDupList((v) => v || card.list_id);
    }
  }, [card]);
  useEffect(() => {
    if (card && !dupTitleEdited) setDupTitle(t("card.copyOf", { title: card.title }));
  }, [card?.title, dupTitleEdited, t]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: key });
    actions.refresh();
  };

  /** Runs one change; reports errors; refreshes card and board. */
  async function change(run: () => Promise<unknown>, success?: string): Promise<boolean> {
    try {
      await run();
      if (success) toast.success(success);
      return true;
    } catch (err) {
      toast.error(errorMessage(t, err));
      return false;
    } finally {
      refresh();
    }
  }

  /** Optimistic edit of the cached card details (rolled back by the refresh on error). */
  function patch(fn: (d: CardData) => CardData) {
    qc.setQueryData<CardData>(key, (old) => (old ? fn(old) : old));
  }

  async function saveFields(changes: { title?: string; description?: string }) {
    if (!card) return false;
    setSaving(true);
    try {
      const next = await api.updateCard(workspaceId, boardId, cardId, { ...changes, expected_version: card.version });
      patch((d) => ({ ...d, card: next }));
      actions.putCard({ id: next.id, list_id: next.list_id, title: next.title, position: next.position, version: next.version, has_description: next.description !== "" });
      toast.success(t("card.saved"));
      refresh();
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.code === "version_conflict") {
        await query.refetch();
        toast.error(t("card.conflict"));
      } else toast.error(errorMessage(t, err));
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function saveTitle(e?: FormEvent) {
    e?.preventDefault();
    if (titleDraft === null || !card) return;
    const title = titleDraft.trim();
    if (!title || title === card.title) return setTitleDraft(null);
    if (await saveFields({ title })) setTitleDraft(null);
  }

  const stopEscape = (e: KeyboardEvent, cancel: () => void) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      e.preventDefault();
      cancel();
    }
  };

  async function move(e: FormEvent) {
    e.preventDefault();
    try {
      const moved = await api.moveCard(workspaceId, boardId, cardId, { to_list_id: moveList, position: movePos });
      actions.putCard(moved);
      refresh();
      toast.success(t("card.moved", { list: lists.find((l) => l.id === moveList)?.title ?? "" }));
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) actions.refresh();
      toast.error(errorMessage(t, err));
    }
  }

  async function duplicate(e: FormEvent) {
    e.preventDefault();
    try {
      const copy = await api.duplicateCard(workspaceId, boardId, cardId, dupList, dupTitle.trim());
      actions.putCard(copy);
      toast.success(t("card.duplicated"));
    } catch (err) {
      toast.error(errorMessage(t, err));
    }
  }

  const fileUrl = (a: Attachment, download = false) => api.attachmentUrl(workspaceId, boardId, cardId, a.id, download);
  const images: EditorImage[] = (extras?.attachments ?? []).filter(isImage).map((a) => ({ name: a.name, src: fileUrl(a) }));

  async function upload(file: File): Promise<string | null> {
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
      toast.error(t("errors.file_too_large"));
      return null;
    }
    try {
      const r = await api.uploadAttachment(workspaceId, boardId, cardId, file);
      toast.success(t("attachments.uploaded", { name: file.name }));
      return r.id;
    } catch (err) {
      toast.error(errorMessage(t, err));
      return null;
    } finally {
      refresh();
    }
  }

  const setDates = (d: CardDates) => change(() => api.setDates(workspaceId, boardId, cardId, d), t("dates.saved"));

  const assigned = new Set(extras?.assignees.map((p) => p.id));
  const selectedLabels = new Set(extras?.labels.map((l) => l.id));
  const due = extras ? dueState(extras.dates.due_at, extras.dates.due_complete) : null;
  const people = extras?.people ?? board.people ?? [];

  const bar = (kind: PanelKind, icon: ReactNode, label: string) => (
    <Button variant="outline" size="sm" className="h-8" data-testid={`bar-${kind}`}>
      {icon}
      {label}
    </Button>
  );

  const ADD_ITEMS: { kind: PanelKind; icon: ReactNode; title: string; hint: string }[] = [
    { kind: "labels", icon: <TagIcon aria-hidden="true" />, title: t("cardx.labels"), hint: t("cardx.labelsHint") },
    { kind: "dates", icon: <ClockIcon aria-hidden="true" />, title: t("cardx.dates"), hint: t("cardx.datesHint") },
    { kind: "checklist", icon: <CheckSquareIcon aria-hidden="true" />, title: t("cardx.checklist"), hint: t("cardx.checklistHint") },
    { kind: "members", icon: <UserPlusIcon aria-hidden="true" />, title: t("cardx.members"), hint: t("cardx.membersHint") },
    { kind: "attachment", icon: <PaperclipIcon aria-hidden="true" />, title: t("cardx.attachment"), hint: t("cardx.attachmentHint") },
  ];
  const openPanel = (kind: PanelKind) => {
    setAddOpen(false);
    window.setTimeout(() => setPanel(kind), 0);
  };
  const shell = (kind: PanelKind) => ({ open: panel === kind, onOpenChange: (o: boolean) => setPanel(o ? kind : null) });

  return (
    <Sheet open onOpenChange={(open) => !open && panel === null && !addOpen && onClose()}>
      <SheetContent
        side={rtl ? "left" : "right"}
        className="w-full gap-0 overflow-y-auto p-0 data-[side=left]:w-full data-[side=right]:w-full sm:max-w-[min(62rem,100vw)] data-[side=left]:sm:max-w-[min(62rem,100vw)] data-[side=right]:sm:max-w-[min(62rem,100vw)]"
        data-testid="card-panel"
      >
        <SheetHeader className="gap-2 border-b px-5 pt-5 pb-4 pe-12">
          <SheetDescription className="text-xs">
            {card ? t("card.inList", { list: card.list_title, board: card.board_title }) : t("card.details")}
          </SheetDescription>
          {card && titleDraft === null && (
            <div className="flex items-start gap-2">
              {extras && (
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={extras.dates.due_complete}
                  aria-label={extras.dates.due_complete ? t("cardx.markIncomplete") : t("cardx.markComplete")}
                  title={extras.dates.due_complete ? t("cardx.markIncomplete") : t("cardx.markComplete")}
                  disabled={!editable}
                  className={cn(
                    "mt-1 grid size-5 shrink-0 place-items-center rounded-full border-2 outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
                    extras.dates.due_complete ? "border-moss bg-moss text-white" : "border-muted-foreground/50 hover:border-moss",
                  )}
                  onClick={() => void setDates({ ...extras.dates, due_complete: !extras.dates.due_complete })}
                  data-testid="card-complete"
                >
                  {extras.dates.due_complete && <CheckIcon className="size-3" aria-hidden="true" />}
                </button>
              )}
              <SheetTitle className={cn("min-w-0 flex-1 text-xl leading-snug font-semibold break-words", extras?.dates.due_complete && "text-muted-foreground")} dir="auto">
                {card.title}
              </SheetTitle>
              {editable && (
                <Button variant="ghost" size="icon-sm" aria-label={t("card.editTitle")} onClick={() => setTitleDraft(card.title)}>
                  <PencilIcon aria-hidden="true" />
                </Button>
              )}
              {extras && (
                <Button
                  variant={extras.watching ? "secondary" : "ghost"}
                  size="sm"
                  aria-pressed={extras.watching}
                  onClick={() =>
                    void change(
                      () => api.watchCard(workspaceId, boardId, cardId, !extras.watching),
                      extras.watching ? t("cardx.unwatched") : t("cardx.watched"),
                    )
                  }
                  data-testid="card-watch"
                >
                  {extras.watching ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
                  {extras.watching ? t("cardx.watching") : t("cardx.watch")}
                </Button>
              )}
            </div>
          )}
          {card && titleDraft !== null && (
            <form className="grid gap-2" onSubmit={saveTitle}>
              <SheetTitle className="sr-only">{card.title}</SheetTitle>
              <Label htmlFor={ids.title}>{t("card.title")}</Label>
              <Textarea
                id={ids.title}
                autoFocus
                rows={2}
                maxLength={512}
                dir="auto"
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void saveTitle();
                  }
                  stopEscape(e, () => setTitleDraft(null));
                }}
              />
              <div className="flex gap-2">
                <Button type="submit" size="sm" disabled={saving || titleDraft.trim() === ""}>
                  {t("card.save")}
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setTitleDraft(null)}>
                  {t("card.cancel")}
                </Button>
              </div>
            </form>
          )}
          {editable && extras && (
            <div className="flex flex-wrap gap-1.5" role="toolbar" aria-label={t("cardx.addToCard")} data-testid="card-bar">
              <Popover open={addOpen} onOpenChange={setAddOpen}>
                <PopoverTrigger
                  render={
                    <Button variant="secondary" size="sm" className="h-8" data-testid="bar-add">
                      <PlusIcon aria-hidden="true" />
                      {t("cardx.add")}
                    </Button>
                  }
                />
                <PopoverContent title={t("cardx.addToCard")} data-testid="add-menu">
                  <ul className="grid gap-1">
                    {ADD_ITEMS.map((it) => (
                      <li key={it.kind}>
                        <button
                          type="button"
                          className="flex w-full items-center gap-3 rounded-lg p-2 text-start outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={() => openPanel(it.kind)}
                          data-testid={`add-${it.kind}`}
                        >
                          <span className="grid size-9 shrink-0 place-items-center rounded-md border [&_svg]:size-4">{it.icon}</span>
                          <span className="min-w-0">
                            <span className="block text-sm font-medium">{it.title}</span>
                            <span className="block text-xs text-muted-foreground">{it.hint}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </PopoverContent>
              </Popover>
              <LabelsPopover
                {...shell("labels")}
                trigger={bar("labels", <TagIcon aria-hidden="true" />, t("cardx.labels"))}
                labels={extras.board_labels}
                selected={selectedLabels}
                onToggle={(l, on) => {
                  patch((d) => ({
                    ...d,
                    extras: { ...d.extras, labels: on ? [...d.extras.labels, l] : d.extras.labels.filter((x) => x.id !== l.id) },
                  }));
                  void change(() => api.setCardLabel(workspaceId, boardId, cardId, l.id, on));
                }}
                onSave={(id, name, color) =>
                  change(
                    () => (id ? api.updateLabel(workspaceId, boardId, id, name, color) : api.createLabel(workspaceId, boardId, name, color)),
                    id ? t("labels.saved") : t("labels.created"),
                  )
                }
                onDelete={(id) =>
                  window.confirm(t("labels.confirmDelete")) ? change(() => api.deleteLabel(workspaceId, boardId, id), t("labels.deleted")) : Promise.resolve(false)
                }
              />
              <DatesPopover
                key={`${extras.dates.start_at}-${extras.dates.due_at}-${extras.dates.reminder_minutes}`}
                {...shell("dates")}
                trigger={bar("dates", <ClockIcon aria-hidden="true" />, t("cardx.dates"))}
                dates={extras.dates}
                onSave={setDates}
              />
              <ChecklistPopover
                {...shell("checklist")}
                trigger={bar("checklist", <CheckSquareIcon aria-hidden="true" />, t("cardx.checklist"))}
                onAdd={(title) => change(() => api.addChecklist(workspaceId, boardId, cardId, title))}
              />
              <MembersPopover
                {...shell("members")}
                trigger={bar("members", <UserPlusIcon aria-hidden="true" />, t("cardx.members"))}
                people={people}
                assigned={assigned}
                onToggle={(p, on) => {
                  patch((d) => ({
                    ...d,
                    extras: { ...d.extras, assignees: on ? [...d.extras.assignees, p] : d.extras.assignees.filter((x) => x.id !== p.id) },
                  }));
                  void change(
                    () => api.assign(workspaceId, boardId, cardId, p.id, on),
                    on ? t("cardx.assigned", { name: p.display_name }) : t("cardx.unassigned", { name: p.display_name }),
                  );
                }}
              />
              <AttachmentPopover
                {...shell("attachment")}
                trigger={bar("attachment", <PaperclipIcon aria-hidden="true" />, t("cardx.attachment"))}
                maxMb={MAX_UPLOAD_MB}
                onUpload={async (f) => (await upload(f)) !== null}
                onLink={(url, name) => change(() => api.addLink(workspaceId, boardId, cardId, url, name), t("attachments.linkAdded"))}
              />
            </div>
          )}
          {!card && (
            <>
              <SheetTitle className="sr-only">{t("card.details")}</SheetTitle>
              {query.error ? (
                <p role="alert" className="text-sm text-destructive">
                  {t("card.notFound")}
                </p>
              ) : (
                <Skeleton className="h-6 w-3/4" />
              )}
            </>
          )}
        </SheetHeader>

        {card && extras && data && (
          <div className="grid grid-cols-1 gap-6 px-5 py-4 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)]">
            <div className="grid min-w-0 grid-cols-1 content-start gap-5">
              {card.archived && (
                <div className="flex items-center justify-between gap-3 rounded-lg bg-amber/10 px-3 py-2 text-sm">
                  <span>{t("card.isArchived")}</span>
                  {canEdit && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={async () => {
                        if (await actions.restoreCard(cardId)) refresh();
                      }}
                    >
                      <ArchiveRestoreIcon aria-hidden="true" />
                      {t("card.restore")}
                    </Button>
                  )}
                </div>
              )}

              <section className="flex flex-wrap items-center gap-2" aria-labelledby="priority-h" data-testid="card-priority">
                <h3 id="priority-h" className="text-xs font-medium text-muted-foreground">
                  {t("priority.label")}
                </h3>
                <PriorityIcon priority={card.priority ?? 0} className="size-4" />
                {editable ? (
                  <select
                    className="h-8 rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-labelledby="priority-h"
                    value={priorityOf(card.priority)}
                    onChange={(e) => {
                      const value = Number(e.target.value);
                      patch((d) => ({ ...d, card: { ...d.card, priority: value } }));
                      void change(() => pro.setPriority(workspaceId, boardId, cardId, value), t("table.prioritySet", { priority: t(`priority.${PRIORITY_KEY[priorityOf(value)]}`) }));
                    }}
                    data-testid="card-priority-select"
                  >
                    {PRIORITY_LEVELS.map((p) => (
                      <option key={p} value={p}>
                        {t(`priority.${PRIORITY_KEY[p]}`)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="text-sm">{t(`priority.${PRIORITY_KEY[priorityOf(card.priority)]}`)}</span>
                )}
              </section>
              {(extras.assignees.length > 0 || extras.labels.length > 0 || extras.dates.due_at || extras.dates.start_at) && (
                <div className="flex flex-wrap gap-x-6 gap-y-3">
                  {extras.assignees.length > 0 && (
                    <section className="grid gap-1.5" aria-labelledby="members-h">
                      <h3 id="members-h" className="text-xs font-medium text-muted-foreground">
                        {t("cardx.members")}
                      </h3>
                      <ul className="flex flex-wrap items-center gap-1" data-testid="card-assignees">
                        {extras.assignees.map((p) => (
                          <li key={p.id} title={p.display_name} data-email={p.email}>
                            <Avatar name={p.display_name} className="size-8" />
                            <span className="sr-only">{p.display_name}</span>
                          </li>
                        ))}
                        {editable && (
                          <li>
                            <Button variant="secondary" size="icon" className="rounded-full" aria-label={t("cardx.addMember")} onClick={() => setPanel("members")}>
                              <PlusIcon aria-hidden="true" />
                            </Button>
                          </li>
                        )}
                      </ul>
                    </section>
                  )}
                  {extras.labels.length > 0 && (
                    <section className="grid gap-1.5" aria-labelledby="labels-h">
                      <h3 id="labels-h" className="text-xs font-medium text-muted-foreground">
                        {t("cardx.labels")}
                      </h3>
                      <ul className="flex flex-wrap gap-1" data-testid="card-labels">
                        {extras.labels.map((l) => (
                          <li key={l.id}>
                            <LabelChip label={l} />
                          </li>
                        ))}
                        {editable && (
                          <li>
                            <Button variant="secondary" size="icon" aria-label={t("cardx.addLabel")} onClick={() => setPanel("labels")}>
                              <PlusIcon aria-hidden="true" />
                            </Button>
                          </li>
                        )}
                      </ul>
                    </section>
                  )}
                  {(extras.dates.due_at || extras.dates.start_at) && (
                    <section className="grid gap-1.5" aria-labelledby="dates-h">
                      <h3 id="dates-h" className="text-xs font-medium text-muted-foreground">
                        {extras.dates.due_at ? t("dates.due") : t("dates.start")}
                      </h3>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          className={cn("inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring", due ? DUE_STYLE[due] : "bg-muted")}
                          onClick={() => editable && setPanel("dates")}
                          data-testid="card-due"
                        >
                          <ClockIcon className="size-4" aria-hidden="true" />
                          {extras.dates.start_at && `${formatDateTime(extras.dates.start_at).split(",")[0]}${extras.dates.due_at ? " – " : ""}`}
                          {extras.dates.due_at && formatDateTime(extras.dates.due_at)}
                          {due && <span className="rounded bg-background/60 px-1 text-xs font-medium">{t(`due.${due}`)}</span>}
                        </button>
                      </div>
                    </section>
                  )}
                </div>
              )}

              <section aria-labelledby="desc-h" className="grid gap-2">
                <div className="flex items-center justify-between">
                  <h3 id="desc-h" className="text-sm font-semibold">
                    {t("card.description")}
                  </h3>
                  {editable && !editingDesc && (
                    <Button variant="outline" size="sm" onClick={() => setEditingDesc(true)} data-testid="edit-description">
                      <PencilIcon aria-hidden="true" />
                      {card.description ? t("card.editDescription") : t("card.addDescription")}
                    </Button>
                  )}
                </div>
                {editingDesc ? (
                  <RichTextEditor
                    initial={card.description}
                    label={t("card.description")}
                    placeholder={t("card.descriptionPlaceholder")}
                    saveLabel={t("card.save")}
                    cancelLabel={t("card.cancel")}
                    people={people}
                    images={images}
                    uploadImage={async (f) => {
                      const id = await upload(f);
                      return id ? { name: f.name, src: api.attachmentUrl(workspaceId, boardId, cardId, id) } : null;
                    }}
                    testId="description-editor"
                    onCancel={() => setEditingDesc(false)}
                    onSave={async (md) => {
                      if (md === card.description) {
                        setEditingDesc(false);
                        return true;
                      }
                      const ok = await saveFields({ description: md });
                      if (ok) setEditingDesc(false);
                      return ok;
                    }}
                  />
                ) : card.description ? (
                  <div data-testid="card-description" className="rich-text">
                    <Markdown source={card.description} />
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">{t("card.noDescription")}</p>
                )}
              </section>

              {extras.checklists.map((cl) => (
                <ChecklistSection
                  key={cl.id}
                  checklist={cl}
                  editable={editable}
                  onRename={(title) => change(() => api.renameChecklist(workspaceId, boardId, cardId, cl.id, title))}
                  onDelete={() => {
                    if (window.confirm(t("checklist.confirmDelete", { title: cl.title }))) void change(() => api.deleteChecklist(workspaceId, boardId, cardId, cl.id));
                  }}
                  onAddItem={(text) => change(() => api.addItem(workspaceId, boardId, cardId, cl.id, text))}
                  onToggle={(itemId, done) => {
                    patch((d) => ({
                      ...d,
                      extras: {
                        ...d.extras,
                        checklists: d.extras.checklists.map((c) =>
                          c.id === cl.id ? { ...c, items: c.items.map((i) => (i.id === itemId ? { ...i, done } : i)) } : c,
                        ),
                      },
                    }));
                    void change(() => api.updateItem(workspaceId, boardId, cardId, itemId, { done }));
                  }}
                  onEditItem={(itemId, text) => change(() => api.updateItem(workspaceId, boardId, cardId, itemId, { text }))}
                  onDeleteItem={(itemId) => void change(() => api.deleteItem(workspaceId, boardId, cardId, itemId))}
                />
              ))}

              <AttachmentsSection
                attachments={extras.attachments}
                editable={editable}
                fileUrl={fileUrl}
                onDelete={(a) => {
                  if (window.confirm(t("attachments.confirmRemove", { name: a.name })))
                    void change(() => api.deleteAttachment(workspaceId, boardId, cardId, a.id), t("attachments.removed"));
                }}
              />

              <CardMore workspaceId={workspaceId} board={board} cardId={cardId} cardTitle={card.title} editable={editable} />

              {editable && (
                <>
                  <Separator />
                  <section className="grid gap-4 sm:grid-cols-2" aria-label={t("card.actions")}>
                    <form className="grid content-start gap-2" onSubmit={move} data-testid="move-form">
                      <h3 className="flex items-center gap-2 text-sm font-semibold">
                        <ArrowRightLeftIcon className="size-4" aria-hidden="true" />
                        {t("card.move")}
                      </h3>
                      <div className="grid grid-cols-[1fr_auto] gap-2">
                        <div className="grid gap-1">
                          <Label htmlFor={ids.move} className="text-xs">
                            {t("card.moveTo")}
                          </Label>
                          <SelectField id={ids.move} value={moveList} onValueChange={setMoveList} options={lists.map((l) => ({ value: l.id, label: l.title }))} />
                        </div>
                        <div className="grid gap-1">
                          <Label htmlFor={ids.pos} className="text-xs">
                            {t("card.position")}
                          </Label>
                          <SelectField
                            id={ids.pos}
                            className="min-w-28"
                            value={movePos}
                            onValueChange={(v) => setMovePos(v as "top" | "bottom")}
                            options={[
                              { value: "top", label: t("card.top") },
                              { value: "bottom", label: t("card.bottom") },
                            ]}
                          />
                        </div>
                      </div>
                      <Button type="submit" variant="secondary" size="sm" className="justify-self-start">
                        {t("card.move")}
                      </Button>
                    </form>
                    <form className="grid content-start gap-2" onSubmit={duplicate} data-testid="duplicate-form">
                      <h3 className="flex items-center gap-2 text-sm font-semibold">
                        <CopyIcon className="size-4" aria-hidden="true" />
                        {t("card.duplicate")}
                      </h3>
                      <div className="grid gap-1">
                        <Label htmlFor={ids.dupTitle} className="text-xs">
                          {t("card.duplicateTitle")}
                        </Label>
                        <Input
                          id={ids.dupTitle}
                          value={dupTitle}
                          maxLength={512}
                          dir="auto"
                          onChange={(e) => {
                            setDupTitleEdited(true);
                            setDupTitle(e.target.value);
                          }}
                        />
                      </div>
                      <div className="grid gap-1">
                        <Label htmlFor={ids.dupList} className="text-xs">
                          {t("card.duplicateList")}
                        </Label>
                        <SelectField id={ids.dupList} value={dupList} onValueChange={setDupList} options={lists.map((l) => ({ value: l.id, label: l.title }))} />
                      </div>
                      <Button type="submit" variant="secondary" size="sm" className="justify-self-start" disabled={dupTitle.trim() === ""}>
                        {t("card.duplicate")}
                      </Button>
                    </form>
                  </section>
                  <Button
                    variant="outline"
                    size="sm"
                    className="justify-self-start"
                    onClick={async () => {
                      if (await actions.archiveCard(cardId)) onClose();
                    }}
                  >
                    <ArchiveIcon aria-hidden="true" />
                    {t("card.archive")}
                  </Button>
                </>
              )}

              <div className="grid gap-1 text-xs text-muted-foreground">
                <p>{t("card.created", { date: formatDateTime(card.created_at) })}</p>
                <p>{t("card.updated", { date: formatDateTime(card.updated_at) })}</p>
              </div>
            </div>

            <div className="min-w-0 lg:border-s lg:ps-5">
              <CardActivity
                data={data}
                people={people}
                editable={editable}
                api={{
                  add: (body, parent) => change(() => api.addComment(workspaceId, boardId, cardId, body, parent), t("comments.added")),
                  edit: (id, body) => change(() => api.editComment(workspaceId, boardId, cardId, id, body), t("comments.saved")),
                  remove: (id) => change(() => api.deleteComment(workspaceId, boardId, cardId, id), t("comments.removed")),
                }}
              />
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
