// "Comments and activity": rich-text comments with @mentions, one level of
// replies, editing (own) and deletion (own, or anyone's for board managers),
// interleaved with the card's recorded history (who did what, when). History
// starts when this version was installed; nothing earlier is invented.
import { Imported } from "@/features/import/Imported";
import "@/lib/i18n-extra";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { toast } from "@/lib/toast";
import { InfoIcon, MessageSquareIcon } from "lucide-react";
import { Avatar } from "@/components/Avatar";
import { Button } from "@/components/ui/button";
import type { Activity, CardData, Comment, Person } from "@/lib/api";
import { formatDateTime } from "@/lib/i18n";
import { Markdown } from "@/lib/markdown";
import { PRIORITY_KEY, PriorityIcon, priorityOf } from "@/lib/priority";
import { cn } from "@/lib/utils";
import { duration, useText } from "@/features/v3/text";
import { RichTextEditor } from "./RichTextEditor";

/** The line that joins one entry's picture to the next. */
const LINE = "relative before:absolute before:start-4 before:top-9 before:-bottom-3 before:w-px before:bg-border last:before:hidden";

const HIDDEN_KINDS = new Set(["comment_added", "comment_edited", "comment_deleted"]);

/** One sentence for an activity, from its stored facts. */
export function activityText(t: TFunction, a: Activity): string {
  const d = a.data as Record<string, string | boolean | null | undefined>;
  const due = typeof d.due_at === "string" ? formatDateTime(d.due_at) : null;
  const labelName = (d.name as string) || (d.color ? t(`labels.color.${d.color}`) : "");
  switch (a.kind) {
    case "card_moved":
      return d.from_board ? t("activity.movedBoard", d) : t("activity.moved", d);
    case "dates_changed":
      return due ? t("activity.dueSet", { due }) : t("activity.datesCleared");
    case "label_added":
    case "label_removed":
      return t(`activity.${a.kind}`, { name: labelName });
    case "member_unassigned":
      return d.reason === "no_access" ? t("activity.unassignedNoAccess", d) : t("activity.member_unassigned", d);
    case "checklist_item_unassigned":
      return d.reason === "no_access" ? t("activity.itemUnassignedNoAccess", d) : t("activity.checklist_item_unassigned", d);
    case "checklist_item_due_set":
      return t("activity.checklist_item_due_set", { ...d, due });
    case "location_changed":
      return d.cleared ? t("activity.locationCleared") : d.name ? t("activity.location_changed", d) : t("activity.locationUnnamed");
    case "card_linked":
    case "card_unlinked": {
      // The other card is only named when it is on this board.
      const how = { duplicate_of: "DuplicateOf", has_duplicate: "HasDuplicate" }[String(d.link)] ?? "Related";
      return t(`activity.${a.kind === "card_linked" ? "linked" : "unlinked"}${how}`, { card: d.card ? `“${String(d.card)}”` : t("activity.cardElsewhere") });
    }
    case "dependency_added":
    case "dependency_removed":
      if (!d.card && !d.elsewhere) return t(`activity.${a.kind}`);
      return t(`activity.${a.kind === "dependency_added" ? "blockedBy" : "unblocked"}`, { card: d.card ? `“${String(d.card)}”` : t("activity.cardElsewhere") });
    case "field_changed":
      return d.value ? t("activity.field_changed", d) : t("activity.fieldCleared", d);
    case "time_logged":
      return t("activity.time_logged", { time: duration(Number(a.data.minutes) || 0) });
    default: {
      const key = `activity.${a.kind}`;
      const msg = t(key, d);
      return msg === key ? t("activity.generic") : msg;
    }
  }
}

/** Entries shown at first; the rest are a click away. */
const PAGE = 40;

interface Props {
  data: CardData;
  /** The panel is a tab of its own: the composer stays at the bottom, near the thumb. */
  tab: boolean;
  people: Person[];
  editable: boolean;
  /** A comment someone came for: shown however old it is. */
  shownComment?: string;
  api: {
    add: (body: string, parent?: string) => Promise<boolean>;
    edit: (id: string, body: string) => Promise<boolean>;
    remove: (id: string) => Promise<boolean>;
  };
}

export function CardActivity({ data, tab, people, editable, shownComment, api }: Props) {
  const { t } = useTranslation();
  const { tt } = useText();
  const [details, setDetails] = useState(true);
  const [limit, setLimit] = useState(PAGE);
  const [composing, setComposing] = useState(false);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const { comments, activity } = data.extras;
  const top = comments.filter((c) => !c.parent_id);
  const replies = (id: string) => comments.filter((c) => c.parent_id === id);

  type Entry = { at: string; comment?: Comment; activity?: Activity };
  const entries: Entry[] = [
    ...top.map((c) => ({ at: c.created_at, comment: c })),
    ...(details ? activity.filter((a) => !HIDDEN_KINDS.has(a.kind)).map((a) => ({ at: a.created_at, activity: a })) : []),
  ].sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0));

  const parent = shownComment && comments.find((c) => c.id === shownComment)?.parent_id;
  const at = shownComment ? entries.findIndex((e) => e.comment?.id === (parent || shownComment)) : -1;
  const visible = Math.max(limit, at + 1);

  const commentView = (c: Comment, nested = false) => {
    const mine = c.author_id === data.me;
    return (
      <li key={c.id} className={cn("grid grid-cols-[auto_minmax(0,1fr)] gap-3", !nested && LINE)} data-testid="comment" data-comment-id={c.id}>
        <Avatar name={c.author_name ?? "?"} avatar={c.author_avatar} className={nested ? "size-7 text-[10px]" : "size-8 text-[11px]"} />
        <div className="min-w-0">
          <p className="text-sm">
            <span className="font-semibold">{c.author_name ?? t("activity.formerMember")}</span> <Imported id={c.author_id} name={c.author_name} />{" "}
            <time className="text-xs text-muted-foreground" dateTime={c.created_at}>
              {formatDateTime(c.created_at)}
            </time>
            {c.edited_at && !c.deleted && <span className="text-xs text-muted-foreground"> · {t("comments.edited")}</span>}
          </p>
          {editing === c.id ? (
            <div className="mt-1">
              <RichTextEditor
                initial={c.body}
                label={t("comments.edit")}
                saveLabel={t("card.save")}
                cancelLabel={t("card.cancel")}
                people={people}
                compact
                maxLength={10000}
                onCancel={() => setEditing(null)}
                onSave={async (md) => {
                  const ok = await api.edit(c.id, md);
                  if (ok) setEditing(null);
                  return ok;
                }}
              />
            </div>
          ) : c.deleted ? (
            <p className="mt-1 rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground italic">{t("comments.deleted")}</p>
          ) : (
            <div className="mt-1 min-w-0 rounded-lg border bg-card px-3 py-2 wrap-anywhere shadow-xs" data-testid="comment-body">
              <Markdown source={c.body} />
            </div>
          )}
          {!c.deleted && editing !== c.id && (
            <div className="mt-0.5 flex gap-1">
              {editable && !nested && (
                <Button variant="link" size="xs" className="h-6 px-0 pointer-coarse:h-10 pointer-coarse:min-w-11" onClick={() => setReplyTo(replyTo === c.id ? null : c.id)} data-testid="comment-reply">
                  {t("comments.reply")}
                </Button>
              )}
              {editable && mine && (
                <Button variant="link" size="xs" className="h-6 px-1 pointer-coarse:h-10 pointer-coarse:min-w-11" onClick={() => setEditing(c.id)}>
                  {t("comments.editButton")}
                </Button>
              )}
              {editable && (mine || data.can_moderate) && (
                <Button
                  variant="link"
                  size="xs"
                  className="h-6 px-1 text-destructive pointer-coarse:h-10"
                  onClick={async () => {
                    if (window.confirm(t("comments.confirmDelete"))) await api.remove(c.id);
                  }}
                  data-testid="comment-delete"
                >
                  {t("comments.delete")}
                </Button>
              )}
            </div>
          )}
          {!nested && (replies(c.id).length > 0 || replyTo === c.id) && (
            <ul className="mt-2 grid gap-3 border-s-2 ps-3">
              {replies(c.id).map((r) => commentView(r, true))}
              {replyTo === c.id && (
                <li>
                  <RichTextEditor
                    initial={c.author_id && c.author_id !== data.me ? `@[${c.author_name ?? "member"}](user:${c.author_id}) ` : ""}
                    label={t("comments.reply")}
                    placeholder={t("comments.replyPlaceholder")}
                    saveLabel={t("comments.reply")}
                    cancelLabel={t("card.cancel")}
                    people={people}
                    compact
                    maxLength={10000}
                    testId="reply-editor"
                    onCancel={() => setReplyTo(null)}
                    onSave={async (md) => {
                      if (!md.trim()) return false;
                      const ok = await api.add(md, c.id);
                      if (ok) setReplyTo(null);
                      return ok;
                    }}
                  />
                </li>
              )}
            </ul>
          )}
        </div>
      </li>
    );
  };

  const activityView = (a: Activity): ReactNode => {
    const to = a.kind === "priority_changed" && typeof a.data.to === "number" ? priorityOf(a.data.to) : null;
    return (
      <li key={a.id} className={cn("grid grid-cols-[auto_minmax(0,1fr)] gap-3 text-sm", LINE)} data-testid="activity-entry" data-kind={a.kind}>
        <Avatar name={a.actor_name ?? "?"} avatar={a.actor_avatar} className="size-8 text-[11px]" />
        <div className="min-w-0">
          <p className="wrap-anywhere">
            <span className="font-semibold">{a.actor_name ?? t("activity.formerMember")}</span> <Imported id={a.actor_id} name={a.actor_name} /> {activityText(t, a)}
            {to !== null && (
              <span className="ms-1.5 inline-flex items-center gap-1 rounded-md border px-1.5 align-middle text-xs font-medium">
                <PriorityIcon priority={to} className="size-3" />
                {t(`priority.${PRIORITY_KEY[to]}`)}
              </span>
            )}
            {a.via && (
              <span className="ms-1 rounded bg-muted px-1 text-xs text-muted-foreground" data-testid="via-client">
                {tt("activity.viaClient", "via {{name}}", { name: a.via })}
              </span>
            )}
            {a.automation_name && (
              <span className="ms-1 rounded bg-muted px-1 text-xs text-muted-foreground" data-testid="via-automation">
                {tt("activity.via", "via automation “{{name}}”", { name: a.automation_name })}
              </span>
            )}
          </p>
          <time className="text-xs text-muted-foreground" dateTime={a.created_at}>
            {formatDateTime(a.created_at)}
          </time>
        </div>
      </li>
    );
  };

  const choice = (all: boolean, name: string) => (
    <Button
      variant="ghost"
      size="sm"
      aria-pressed={details === all}
      className="min-w-11 rounded-md px-3 aria-pressed:bg-primary aria-pressed:text-primary-foreground pointer-coarse:h-10"
      onClick={() => setDetails(all)}
      data-testid={all ? "activity-all" : "activity-comments"}
    >
      {name}
    </Button>
  );

  const heading = (
    <div key="heading" className="flex flex-wrap items-center gap-2">
      <MessageSquareIcon className="size-4.5 text-muted-foreground" aria-hidden="true" />
      <h3 id="activity-h" className="min-w-0 flex-1 text-base font-semibold">
        {t("comments.title")}
      </h3>
      <div role="group" aria-label={tt("card.activityFilter", "Show")} className="flex rounded-lg border p-0.5">
        {choice(true, tt("card.activityAll", "All"))}
        {choice(false, tt("card.activityComments", "Comments"))}
      </div>
    </div>
  );

  // The key keeps an unsent comment when the composer moves from top to bottom.
  const composer = editable && (
    <div key="composer" className={cn("min-w-0", tab && "sticky bottom-0 z-10 -mx-4 mt-auto border-t bg-popover px-4 py-3 sm:-mx-6 sm:px-6 [@media(max-height:28rem)]:static")}>
      {composing ? (
        <RichTextEditor
          initial=""
          label={t("comments.write")}
          placeholder={t("comments.write")}
          saveLabel={t("comments.save")}
          cancelLabel={t("card.cancel")}
          people={people}
          compact
          maxLength={10000}
          testId="comment-editor"
          onCancel={() => setComposing(false)}
          onSave={async (md) => {
            if (!md.trim()) {
              toast.error(t("errors.required"));
              return false;
            }
            const ok = await api.add(md);
            if (ok) setComposing(false);
            return ok;
          }}
        />
      ) : (
        <div className="flex items-center gap-3">
          <Avatar name={people.find((p) => p.id === data.me)?.display_name ?? "?"} avatar={people.find((p) => p.id === data.me)?.avatar} className="size-8 text-[11px]" />
          <button
            type="button"
            className="min-h-11 min-w-0 flex-1 rounded-lg border bg-card px-3 py-2 text-start text-sm text-muted-foreground shadow-xs outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => setComposing(true)}
            data-testid="write-comment"
          >
            {t("comments.write")}
          </button>
        </div>
      )}
    </div>
  );

  const feed = (
    <div key="feed" className="grid min-w-0 grid-cols-1 content-start gap-4">
      <ul className="grid grid-cols-1 gap-4" data-testid="activity-feed">
        {entries.slice(0, visible).map((e) => (e.comment ? commentView(e.comment) : activityView(e.activity!)))}
      </ul>
      {entries.length === 0 && <p className="text-sm text-muted-foreground">{tt("card.noComments", "No comments yet.")}</p>}
      {entries.length > visible && (
        <Button variant="outline" size="sm" className="justify-self-start pointer-coarse:h-11" onClick={() => setLimit(visible + 100)} data-testid="activity-older">
          {tt("card.showOlder", "Show older ({{n}})", { n: entries.length - visible })}
        </Button>
      )}
      {details && (
        <p className="flex gap-2 border-t pt-3 text-xs text-muted-foreground" data-testid="history-note">
          <InfoIcon className="size-4 shrink-0" aria-hidden="true" />
          {t("activity.historyNote")}
        </p>
      )}
    </div>
  );

  return (
    <section className={cn("min-w-0 gap-4", tab ? "flex flex-1 flex-col" : "grid grid-cols-1 content-start")} aria-labelledby="activity-h" data-testid="card-activity">
      {tab ? [heading, feed, composer] : [heading, composer, feed]}
    </section>
  );
}
