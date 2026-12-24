// "Comments and activity": rich-text comments with @mentions, one level of
// replies, editing (own) and deletion (own, or anyone's for board managers),
// interleaved with the card's recorded history (who did what, when). History
// starts when this version was installed; nothing earlier is invented.
import "@/lib/i18n-extra";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { toast } from "sonner";
import { MessageSquareIcon } from "lucide-react";
import { Avatar } from "@/components/Avatar";
import { Button } from "@/components/ui/button";
import type { Activity, CardData, Comment, Person } from "@/lib/api";
import { formatDateTime } from "@/lib/i18n";
import { Markdown } from "@/lib/markdown";
import { RichTextEditor } from "./RichTextEditor";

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
    default: {
      const key = `activity.${a.kind}`;
      const msg = t(key, d);
      return msg === key ? t("activity.generic") : msg;
    }
  }
}

interface Props {
  data: CardData;
  people: Person[];
  editable: boolean;
  api: {
    add: (body: string, parent?: string) => Promise<boolean>;
    edit: (id: string, body: string) => Promise<boolean>;
    remove: (id: string) => Promise<boolean>;
  };
}

export function CardActivity({ data, people, editable, api }: Props) {
  const { t } = useTranslation();
  const [details, setDetails] = useState(true);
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

  const commentView = (c: Comment, nested = false) => {
    const mine = c.author_id === data.me;
    return (
      <li key={c.id} className="grid grid-cols-[auto_1fr] gap-2" data-testid="comment" data-comment-id={c.id}>
        <Avatar name={c.author_name ?? "?"} className={nested ? "size-7 text-[10px]" : "size-8"} />
        <div className="min-w-0">
          <p className="text-sm">
            <span className="font-semibold">{c.author_name ?? t("activity.formerMember")}</span>{" "}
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
            <div className="mt-1 rounded-lg border bg-card px-3 py-2 shadow-xs" data-testid="comment-body">
              <Markdown source={c.body} />
            </div>
          )}
          {!c.deleted && editing !== c.id && (
            <div className="mt-0.5 flex gap-1">
              {editable && !nested && (
                <Button variant="link" size="xs" className="h-6 px-0" onClick={() => setReplyTo(replyTo === c.id ? null : c.id)} data-testid="comment-reply">
                  {t("comments.reply")}
                </Button>
              )}
              {editable && mine && (
                <Button variant="link" size="xs" className="h-6 px-1" onClick={() => setEditing(c.id)}>
                  {t("comments.editButton")}
                </Button>
              )}
              {editable && (mine || data.can_moderate) && (
                <Button
                  variant="link"
                  size="xs"
                  className="h-6 px-1 text-destructive"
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

  return (
    <section className="grid content-start gap-3" aria-labelledby="activity-h" data-testid="card-activity">
      <div className="flex items-center gap-2">
        <MessageSquareIcon className="size-4 text-muted-foreground" aria-hidden="true" />
        <h3 id="activity-h" className="flex-1 text-sm font-semibold">
          {t("comments.title")}
        </h3>
        <Button variant="outline" size="sm" onClick={() => setDetails((v) => !v)} aria-pressed={!details} data-testid="toggle-details">
          {details ? t("comments.hideDetails") : t("comments.showDetails")}
        </Button>
      </div>
      {editable &&
        (composing ? (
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
          <button
            type="button"
            className="rounded-lg border bg-card px-3 py-2 text-start text-sm text-muted-foreground shadow-xs outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => setComposing(true)}
            data-testid="write-comment"
          >
            {t("comments.write")}
          </button>
        ))}
      <ul className="grid gap-4" data-testid="activity-feed">
        {entries.map((e) =>
          e.comment ? (
            commentView(e.comment)
          ) : (
            <li key={e.activity!.id} className="grid grid-cols-[auto_1fr] gap-2 text-sm" data-testid="activity-entry" data-kind={e.activity!.kind}>
              <Avatar name={e.activity!.actor_name ?? "?"} className="size-8" />
              <p className="min-w-0">
                <span className="font-semibold">{e.activity!.actor_name ?? t("activity.formerMember")}</span> {activityText(t, e.activity!)}
                    {e.activity!.automation_name && (
                      <span className="ms-1 rounded bg-muted px-1 text-xs text-muted-foreground" data-testid="via-automation">
                        {t("v3.activity.via", { defaultValue: "via automation “{{name}}”", name: e.activity!.automation_name })}
                      </span>
                    )}
                <br />
                <time className="text-xs text-muted-foreground" dateTime={e.activity!.created_at}>
                  {formatDateTime(e.activity!.created_at)}
                </time>
              </p>
            </li>
          ),
        )}
      </ul>
      {details && (
        <p className="text-xs text-muted-foreground" data-testid="history-note">
          {t("activity.historyNote")}
        </p>
      )}
    </section>
  );
}

