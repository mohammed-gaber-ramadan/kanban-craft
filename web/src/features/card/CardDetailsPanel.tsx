// Card details (FR-CRD-02…12): a side panel on desktop, the whole screen on
// phones; loaded the first time a card is opened.
//
// Layout: a header that stays in view however long the card is (board and list,
// completion, title, Add, Watch, Actions, Close); the properties, each changed
// where it is shown; the content (description, checklists, attachments, card
// buttons, location…); comments and activity beside it. Below 1024 px the last
// two are the tabs Details and Activity. Every change is saved at once, the
// board and this panel refresh, and other people see it live.
import "@/lib/i18n-extra";
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { AlignLeftIcon, ArchiveRestoreIcon, ArrowLeftIcon, CheckIcon, EyeIcon, EyeOffIcon, FileTextIcon, MessageSquareIcon, PencilIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError, type Attachment, type BoardDetail, type CardData, type CardDates, type CardExtras, type CopyParts, type ItemChange } from "@/lib/api";
import { pro } from "@/lib/api-productivity";
import { v3 } from "@/lib/api-v3";
import { formatDateTime } from "@/lib/i18n";
import { Markdown } from "@/lib/markdown";
import { useMedia } from "@/lib/media";
import { PRIORITY_KEY, priorityOf } from "@/lib/priority";
import { goToCard } from "@/lib/links";
import { historyState, navigate } from "@/lib/router";
import { cn } from "@/lib/utils";
import { parseView, serializeView } from "@/lib/view-state";
import { keys, useCard } from "@/app/queries";
import { errorMessage } from "@/app/errors";
import type { BoardActions } from "@/features/board/useBoardActions";
import { CardButtons, newCardButton } from "@/features/v3/CardButtons";
import { CardMore, optionalSections, useCardMore, type OptionalSection } from "@/features/v3/CardMore";
import { useText } from "@/features/v3/text";
import { AddContent } from "./AddContent";
import { CardActions } from "./CardActions";
import { CardActivity } from "./CardActivity";
import { CardProperties } from "./CardProperties";
import { AttachmentsSection, isImage, rememberFolded, Section } from "./CardSections";
import { ChecklistSection } from "./Checklists";
import type { NewCard } from "./ItemToCard";
import { LinkCardForm, openBlockers } from "./Relations";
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
type Tab = "details" | "activity";
const TABS: Tab[] = ["details", "activity"];

/** A menu, list, small panel or window is open over the card: Escape and a click outside are meant for that. */
const somethingOpen = () =>
  !!document.querySelector(["popover-content", "dropdown-menu-content", "select-content", "dialog-content", "sheet-content][data-side=bottom"].map((slot) => `[data-slot=${slot}][data-open]`).join());

/** What a link into the card points at ("item:<id>", "comment:<id>", "attachment:<id>"), and when it was followed. */
const target = () => {
  const s = historyState();
  return typeof s?.show === "string" ? `${s.show}|${String(s.at)}` : "";
};
const onTarget = (cb: () => void) => {
  window.addEventListener("popstate", cb);
  return () => window.removeEventListener("popstate", cb);
};

export default function CardDetailsPanel({ workspaceId, boardId, cardId, board, canEdit, actions, onClose }: Props) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const query = useCard(workspaceId, boardId, cardId);
  const more = useCardMore(workspaceId, boardId, cardId).data;
  const data = query.data;
  const card = data?.card;
  const extras = data?.extras;
  const rtl = document.documentElement.dir === "rtl";
  const lists = [...board.lists].sort((a, b) => (a.position < b.position ? -1 : 1));
  const editable = canEdit && (data?.can_edit ?? true) && !!card && !card.archived;
  const key = keys.card(workspaceId, boardId, cardId);

  // Links keep working when a card has moved to another board.
  const gone = query.error instanceof ApiError && query.error.status === 404;
  useEffect(() => {
    if (!gone) return;
    let here = true;
    api
      .locateCard(workspaceId, cardId)
      .then((at) => {
        if (here && at !== boardId) navigate(`/w/${workspaceId}/b/${at}/c/${cardId}`, { replace: true, state: historyState() ?? undefined });
      })
      .catch(() => {}); // Not there, or not for this person: the message below says so.
    return () => {
      here = false;
    };
  }, [gone, workspaceId, boardId, cardId]);

  const wide = useMedia("(min-width: 64rem)");
  const phone = !useMedia("(min-width: 40rem)");
  const [tab, setTab] = useState<Tab>("details");
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const [editingDesc, setEditingDesc] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState<string[]>([]);
  const [opened, setOpened] = useState<OptionalSection[]>([]);
  const scroller = useRef<HTMLDivElement>(null);
  const scrolled = useRef<Record<Tab, number>>({ details: 0, activity: 0 });
  const ids = useId();

  // Each tab comes back where it was left.
  useLayoutEffect(() => {
    if (!wide && scroller.current) scroller.current.scrollTop = scrolled.current[tab];
  }, [tab, wide]);

  function choose(next: Tab) {
    if (next === tab) return;
    scrolled.current[tab] = scroller.current?.scrollTop ?? 0;
    setTab(next);
  }

  /** Brings a section that was just added into view and puts the keyboard in it, unless the person already did. */
  function reveal(section: string, focus = true, tries = 40) {
    // Add is also there while the Activity tab is open; what it adds is under Details.
    if (tries === 40) choose("details");
    const el = scroller.current?.querySelector<HTMLElement>(`[data-section="${section}"]`);
    if (el?.getClientRects().length) {
      el.scrollIntoView({ block: "nearest" });
      if (focus && !el.contains(document.activeElement)) el.querySelector<HTMLElement>("[data-section-body] :is(input, button, textarea):not(:disabled)")?.focus({ preventScroll: true });
    } else if (tries > 0) window.setTimeout(() => reveal(section, focus, tries - 1), 50);
  }

  // Coming from a notification or a search result: scroll to what it was about.
  const shown = useSyncExternalStore(onTarget, target);
  const [showKind, showId] = shown.split("|")[0]!.split(":");
  const loaded = !!extras;
  useEffect(() => {
    if (!shown || !loaded || !/^[0-9a-f-]{36}$/.test(showId ?? "")) return;
    let timer = 0;
    let found: HTMLElement | null = null;
    choose(showKind === "comment" ? "activity" : "details");
    const look = (tries: number) => {
      const box = scroller.current;
      const el = box?.querySelector<HTMLElement>(`[data-${showKind}-id="${showId}"]`);
      if (el?.getClientRects().length) {
        found = el;
        el.scrollIntoView({ block: "center" });
        el.setAttribute("data-found", "");
        el.tabIndex = -1;
        el.focus({ preventScroll: true });
        timer = window.setTimeout(() => el.removeAttribute("data-found"), 4000);
        return;
      }
      // Its section is folded away.
      const list = showKind === "item" && qc.getQueryData<CardData>(keys.card(workspaceId, boardId, cardId))?.extras.checklists.find((l) => l.items.some((i) => i.id === showId));
      const section = list ? `checklist:${list.id}` : showKind === "attachment" ? "attachments" : null;
      if (section) box?.querySelector<HTMLElement>(`[data-section="${section}"] [data-testid$="-fold"][aria-expanded="false"]`)?.click();
      if (tries > 0) timer = window.setTimeout(() => look(tries - 1), 60);
      else toast.info(tt("card.showGone", "That part of the card is no longer there."));
    };
    // After the panel has put the keyboard where it starts.
    timer = window.setTimeout(() => look(25), 120);
    return () => {
      window.clearTimeout(timer);
      found?.removeAttribute("data-found");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per link followed
  }, [shown, loaded]);

  const refresh = () => {
    // Other cards opened before too: a link or a checklist item there may show this one.
    void qc.invalidateQueries({ queryKey: ["card", workspaceId] });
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

  /** Shows a change at once, then saves it; a change that fails is taken back. */
  async function optimistic(fn: (x: CardExtras) => CardExtras, run: () => Promise<unknown>, success?: string): Promise<boolean> {
    await qc.cancelQueries({ queryKey: key, exact: true });
    const before = qc.getQueryData<CardData>(key);
    qc.setQueryData<CardData>(key, (old) => (old ? { ...old, extras: fn(old.extras) } : old));
    const ok = await change(run, success);
    if (!ok && before) qc.setQueryData(key, before);
    return ok;
  }

  async function saveFields(changes: { title?: string; description?: string }) {
    if (!card) return false;
    setSaving(true);
    try {
      const next = await api.updateCard(workspaceId, boardId, cardId, { ...changes, expected_version: card.version });
      qc.setQueryData<CardData>(key, (old) => (old ? { ...old, card: next } : old));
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

  async function move(list: string, position: "top" | "bottom") {
    try {
      const moved = await api.moveCard(workspaceId, boardId, cardId, { to_list_id: list, position });
      actions.putCard(moved);
      await qc.invalidateQueries({ queryKey: key, exact: true });
      toast.success(t("card.moved", { list: lists.find((l) => l.id === list)?.title ?? "" }));
      return true;
    } catch (err) {
      toast.error(errorMessage(t, err));
      return false;
    } finally {
      refresh();
    }
  }

  async function transfer(to: { id: string; title: string }, list: string) {
    try {
      await pro.transferCard(workspaceId, boardId, cardId, to.id, list);
      actions.refresh();
      void qc.invalidateQueries({ queryKey: keys.board(workspaceId, to.id) });
      navigate(`/w/${workspaceId}/b/${to.id}/c/${cardId}`, { replace: true });
      toast.success(tt("card.movedBoard", "Moved to the board {{board}}.", { board: to.title }));
      return true;
    } catch (err) {
      toast.error(errorMessage(t, err));
      return false;
    }
  }

  async function duplicate(list: string, title: string, parts: CopyParts) {
    try {
      const { card: copy, left_behind: left } = await api.duplicateCard(workspaceId, boardId, cardId, list, title, parts);
      actions.putCard(copy);
      actions.refresh();
      const notes = [
        left.members > 0 && tt("copy.leftMembers", "{{count}} members can't open this board any more and weren't assigned.", { one: "One member can't open this board any more and wasn't assigned.", count: left.members }),
        left.files > 0 && tt("copy.leftFiles", "{{count}} files couldn't be copied.", { one: "One file couldn't be copied.", count: left.files }),
      ].filter(Boolean);
      toast.success(t("card.duplicated"), {
        description: notes.length ? notes.join(" ") : undefined,
        action: { label: tt("copy.open", "Open card"), onClick: () => navigate(`/w/${workspaceId}/b/${boardId}/c/${copy.id}`) },
      });
      return true;
    } catch (err) {
      toast.error(errorMessage(t, err));
      return false;
    }
  }

  const fileUrl = (a: Attachment, download = false) => api.attachmentUrl(workspaceId, boardId, cardId, a.id, download);
  const images: EditorImage[] = (extras?.attachments ?? []).filter(isImage).map((a) => ({ name: a.name, src: fileUrl(a) }));

  async function upload(file: File): Promise<string | null> {
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
      toast.error(t("errors.file_too_large"));
      return null;
    }
    setUploading((all) => [...all, file.name]);
    try {
      const r = await api.uploadAttachment(workspaceId, boardId, cardId, file);
      toast.success(t("attachments.uploaded", { name: file.name }));
      return r.id;
    } catch (err) {
      toast.error(errorMessage(t, err));
      return null;
    } finally {
      refresh();
      setUploading((all) => {
        const at = all.indexOf(file.name);
        return all.filter((_, i) => i !== at);
      });
    }
  }
  const attach = {
    onUpload: async (f: File) => (await upload(f)) !== null,
    onLink: (url: string, name: string) => change(() => api.addLink(workspaceId, boardId, cardId, url, name), t("attachments.linkAdded")),
  };

  const setDates = (d: CardDates) => change(() => api.setDates(workspaceId, boardId, cardId, d), t("dates.saved"));
  const people = extras?.people ?? board.people ?? [];

  /** One checklist item: shown at once, saved, and taken back if that fails. */
  const setItem = (item: string, c: ItemChange) => {
    const named = "assignee_id" in c ? { ...c, assignee_name: people.find((p) => p.id === c.assignee_id)?.display_name ?? null } : c;
    return optimistic(
      (x) => ({ ...x, checklists: x.checklists.map((l) => (l.items.some((i) => i.id === item) ? { ...l, items: l.items.map((i) => (i.id === item ? { ...i, ...named } : i)) } : l)) }),
      () => api.updateItem(workspaceId, boardId, cardId, item, c),
    );
  };

  /** Makes a card of a checklist item; the item stays as a link to it. */
  const convert = async (item: string, body: NewCard) => {
    let made = "";
    const ok = await change(async () => {
      made = (await v3.itemToCard(workspaceId, boardId, cardId, item, body)).id;
    });
    if (ok)
      toast.success(tt("convert.made", "Card “{{title}}” created.", { title: body.title }), {
        action: { label: tt("rel.open", "Open card"), onClick: () => goToCard(workspaceId, boardId, made) },
      });
    return ok;
  };

  /** Asks before finishing a card that still waits for others, unless the board turned that off. */
  function mayComplete(): boolean {
    const waiting = openBlockers(more);
    if (!waiting.length || more?.extensions["dependencies"]?.warn_on_complete === false) return true;
    return window.confirm(tt("rel.confirmComplete", "This card still waits for: {{cards}}. Mark it complete anyway?", { cards: waiting.map((c) => `“${c.title}”`).join(", ") }));
  }

  const watch = () => void change(() => api.watchCard(workspaceId, boardId, cardId, !extras?.watching), extras?.watching ? t("cardx.unwatched") : t("cardx.watched"));

  async function restore() {
    if (await actions.restoreCard(cardId)) refresh();
  }

  /** The board's own Map view, with the filters it had; the browser's Back returns to the card. */
  function openMap() {
    const hash = window.location.hash;
    const view = parseView(hash.includes("?") ? hash.slice(hash.indexOf("?")) : "");
    navigate(`/w/${workspaceId}/b/${boardId}${serializeView({ ...view, view: "map" })}`);
  }

  const stopEscape = (e: KeyboardEvent, cancel: () => void) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    e.preventDefault();
    cancel();
  };

  const complete = extras?.dates.due_complete ?? false;
  const completeName = complete ? t("cardx.markIncomplete") : t("cardx.markComplete");
  const sunday = board.extensions?.["enhanced-calendar"]?.week_start === "sunday";
  const tabProps = (id: Tab) => (wide ? {} : { role: "tabpanel", id: `${ids}-${id}`, "aria-labelledby": `${ids}-${id}-tab` });
  const WatchIcon = extras?.watching ? EyeOffIcon : EyeIcon;

  return (
    <Sheet open onOpenChange={(open) => !open && !somethingOpen() && onClose()}>
      <SheetContent
        side={rtl ? "left" : "right"}
        showCloseButton={false}
        className="w-full gap-0 overflow-hidden p-0 data-[side=left]:w-full data-[side=right]:w-full sm:max-w-[min(76rem,100vw)] data-[side=left]:sm:max-w-[min(76rem,100vw)] data-[side=right]:sm:max-w-[min(76rem,100vw)] [@media(max-height:28rem)]:overflow-y-auto"
        data-testid="card-panel"
      >
        <header className="grid shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 border-b px-4 pt-1 pb-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-x-4 sm:px-6 sm:pt-4">
          {phone && (
            <SheetClose
              render={
                <Button variant="ghost" size="icon" className="-ms-3 size-11" aria-label={t("card.close")}>
                  <ArrowLeftIcon className="size-5 rtl:rotate-180" aria-hidden="true" />
                </Button>
              }
            />
          )}
          <SheetDescription className="sr-only">{card ? t("card.inList", { list: card.list_title, board: card.board_title }) : t("card.details")}</SheetDescription>
          <p className="flex min-w-0 items-center gap-1.5 text-sm" aria-hidden="true">
            {card ? (
              <>
                <span className="min-w-0 truncate font-medium" dir="auto">
                  {card.board_title}
                </span>
                <span className="text-muted-foreground">/</span>
                <span className="min-w-0 truncate font-medium text-primary" dir="auto">
                  {card.list_title}
                </span>
              </>
            ) : (
              <span className="text-muted-foreground">{t("card.details")}</span>
            )}
          </p>
          <div className="-me-3 flex shrink-0 items-center gap-2 sm:col-start-2 sm:row-start-1 sm:me-0 sm:self-start lg:row-span-2">
            {editable && extras && (
              <AddContent
                compact={phone}
                sections={optionalSections(more)
                  .filter((x) => !x.used && !opened.includes(x.id))
                  .map((x) => x.id)}
                maxMb={MAX_UPLOAD_MB}
                linkForm={(done) => (
                  <LinkCardForm
                    workspaceId={workspaceId}
                    boardId={boardId}
                    cardId={cardId}
                    more={more}
                    change={change}
                    onDone={() => {
                      done();
                      rememberFolded("relations", false);
                      reveal("relations", false);
                    }}
                  />
                )}
                onUpload={async (f) => (await attach.onUpload(f)) && (reveal("attachments", false), true)}
                onLink={async (url, name) => (await attach.onLink(url, name)) && (reveal("attachments", false), true)}
                onSection={(s) => {
                  rememberFolded(s, false);
                  setOpened((all) => [...all, s]);
                  reveal(s);
                }}
                onCardButton={newCardButton}
                onChecklist={(title) =>
                  change(async () => {
                    const { id } = await api.addChecklist(workspaceId, boardId, cardId, title);
                    reveal(`checklist:${id}`);
                  })
                }
              />
            )}
            {extras && !phone && (
              <Button variant="outline" size="lg" className={cn("pointer-coarse:h-11", extras.watching && "border-primary/50 bg-primary/10")} aria-pressed={extras.watching} onClick={watch} data-testid="card-watch">
                <WatchIcon aria-hidden="true" />
                {extras.watching ? t("cardx.watching") : t("cardx.watch")}
              </Button>
            )}
            {card && extras && (
              <CardActions
                workspaceId={workspaceId}
                card={card}
                extras={extras}
                more={more}
                lists={lists}
                compact={phone}
                editable={editable}
                canRestore={canEdit && card.archived}
                watching={extras.watching}
                onWatch={watch}
                onMove={move}
                onTransfer={transfer}
                onDuplicate={duplicate}
                onArchive={async () => {
                  if (await actions.archiveCard(cardId)) onClose();
                }}
                onRestore={() => void restore()}
              />
            )}
            {!phone && (
              <SheetClose
                render={
                  <Button variant="ghost" size="icon-lg" className="pointer-coarse:size-11">
                    <XIcon className="size-5" aria-hidden="true" />
                    <span className="sr-only">{t("app.close")}</span>
                  </Button>
                }
              />
            )}
          </div>

          <div className="col-span-full flex min-w-0 items-start gap-3 sm:pt-1.5 lg:col-span-1">
            {card && extras && (
              <button
                type="button"
                role="checkbox"
                aria-checked={complete}
                aria-label={completeName}
                title={completeName}
                disabled={!editable}
                className={cn(
                  "relative mt-1 grid size-6 shrink-0 place-items-center rounded-md border-2 outline-none after:absolute after:-inset-2.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-popover disabled:opacity-60",
                  complete ? "border-moss bg-moss text-white" : "border-muted-foreground/60 hover:border-moss",
                )}
                onClick={() => {
                  if (!complete && !mayComplete()) return;
                  const next = { ...extras.dates, due_complete: !complete };
                  void optimistic(
                    (x) => ({ ...x, dates: next }),
                    () => api.setDates(workspaceId, boardId, cardId, next),
                    t("dates.saved"),
                  );
                }}
                data-testid="card-complete"
              >
                {complete && <CheckIcon className="size-4" strokeWidth={3} aria-hidden="true" />}
              </button>
            )}
            {card && titleDraft === null && (
              <>
                <SheetTitle
                  className={cn("max-h-[30dvh] min-w-0 overflow-y-auto text-xl leading-snug font-bold wrap-anywhere sm:text-2xl", complete && "text-muted-foreground", editable && "cursor-text")}
                  dir="auto"
                  onClick={() => {
                    if (editable && window.getSelection()?.isCollapsed !== false) setTitleDraft(card.title);
                  }}
                >
                  {card.title}
                </SheetTitle>
                {editable && (
                  <Button variant="ghost" size="icon" className="mt-0.5 text-muted-foreground pointer-coarse:-my-1 pointer-coarse:size-11" aria-label={t("card.editTitle")} onClick={() => setTitleDraft(card.title)}>
                    <PencilIcon aria-hidden="true" />
                  </Button>
                )}
              </>
            )}
            {card && titleDraft !== null && (
              <form className="grid min-w-0 flex-1 gap-2" onSubmit={saveTitle}>
                <SheetTitle className="sr-only">{card.title}</SheetTitle>
                <Textarea
                  aria-label={t("card.title")}
                  autoFocus
                  rows={1}
                  maxLength={512}
                  dir="auto"
                  className="max-h-[30dvh] text-lg font-semibold"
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
                  <Button type="submit" className="pointer-coarse:h-11" disabled={saving || titleDraft.trim() === ""}>
                    {t("card.save")}
                  </Button>
                  <Button type="button" variant="ghost" className="pointer-coarse:h-11" onClick={() => setTitleDraft(null)}>
                    {t("card.cancel")}
                  </Button>
                </div>
              </form>
            )}
            {!card && (
              <>
                <SheetTitle className="sr-only">{t("card.details")}</SheetTitle>
                {query.error ? (
                  <div className="grid justify-items-start gap-2 py-2">
                    <p role="alert" className="text-sm text-destructive">
                      {query.error instanceof ApiError && query.error.status !== 404 ? errorMessage(t, query.error) : t("card.notFound")}
                    </p>
                    <Button variant="outline" onClick={() => void query.refetch()}>
                      {t("board.retry")}
                    </Button>
                  </div>
                ) : (
                  <Skeleton className="h-8 w-3/4" />
                )}
              </>
            )}
          </div>
        </header>

        {!card && !query.error && (
          <div className="grid gap-4 p-6" aria-hidden="true">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-28 w-full lg:w-2/3" />
            <Skeleton className="h-28 w-full lg:w-2/3" />
          </div>
        )}

        {card && extras && data && (
          <>
            {!wide && (
              <div role="tablist" aria-label={t("card.details")} className="grid shrink-0 grid-cols-2 border-b">
                {TABS.map((id) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    id={`${ids}-${id}-tab`}
                    aria-selected={tab === id}
                    aria-controls={`${ids}-${id}`}
                    tabIndex={tab === id ? 0 : -1}
                    className={cn(
                      "flex min-h-12 items-center justify-center gap-2 border-b-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [&_svg]:size-4",
                      tab === id ? "border-primary bg-primary/10 font-semibold text-foreground" : "border-transparent font-medium text-muted-foreground hover:text-foreground",
                    )}
                    onClick={() => choose(id)}
                    onKeyDown={(e) => {
                      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
                      e.preventDefault();
                      const next = e.key === "Home" ? "details" : e.key === "End" ? "activity" : id === "details" ? "activity" : "details";
                      choose(next);
                      document.getElementById(`${ids}-${next}-tab`)?.focus();
                    }}
                    data-testid={`card-tab-${id}`}
                  >
                    {id === "details" ? <FileTextIcon aria-hidden="true" /> : <MessageSquareIcon aria-hidden="true" />}
                    {id === "details" ? tt("card.tabDetails", "Details") : tt("card.tabActivity", "Activity")}
                  </button>
                ))}
              </div>
            )}
            <div
              ref={scroller}
              className="relative flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-4 sm:px-6 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)] lg:grid-rows-[auto_1fr_auto] lg:gap-x-6 [@media(max-height:28rem)]:flex-none [@media(max-height:28rem)]:overflow-visible"
              data-testid="card-scroll"
            >
              <div {...tabProps("details")} className={cn("min-w-0 lg:contents", !wide && (tab === "details" ? "grid grid-cols-1 content-start gap-4 pb-6" : "hidden"))} data-testid="card-details">
                <div className="grid min-w-0 grid-cols-1 gap-3 border-b pt-1 lg:col-span-2 lg:py-4">
                  {card.archived && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-amber/10 px-3 py-2 text-sm lg:mt-0">
                      <span>{t("card.isArchived")}</span>
                      {canEdit && (
                        <Button variant="outline" className="pointer-coarse:h-11" onClick={() => void restore()}>
                          <ArchiveRestoreIcon aria-hidden="true" />
                          {t("card.restore")}
                        </Button>
                      )}
                    </div>
                  )}
                  <CardProperties
                    extras={extras}
                    people={people}
                    lists={lists}
                    listId={card.list_id}
                    listTitle={card.list_title}
                    priority={card.priority}
                    editable={editable}
                    sunday={sunday}
                    onList={(id) => move(id, "bottom")}
                    onPriority={(level) => {
                      qc.setQueryData<CardData>(key, (old) => (old ? { ...old, card: { ...old.card, priority: level } } : old));
                      void change(() => pro.setPriority(workspaceId, boardId, cardId, level), t("table.prioritySet", { priority: t(`priority.${PRIORITY_KEY[priorityOf(level)]}`) }));
                    }}
                    onMember={(p, on) =>
                      void optimistic(
                        (x) => ({ ...x, assignees: on ? [...x.assignees, p] : x.assignees.filter((a) => a.id !== p.id) }),
                        () => api.assign(workspaceId, boardId, cardId, p.id, on),
                        on ? t("cardx.assigned", { name: p.display_name }) : t("cardx.unassigned", { name: p.display_name }),
                      )
                    }
                    onDates={setDates}
                    onLabel={(l, on) =>
                      void optimistic(
                        (x) => ({ ...x, labels: on ? [...x.labels, l] : x.labels.filter((y) => y.id !== l.id) }),
                        () => api.setCardLabel(workspaceId, boardId, cardId, l.id, on),
                      )
                    }
                    onLabelSave={(id, name, color) =>
                      change(
                        () => (id ? api.updateLabel(workspaceId, boardId, id, name, color) : api.createLabel(workspaceId, boardId, name, color)),
                        id ? t("labels.saved") : t("labels.created"),
                      )
                    }
                    onLabelDelete={(id) =>
                      window.confirm(t("labels.confirmDelete")) ? change(() => api.deleteLabel(workspaceId, boardId, id), t("labels.deleted")) : Promise.resolve(false)
                    }
                  />
                </div>

                <div className="grid min-w-0 grid-cols-1 content-start gap-4 lg:col-start-1 lg:row-start-2 lg:py-5 [&>section:first-child]:border-t-0 [&>section:first-child]:pt-0 lg:[&>section:first-child>div:first-child]:min-h-8.5 lg:pointer-coarse:[&>section:first-child>div:first-child]:min-h-11.5">
                  <Section
                    id="description"
                    testId="card-description-section"
                    icon={<AlignLeftIcon />}
                    title={t("card.description")}
                    actions={
                      editable &&
                      !editingDesc &&
                      card.description !== "" && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 text-primary pointer-coarse:h-11"
                          onClick={() => {
                            rememberFolded("description", false);
                            setEditingDesc(true);
                          }}
                          data-testid="edit-description"
                        >
                          <PencilIcon aria-hidden="true" />
                          {t("card.editDescription")}
                        </Button>
                      )
                    }
                  >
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
                      <div data-testid="card-description" className="rich-text min-w-0 rounded-lg border px-3 py-2.5 wrap-anywhere">
                        <Markdown source={card.description} />
                      </div>
                    ) : editable ? (
                      <button
                        type="button"
                        className="min-h-16 rounded-lg border border-dashed px-3 py-2.5 text-start text-sm text-muted-foreground outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() => setEditingDesc(true)}
                        data-testid="edit-description"
                      >
                        {t("card.addDescription")}
                      </button>
                    ) : (
                      <p className="text-sm text-muted-foreground">{t("card.noDescription")}</p>
                    )}
                  </Section>

                  {extras.checklists.map((cl) => (
                    <ChecklistSection
                      key={cl.id}
                      checklist={cl}
                      people={people}
                      editable={editable}
                      sunday={sunday}
                      onRename={(title) => change(() => api.renameChecklist(workspaceId, boardId, cardId, cl.id, title))}
                      onDelete={() => {
                        if (window.confirm(t("checklist.confirmDelete", { title: cl.title }))) void change(() => api.deleteChecklist(workspaceId, boardId, cardId, cl.id));
                      }}
                      onAddItem={(text) => change(() => api.addItem(workspaceId, boardId, cardId, cl.id, text))}
                      onItem={setItem}
                      lists={lists}
                      listId={card.list_id}
                      shownItem={showKind === "item" ? showId : undefined}
                      onConvert={convert}
                      onOpenCard={(c) => goToCard(workspaceId, c.board_id, c.id)}
                      onDeleteItem={(item) => void change(() => api.deleteItem(workspaceId, boardId, cardId, item))}
                    />
                  ))}

                  <AttachmentsSection
                    attachments={extras.attachments}
                    uploading={uploading}
                    editable={editable}
                    maxMb={MAX_UPLOAD_MB}
                    fileUrl={fileUrl}
                    {...attach}
                    onDelete={(a) => {
                      if (window.confirm(t("attachments.confirmRemove", { name: a.name })))
                        void change(() => api.deleteAttachment(workspaceId, boardId, cardId, a.id), t("attachments.removed"));
                    }}
                  />

                  <CardButtons workspaceId={workspaceId} board={board} cardId={cardId} editable={editable} onRan={refresh} />

                  <CardMore
                    workspaceId={workspaceId}
                    board={board}
                    cardId={cardId}
                    more={more}
                    dates={extras.dates}
                    editable={editable}
                    opened={opened}
                    onDismiss={(s) => setOpened((all) => all.filter((x) => x !== s))}
                    change={change}
                    onOpenMap={openMap}
                  />
                </div>

                <p className="flex flex-wrap gap-x-4 gap-y-1 border-t pt-3 text-xs text-muted-foreground lg:col-span-2 lg:row-start-3 lg:pb-3">
                  <span>{t("card.created", { date: formatDateTime(card.created_at) })}</span>
                  <span>{t("card.updated", { date: formatDateTime(card.updated_at) })}</span>
                </p>
              </div>

              <div
                {...tabProps("activity")}
                className={cn("min-w-0 lg:col-start-2 lg:row-start-2 lg:border-s lg:py-5 lg:ps-6", !wide && (tab === "activity" ? "flex flex-1 flex-col pt-4" : "hidden"))}
                data-testid="card-activity-panel"
              >
                <CardActivity
                  data={data}
                  tab={!wide}
                  people={people}
                  editable={editable}
                  shownComment={showKind === "comment" ? showId : undefined}
                  api={{
                    add: (body, parent) => change(() => api.addComment(workspaceId, boardId, cardId, body, parent), t("comments.added")),
                    edit: (id, body) => change(() => api.editComment(workspaceId, boardId, cardId, id, body), t("comments.saved")),
                    remove: (id) => change(() => api.deleteComment(workspaceId, boardId, cardId, id), t("comments.removed")),
                  }}
                />
              </div>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
